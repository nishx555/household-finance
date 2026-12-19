"""Postgres-backed persistence tests: rich fields are stored, re-import is
idempotent, and delete-and-re-import replaces a document's rows.

Guarded by DATABASE_URL (a migrated database, e.g. the compose Postgres) so the
default ``pytest`` run without Docker skips them; the integration step runs them
against the live stack.
"""

from __future__ import annotations

import os
import uuid
from datetime import date

import pytest

from finance_ingest import db, dedupe, enrich, models, pipeline

pytestmark = pytest.mark.skipif(
    not os.environ.get("DATABASE_URL"), reason="DATABASE_URL not set (needs migrated Postgres)"
)


def _result(last4: str) -> models.StatementResult:
    txns = [
        models.ParsedTransaction(
            posted_date=date(2026, 3, 2), description="TIM HORTONS #123 ANYTOWN ON",
            amount_cents=499, direction=models.DEBIT, balance_after_cents=100000,
        ),
        # two identical same-day purchases (no running balance) -> both must persist
        models.ParsedTransaction(
            posted_date=date(2026, 3, 3), description="COFFEE SHOP",
            amount_cents=500, direction=models.DEBIT,
        ),
        models.ParsedTransaction(
            posted_date=date(2026, 3, 3), description="COFFEE SHOP",
            amount_cents=500, direction=models.DEBIT,
        ),
        models.ParsedTransaction(
            posted_date=date(2026, 3, 5), description="PAYROLL DEP ACME CORP",
            amount_cents=250000, direction=models.CREDIT, balance_after_cents=350000,
        ),
    ]
    account = models.ParsedAccount(
        product="Test Chequing", account_last4=last4, owner=models.OWNER_PERSON_A,
        currency="CAD", type="chequing",
    )
    result = models.StatementResult(
        institution="rbc", doc_type="bank_statement", account=account,
        period_start=date(2026, 3, 1), period_end=date(2026, 3, 31),
        opening_balance_cents=100499, closing_balance_cents=350000,
        interest_charged_cents=0, extra={"source": "test"},
    )
    result.transactions = txns
    enrich.enrich_result(result)
    return result


def _count_txns(conn, account_id: int) -> int:
    with conn.cursor() as cur:
        cur.execute("SELECT COUNT(*) FROM transactions WHERE account_id = %s", (account_id,))
        return cur.fetchone()[0]


def test_rich_fields_idempotency_and_reimport():
    last4 = uuid.uuid4().hex[:4]
    conn = db.connect()
    try:
        inst_id = db.get_or_create_institution(conn, f"TestBank {uuid.uuid4().hex[:6]}")
        account_id = db.get_or_create_account(
            conn, institution_id=inst_id, type="chequing", owner=models.OWNER_PERSON_A,
            product="Test Chequing", currency="CAD", account_last4=last4,
        )
        doc_id = db.insert_document(
            conn, file_hash=uuid.uuid4().hex, original_path="/synthetic/test.pdf",
            original_name="test.pdf", parse_status="parsed", institution_id=inst_id,
            account_id=account_id, doc_type="bank_statement",
        )

        # First persist.
        result = _result(last4)
        pipeline._persist_statement(conn, result, account_id, doc_id)
        conn.commit()
        assert _count_txns(conn, account_id) == 4  # both identical coffees persist

        # Rich fields present.
        with conn.cursor() as cur:
            cur.execute(
                "SELECT merchant, txn_type, raw_text, is_transfer FROM transactions "
                "WHERE account_id = %s AND description LIKE 'PAYROLL%%'",
                (account_id,),
            )
            merchant, txn_type, raw_text, is_transfer = cur.fetchone()
            assert txn_type == models.TXN_PAYROLL
            assert raw_text is not None
            assert is_transfer is False
            cur.execute(
                "SELECT COUNT(*) FROM transactions WHERE account_id = %s AND merchant IS NOT NULL",
                (account_id,),
            )
            assert cur.fetchone()[0] >= 1

        # Re-import the same statement rows -> ON CONFLICT dedups, zero new.
        result2 = _result(last4)
        pipeline._persist_statement(conn, result2, account_id, doc_id)
        conn.commit()
        assert _count_txns(conn, account_id) == 4

        # Delete-and-re-import replaces the rows.
        counts = db.delete_document_data(conn, doc_id)
        conn.commit()
        assert counts["transactions"] == 4
        assert _count_txns(conn, account_id) == 0

        result3 = _result(last4)
        pipeline._persist_statement(conn, result3, account_id, doc_id)
        conn.commit()
        assert _count_txns(conn, account_id) == 4
    finally:
        # Cleanup.
        try:
            db.delete_document_data(conn, doc_id)
            with conn.cursor() as cur:
                cur.execute("DELETE FROM documents WHERE id = %s", (doc_id,))
                cur.execute("DELETE FROM accounts WHERE id = %s", (account_id,))
                cur.execute("DELETE FROM institutions WHERE id = %s", (inst_id,))
            conn.commit()
        except Exception:
            conn.rollback()
        conn.close()

"""Postgres-backed parity tests for the Python category-rule engine.

These seed the same fixtures as ``packages/api/test/rules.test.ts`` and assert
the Python ``apply_category_rules`` produces identical per-row outcomes, so the
worker's automatic pass stays faithful to ``POST /rules/apply``.

Guarded by DATABASE_URL (a migrated, disposable database, e.g. the compose
Postgres), like ``test_pipeline_db.py`` - the default ``pytest`` run skips them.
The apply pass scans the whole table and commits, so point DATABASE_URL at a
scratch database, never at data you want to keep. Each test cleans up the rows
and settings it created.
"""
from __future__ import annotations

import os
import uuid

import psycopg
import pytest

from finance_ingest import db, rules
from finance_ingest.rules import HOUSEHOLD_SETTING_KEY

pytestmark = pytest.mark.skipif(
    not os.environ.get("DATABASE_URL"), reason="DATABASE_URL not set (needs migrated Postgres)"
)


def _category(conn, name: str, kind: str) -> int:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO categories (name, kind) VALUES (%s, %s) "
            "ON CONFLICT (name) DO NOTHING RETURNING id",
            (name, kind),
        )
        row = cur.fetchone()
        if row:
            return row[0]
        cur.execute("SELECT id FROM categories WHERE name = %s", (name,))
        return cur.fetchone()[0]


def _rule(conn, *, match_type, field, pattern, category_id, priority=0, sets_transfer=False):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO category_rules (match_type, field, pattern, priority,
                                        category_id, sets_transfer)
            VALUES (%s, %s, %s, %s, %s, %s) RETURNING id
            """,
            (match_type, field, pattern, priority, category_id, sets_transfer),
        )
        return cur.fetchone()[0]


def _txn(conn, *, account_id, dedupe_key, description, description_norm, amount_cents,
         direction, txn_type=None, is_transfer=False, transfer_source=None,
         transfer_group_id=None, category_source=None, category_id=None,
         posted_date="2026-02-01"):
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO transactions
                (account_id, posted_date, description, description_norm, amount_cents,
                 direction, dedupe_key, txn_type, is_transfer, transfer_source,
                 transfer_group_id, category_source, category_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (account_id, posted_date, description, description_norm, amount_cents,
             direction, dedupe_key, txn_type, is_transfer, transfer_source,
             transfer_group_id, category_source, category_id),
        )
        return cur.fetchone()[0]


def _row(conn, txn_id):
    with conn.cursor() as cur:
        cur.execute(
            "SELECT category_id, category_source, is_transfer, transfer_source, "
            "transfer_group_id FROM transactions WHERE id = %s",
            (txn_id,),
        )
        cols = ["category_id", "category_source", "is_transfer", "transfer_source",
                "transfer_group_id"]
        return dict(zip(cols, cur.fetchone()))


def _set_household(conn, patterns):
    """Upsert household.name_patterns, returning the prior value to restore."""
    with conn.cursor() as cur:
        cur.execute("SELECT value FROM app_settings WHERE key = %s", (HOUSEHOLD_SETTING_KEY,))
        row = cur.fetchone()
        prior = row[0] if row else None
        cur.execute(
            """
            INSERT INTO app_settings (key, value) VALUES (%s, %s)
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
            """,
            (HOUSEHOLD_SETTING_KEY, psycopg.types.json.Jsonb({"patterns": patterns})),
        )
    conn.commit()
    return prior


def _restore_household(conn, prior):
    with conn.cursor() as cur:
        if prior is None:
            cur.execute("DELETE FROM app_settings WHERE key = %s", (HOUSEHOLD_SETTING_KEY,))
        else:
            cur.execute(
                "UPDATE app_settings SET value = %s WHERE key = %s",
                (psycopg.types.json.Jsonb(prior), HOUSEHOLD_SETTING_KEY),
            )
    conn.commit()


def test_apply_category_rules_matches_api_behaviour():
    conn = db.connect()
    suffix = uuid.uuid4().hex[:8]
    created_txn_ids: list[int] = []
    created_rule_ids: list[int] = []
    inst_id = account_id = None
    prior_household = None
    household_set = False
    try:
        inst_id = db.get_or_create_institution(conn, f"RBC {suffix}")
        account_id = db.get_or_create_account(
            conn, institution_id=inst_id, type="chequing", owner="person_a",
            currency="CAD", product=f"Chequing {suffix}",
        )
        groceries = _category(conn, "Groceries", "spending")
        dining = _category(conn, "Dining", "spending")
        transfer_cat = _category(conn, "Transfer", "transfer")

        loblaws = _txn(
            conn, account_id=account_id, dedupe_key=f"k-loblaws-{suffix}",
            description="LOBLAWS #123 TORONTO", description_norm="loblaws",
            amount_cents=5234, direction="debit",
        )
        transfer = _txn(
            conn, account_id=account_id, dedupe_key=f"k-transfer-{suffix}",
            description="INTERNET TRANSFER 000111", description_norm="internet transfer",
            amount_cents=20000, direction="debit",
        )
        # A matcher-paired leg whose description also matches a setsTransfer rule:
        # apply must NOT downgrade transfer_source 'match' to 'rule'.
        matched = _txn(
            conn, account_id=account_id, dedupe_key=f"m-matched-{suffix}",
            description="INTERNET TRANSFER 999", description_norm="internet transfer",
            amount_cents=40000, direction="debit", is_transfer=True,
            transfer_source="match", transfer_group_id="tg_test0001",
        )
        # Household-name fixtures.
        etransfer = _txn(
            conn, account_id=account_id, dedupe_key=f"h-etransfer-{suffix}",
            description="INTERAC E-TRANSFER OWNNAME", description_norm="interac e-transfer ownname",
            amount_cents=30000, direction="credit", txn_type="e_transfer", posted_date="2026-03-01",
        )
        purchase = _txn(
            conn, account_id=account_id, dedupe_key=f"h-purchase-{suffix}",
            description="COFFEE OWNNAME CAFE", description_norm="coffee ownname cafe",
            amount_cents=800, direction="debit", txn_type="purchase", posted_date="2026-03-02",
        )
        manual_etransfer = _txn(
            conn, account_id=account_id, dedupe_key=f"h-manual-{suffix}",
            description="E-TRANSFER OWNNAME", description_norm="e-transfer ownname",
            amount_cents=15000, direction="credit", txn_type="e_transfer",
            transfer_source="manual", posted_date="2026-03-03",
        )
        created_txn_ids = [loblaws, transfer, matched, etransfer, purchase, manual_etransfer]

        created_rule_ids = [
            _rule(conn, match_type="contains", field="description", pattern="LOBLAWS",
                  category_id=groceries),
            _rule(conn, match_type="contains", field="description", pattern="INTERNET TRANSFER",
                  category_id=transfer_cat, priority=10, sets_transfer=True),
        ]
        conn.commit()

        prior_household = _set_household(conn, ["ownname"])
        household_set = True

        # First apply.
        rules.apply_category_rules(conn)

        r = _row(conn, loblaws)
        assert r["category_id"] == groceries and r["category_source"] == "rule"
        r = _row(conn, transfer)
        assert r["is_transfer"] is True and r["category_id"] == transfer_cat
        assert r["transfer_source"] == "rule"
        # matcher-owned leg keeps its provenance, not downgraded to 'rule'.
        r = _row(conn, matched)
        assert r["is_transfer"] is True and r["transfer_source"] == "match"
        assert r["transfer_group_id"] == "tg_test0001"
        # household pass
        r = _row(conn, etransfer)
        assert r["is_transfer"] is True and r["category_id"] == transfer_cat
        assert r["transfer_source"] == "rule"
        r = _row(conn, purchase)
        assert r["is_transfer"] is False
        r = _row(conn, manual_etransfer)
        assert r["is_transfer"] is False and r["transfer_source"] == "manual"

        # Manual recategorization is never overwritten on re-apply.
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE transactions SET category_id = %s, category_source = 'manual' WHERE id = %s",
                (dining, loblaws),
            )
        conn.commit()
        rules.apply_category_rules(conn)
        r = _row(conn, loblaws)
        assert r["category_id"] == dining and r["category_source"] == "manual"

        # Idempotent: a third apply leaves the household/matched rows unchanged.
        rules.apply_category_rules(conn)
        r = _row(conn, etransfer)
        assert r["is_transfer"] is True and r["transfer_source"] == "rule"
        r = _row(conn, matched)
        assert r["transfer_source"] == "match"
        r = _row(conn, manual_etransfer)
        assert r["is_transfer"] is False and r["transfer_source"] == "manual"
    finally:
        try:
            if household_set:
                _restore_household(conn, prior_household)
            with conn.cursor() as cur:
                if created_txn_ids:
                    cur.execute("DELETE FROM transactions WHERE id = ANY(%s)", (created_txn_ids,))
                if created_rule_ids:
                    cur.execute("DELETE FROM category_rules WHERE id = ANY(%s)", (created_rule_ids,))
                if account_id is not None:
                    cur.execute("DELETE FROM accounts WHERE id = %s", (account_id,))
                if inst_id is not None:
                    cur.execute("DELETE FROM institutions WHERE id = %s", (inst_id,))
            conn.commit()
        except Exception:
            conn.rollback()
        conn.close()

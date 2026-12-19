"""psycopg connection and typed insert helpers.

Column names and types mirror the Drizzle schema (packages/db): money is integer
cents (bigint), currency is a 3-letter code, enums are plain strings. File-level
and transaction-level idempotency are enforced here via the unique
``documents.file_hash`` and ``transactions.dedupe_key`` columns.
"""

from __future__ import annotations

import os
from datetime import date
from typing import Any, Optional

import psycopg
from psycopg.types.json import Jsonb


def _jsonb(value: Optional[dict]) -> Jsonb:
    """Adapt a dict (or None) to a jsonb parameter, defaulting to an empty object."""
    return Jsonb(value or {})


def connect(dsn: Optional[str] = None) -> psycopg.Connection:
    """Connect using the given DSN or the ``DATABASE_URL`` environment variable."""
    return psycopg.connect(dsn or os.environ["DATABASE_URL"])


def get_or_create_institution(conn: psycopg.Connection, name: str) -> int:
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO institutions (name) VALUES (%s) ON CONFLICT (name) DO NOTHING",
            (name,),
        )
        cur.execute("SELECT id FROM institutions WHERE name = %s", (name,))
        return cur.fetchone()[0]


def get_or_create_account(
    conn: psycopg.Connection,
    *,
    institution_id: int,
    type: str,
    owner: str,
    product: Optional[str] = None,
    currency: str = "CAD",
    is_business: bool = False,
    account_last4: Optional[str] = None,
    external_id: Optional[str] = None,
) -> int:
    """Resolve an account keyed by institution + product + account_last4."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id FROM accounts
            WHERE institution_id = %s
              AND product IS NOT DISTINCT FROM %s
              AND account_last4 IS NOT DISTINCT FROM %s
            """,
            (institution_id, product, account_last4),
        )
        row = cur.fetchone()
        if row is not None:
            return row[0]
        cur.execute(
            """
            INSERT INTO accounts
                (institution_id, product, type, owner, currency, is_business,
                 account_last4, external_id)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (institution_id, product, type, owner, currency, is_business,
             account_last4, external_id),
        )
        return cur.fetchone()[0]


def document_exists(conn: psycopg.Connection, file_hash: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM documents WHERE file_hash = %s", (file_hash,))
        return cur.fetchone() is not None


def insert_document(
    conn: psycopg.Connection,
    *,
    file_hash: str,
    original_path: str,
    original_name: str,
    parse_status: str,
    institution_id: Optional[int] = None,
    account_id: Optional[int] = None,
    doc_type: Optional[str] = None,
    period_start: Optional[date] = None,
    period_end: Optional[date] = None,
    error_reason: Optional[str] = None,
    stored_path: Optional[str] = None,
) -> Optional[int]:
    """Insert a document row; returns its id, or None if the file_hash already exists."""
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO documents
                (file_hash, original_path, original_name, institution_id, account_id,
                 doc_type, period_start, period_end, parse_status, error_reason, stored_path)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (file_hash) DO NOTHING
            RETURNING id
            """,
            (file_hash, original_path, original_name, institution_id, account_id,
             doc_type, period_start, period_end, parse_status, error_reason, stored_path),
        )
        row = cur.fetchone()
        return row[0] if row else None


def insert_statement(
    conn: psycopg.Connection,
    *,
    account_id: int,
    document_id: int,
    period_start: Optional[date] = None,
    period_end: Optional[date] = None,
    opening_balance_cents: Optional[int] = None,
    closing_balance_cents: Optional[int] = None,
    amount_due_cents: Optional[int] = None,
    reconciled: bool = False,
    discrepancy_cents: int = 0,
    statement_date: Optional[date] = None,
    interest_charged_cents: Optional[int] = None,
    fees_cents: Optional[int] = None,
    credit_limit_cents: Optional[int] = None,
    available_credit_cents: Optional[int] = None,
    minimum_payment_cents: Optional[int] = None,
    payment_due_date: Optional[date] = None,
    interest_rate: Optional[float] = None,
    rewards_earned: Optional[float] = None,
    rewards_balance: Optional[float] = None,
    market_value_cents: Optional[int] = None,
    contributions_cents: Optional[int] = None,
    withdrawals_cents: Optional[int] = None,
    dividends_cents: Optional[int] = None,
    contribution_room_cents: Optional[int] = None,
    payment_amount_cents: Optional[int] = None,
    principal_paid_cents: Optional[int] = None,
    interest_paid_cents: Optional[int] = None,
    remaining_balance_cents: Optional[int] = None,
    usage_quantity: Optional[float] = None,
    usage_unit: Optional[str] = None,
    delivery_charges_cents: Optional[int] = None,
    commodity_charges_cents: Optional[int] = None,
    tax_cents: Optional[int] = None,
    summary: Optional[dict] = None,
    extra: Optional[dict] = None,
) -> int:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO statements
                (account_id, document_id, period_start, period_end,
                 opening_balance_cents, closing_balance_cents, amount_due_cents,
                 reconciled, discrepancy_cents, statement_date,
                 interest_charged_cents, fees_cents, credit_limit_cents,
                 available_credit_cents, minimum_payment_cents, payment_due_date,
                 interest_rate, rewards_earned, rewards_balance, market_value_cents,
                 contributions_cents, withdrawals_cents, dividends_cents,
                 contribution_room_cents, payment_amount_cents, principal_paid_cents,
                 interest_paid_cents, remaining_balance_cents, usage_quantity,
                 usage_unit, delivery_charges_cents, commodity_charges_cents,
                 tax_cents, summary, extra)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s)
            RETURNING id
            """,
            (account_id, document_id, period_start, period_end,
             opening_balance_cents, closing_balance_cents, amount_due_cents,
             reconciled, discrepancy_cents, statement_date,
             interest_charged_cents, fees_cents, credit_limit_cents,
             available_credit_cents, minimum_payment_cents, payment_due_date,
             interest_rate, rewards_earned, rewards_balance, market_value_cents,
             contributions_cents, withdrawals_cents, dividends_cents,
             contribution_room_cents, payment_amount_cents, principal_paid_cents,
             interest_paid_cents, remaining_balance_cents, usage_quantity,
             usage_unit, delivery_charges_cents, commodity_charges_cents,
             tax_cents, _jsonb(summary), _jsonb(extra)),
        )
        return cur.fetchone()[0]


def insert_holding(
    conn: psycopg.Connection,
    *,
    statement_id: int,
    account_id: int,
    symbol: Optional[str] = None,
    name: Optional[str] = None,
    units: Optional[float] = None,
    price_cents: Optional[int] = None,
    book_value_cents: Optional[int] = None,
    market_value_cents: Optional[int] = None,
    currency: str = "CAD",
    asset_class: Optional[str] = None,
    as_of: Optional[date] = None,
    extra: Optional[dict] = None,
) -> int:
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO holdings
                (statement_id, account_id, symbol, name, units, price_cents,
                 book_value_cents, market_value_cents, currency, asset_class,
                 as_of, extra)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
            """,
            (statement_id, account_id, symbol, name, units, price_cents,
             book_value_cents, market_value_cents, currency, asset_class,
             as_of, _jsonb(extra)),
        )
        return cur.fetchone()[0]


def insert_transaction(
    conn: psycopg.Connection,
    *,
    account_id: int,
    posted_date: date,
    description: str,
    description_norm: str,
    amount_cents: int,
    direction: str,
    dedupe_key: str,
    statement_id: Optional[int] = None,
    balance_after_cents: Optional[int] = None,
    currency: str = "CAD",
    is_transfer: bool = False,
    transfer_group_id: Optional[str] = None,
    transaction_date: Optional[date] = None,
    raw_text: Optional[str] = None,
    page_number: Optional[int] = None,
    merchant: Optional[str] = None,
    merchant_location: Optional[str] = None,
    txn_type: Optional[str] = None,
    original_currency: Optional[str] = None,
    original_amount_cents: Optional[int] = None,
    fx_rate: Optional[float] = None,
    occurrence_idx: int = 0,
    extra: Optional[dict] = None,
) -> Optional[int]:
    """Insert a transaction with ON CONFLICT (dedupe_key) DO NOTHING.

    Returns the new id, or None when the dedupe_key already exists (duplicate
    across overlapping statements, or a re-import of the same statement).
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            INSERT INTO transactions
                (account_id, statement_id, posted_date, description, description_norm,
                 amount_cents, direction, balance_after_cents, currency,
                 is_transfer, transfer_group_id, transaction_date, raw_text,
                 page_number, merchant, merchant_location, txn_type,
                 original_currency, original_amount_cents, fx_rate, occurrence_idx,
                 extra, dedupe_key)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (dedupe_key) DO NOTHING
            RETURNING id
            """,
            (account_id, statement_id, posted_date, description, description_norm,
             amount_cents, direction, balance_after_cents, currency,
             is_transfer, transfer_group_id, transaction_date, raw_text,
             page_number, merchant, merchant_location, txn_type,
             original_currency, original_amount_cents, fx_rate, occurrence_idx,
             _jsonb(extra), dedupe_key),
        )
        row = cur.fetchone()
        return row[0] if row else None


def update_document_status(
    conn: psycopg.Connection,
    document_id: int,
    *,
    parse_status: str,
    institution_id: Optional[int] = None,
    account_id: Optional[int] = None,
    doc_type: Optional[str] = None,
    period_start: Optional[date] = None,
    period_end: Optional[date] = None,
    error_reason: Optional[str] = None,
    page_count: Optional[int] = None,
) -> None:
    """Update a document's parse result after processing."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE documents SET
                parse_status = %s,
                institution_id = COALESCE(%s, institution_id),
                account_id = COALESCE(%s, account_id),
                doc_type = COALESCE(%s, doc_type),
                period_start = COALESCE(%s, period_start),
                period_end = COALESCE(%s, period_end),
                error_reason = %s,
                page_count = COALESCE(%s, page_count)
            WHERE id = %s
            """,
            (parse_status, institution_id, account_id, doc_type, period_start,
             period_end, error_reason, page_count, document_id),
        )


def get_document(conn: psycopg.Connection, document_id: int) -> Optional[dict[str, Any]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, file_hash, original_path, original_name, stored_path,
                   parse_status, doc_type
            FROM documents WHERE id = %s
            """,
            (document_id,),
        )
        row = cur.fetchone()
        if row is None:
            return None
        cols = ["id", "file_hash", "original_path", "original_name", "stored_path",
                "parse_status", "doc_type"]
        return dict(zip(cols, row))


def delete_document_data(conn: psycopg.Connection, document_id: int) -> dict[str, int]:
    """Delete the transactions, holdings and statements derived from one document.

    The ``documents`` row itself is kept (its file stays in the PDF store). Use
    this before re-parsing a document so a corrected parser can replace its rows
    without colliding with the old (now-wrong) dedupe keys. Returns the row
    counts removed. See also ``reset_document_pending`` / the CLI ``reimport``
    command.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            DELETE FROM holdings WHERE statement_id IN
                (SELECT id FROM statements WHERE document_id = %s)
            """,
            (document_id,),
        )
        holdings_deleted = cur.rowcount
        cur.execute(
            """
            DELETE FROM transactions WHERE statement_id IN
                (SELECT id FROM statements WHERE document_id = %s)
            """,
            (document_id,),
        )
        txns_deleted = cur.rowcount
        cur.execute("DELETE FROM statements WHERE document_id = %s", (document_id,))
        statements_deleted = cur.rowcount
    return {
        "transactions": txns_deleted,
        "statements": statements_deleted,
        "holdings": holdings_deleted,
    }


def reset_document_pending(conn: psycopg.Connection, document_id: int) -> None:
    """Mark a document pending again (keeps its file_hash and stored file)."""
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE documents SET parse_status = 'pending', error_reason = NULL WHERE id = %s",
            (document_id,),
        )


def fetch_pending_documents(conn: psycopg.Connection, limit: int = 50) -> list[dict[str, Any]]:
    """Return documents awaiting processing (worker job loop)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, file_hash, original_path, original_name, stored_path
            FROM documents WHERE parse_status = 'pending'
            ORDER BY id ASC LIMIT %s
            """,
            (limit,),
        )
        cols = ["id", "file_hash", "original_path", "original_name", "stored_path"]
        return [dict(zip(cols, row)) for row in cur.fetchall()]

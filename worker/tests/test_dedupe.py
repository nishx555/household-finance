"""Dedupe-key stability, UNIQUE-based idempotency, and file-hash re-read dedup.

The production path uses Postgres ``INSERT ... ON CONFLICT (dedupe_key) DO
NOTHING``. Here we exercise the same logical semantics with an in-memory sqlite
table carrying a UNIQUE(dedupe_key) constraint and ``INSERT OR IGNORE``, which
proves identical transactions collapse to one row.
"""

import sqlite3
from datetime import date

from finance_ingest import dedupe


def _key(idx: int = 0, **overrides):
    args = dict(
        account_id=7,
        posted_date=date(2026, 3, 15),
        amount_cents=-4231,
        direction="debit",
        description_norm="HYDRO PAYMENT",
        balance_after_cents=120000,
    )
    args.update(overrides)
    return dedupe.transaction_dedupe_key(**args)


def test_identical_transactions_produce_identical_key() -> None:
    assert _key() == _key()


def test_different_transactions_produce_different_keys() -> None:
    assert _key() != _key(amount_cents=-9999)
    assert _key() != _key(description_norm="OTHER")
    assert _key() != _key(posted_date=date(2026, 3, 16))


def test_occurrence_idx_disambiguates_when_no_running_balance() -> None:
    base = dict(
        account_id=7, posted_date=date(2026, 3, 15), amount_cents=-500,
        direction="debit", description_norm="COFFEE", balance_after_cents=None,
    )
    first = dedupe.transaction_dedupe_key(**base, occurrence_idx=0)
    second = dedupe.transaction_dedupe_key(**base, occurrence_idx=1)
    assert first != second


def test_on_conflict_yields_no_duplicate() -> None:
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE t (dedupe_key TEXT UNIQUE)")
    key = _key()
    for _ in range(3):
        conn.execute("INSERT OR IGNORE INTO t (dedupe_key) VALUES (?)", (key,))
    conn.commit()
    (count,) = conn.execute("SELECT COUNT(*) FROM t").fetchone()
    assert count == 1
    conn.close()


def test_file_hash_dedups_a_re_read_file() -> None:
    data = b"%PDF-1.7 synthetic bytes"
    assert dedupe.file_hash(data) == dedupe.file_hash(data)
    assert dedupe.file_hash(data) != dedupe.file_hash(data + b" changed")


def test_normalize_description_collapses_whitespace_and_case() -> None:
    assert dedupe.normalize_description("  Hydro   Payment\n") == "HYDRO PAYMENT"

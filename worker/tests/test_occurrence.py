"""Occurrence-index assignment: two identical same-day transactions both persist
and re-import stays idempotent."""

from datetime import date

from finance_ingest import dedupe, models


def _txn(desc="COFFEE SHOP", amount=500, balance=None):
    return models.ParsedTransaction(
        posted_date=date(2026, 3, 15),
        description=desc,
        amount_cents=amount,
        direction=models.DEBIT,
        balance_after_cents=balance,
    )


def test_identical_rows_get_incrementing_occurrence_idx():
    txns = [_txn(), _txn(), _txn()]
    dedupe.assign_occurrence_indices(txns)
    assert [t.occurrence_idx for t in txns] == [0, 1, 2]


def test_distinct_rows_each_get_zero():
    txns = [_txn(amount=500), _txn(amount=600)]
    dedupe.assign_occurrence_indices(txns)
    assert [t.occurrence_idx for t in txns] == [0, 0]


def test_running_balance_distinguishes_so_both_occurrence_zero():
    # Ledger rows with distinct running balances are different groups.
    txns = [_txn(balance=10000), _txn(balance=9500)]
    dedupe.assign_occurrence_indices(txns)
    assert [t.occurrence_idx for t in txns] == [0, 0]


def test_two_identical_no_balance_rows_get_distinct_keys():
    txns = [_txn(), _txn()]
    dedupe.assign_occurrence_indices(txns)
    keys = [
        dedupe.transaction_dedupe_key(
            7, t.posted_date, t.amount_cents, t.direction,
            dedupe.normalize_description(t.description),
            balance_after_cents=t.balance_after_cents, occurrence_idx=t.occurrence_idx,
        )
        for t in txns
    ]
    assert keys[0] != keys[1]  # both persist


def test_reimport_reproduces_identical_keys():
    def keys_for():
        txns = [_txn(), _txn()]
        dedupe.assign_occurrence_indices(txns)
        return [
            dedupe.transaction_dedupe_key(
                7, t.posted_date, t.amount_cents, t.direction,
                dedupe.normalize_description(t.description),
                balance_after_cents=t.balance_after_cents, occurrence_idx=t.occurrence_idx,
            )
            for t in txns
        ]

    assert keys_for() == keys_for()  # deterministic -> ON CONFLICT dedups on re-import

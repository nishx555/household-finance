"""Reconciliation: balanced statement passes, unbalanced one is flagged."""

from datetime import date

from finance_ingest import reconcile
from finance_ingest.models import CREDIT, DEBIT, ParsedTransaction


def _txn(amount_cents: int, direction: str) -> ParsedTransaction:
    return ParsedTransaction(
        posted_date=date(2026, 3, 1),
        description="x",
        amount_cents=amount_cents,
        direction=direction,
    )


def test_balanced_statement_reconciles() -> None:
    # opening 1000.00; +500.00 credit, -200.00 debit => closing 1300.00
    txns = [_txn(50000, CREDIT), _txn(20000, DEBIT)]
    result = reconcile.reconcile(100000, txns, 130000)
    assert result.reconciled is True
    assert result.discrepancy_cents == 0


def test_unbalanced_statement_is_flagged_not_raised() -> None:
    txns = [_txn(50000, CREDIT), _txn(20000, DEBIT)]
    # expected closing 1300.00 but statement says 1310.00 => 10.00 off
    result = reconcile.reconcile(100000, txns, 131000)
    assert result.reconciled is False
    assert result.discrepancy_cents == 1000


def test_missing_balance_is_unreconciled_without_error() -> None:
    assert reconcile.reconcile(None, [], 100).reconciled is False
    assert reconcile.reconcile(100, [], None).discrepancy_cents == 0


def test_signed_cents_sign_convention() -> None:
    assert reconcile.signed_cents(_txn(500, CREDIT)) == 500
    assert reconcile.signed_cents(_txn(500, DEBIT)) == -500


def _dated(posted: date) -> ParsedTransaction:
    return ParsedTransaction(
        posted_date=posted, description="x", amount_cents=100, direction=DEBIT
    )


_PERIOD_START = date(2026, 12, 20)
_PERIOD_END = date(2027, 1, 19)
_IMPORT_DATE = date(2026, 12, 17)


def test_date_discrepancy_none_when_rows_in_range() -> None:
    txns = [_dated(date(2026, 12, 30)), _dated(date(2026, 12, 15))]
    # import_date in the future so nothing is "after today" for this check.
    assert (
        reconcile.date_discrepancy(
            _PERIOD_START, _PERIOD_END, txns, import_date=date(2027, 2, 1)
        )
        is None
    )


def test_date_discrepancy_flags_future_dated() -> None:
    txns = [_dated(date(2026, 12, 30)), _dated(date(2026, 12, 10))]
    flag = reconcile.date_discrepancy(
        _PERIOD_START, _PERIOD_END, txns, import_date=_IMPORT_DATE
    )
    assert flag is not None
    assert flag["future_dated"] == 1
    assert flag["max_posted_date"] == "2026-12-30"


def test_date_discrepancy_flags_far_out_of_period() -> None:
    # More than 45 days before the period start.
    txns = [_dated(date(2026, 9, 1))]
    flag = reconcile.date_discrepancy(
        _PERIOD_START, _PERIOD_END, txns, import_date=date(2027, 2, 1)
    )
    assert flag is not None
    assert flag["out_of_period"] == 1


def test_date_discrepancy_tolerates_small_margin() -> None:
    # Within the +/-45 day margin of the period and before import date -> clean.
    txns = [_dated(date(2026, 11, 10))]
    assert (
        reconcile.date_discrepancy(
            _PERIOD_START, _PERIOD_END, txns, import_date=date(2027, 2, 1)
        )
        is None
    )


def test_date_discrepancy_none_for_empty() -> None:
    assert (
        reconcile.date_discrepancy(
            _PERIOD_START, _PERIOD_END, [], import_date=_IMPORT_DATE
        )
        is None
    )

"""Statement reconciliation: opening + signed transactions == closing.

A credit adds to the running balance, a debit subtracts. Never raises on a
mismatch; it flags the statement via ``reconciled`` and records the signed
``discrepancy_cents`` (closing minus expected) so the UI can surface it.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Iterable, Optional

from .models import CREDIT, ParsedTransaction

# A transaction may legitimately fall a little outside the printed period (a
# purchase posts a few days after its transaction date, installment plans show
# an original purchase date), so only flag rows this many days beyond either end.
DATE_MARGIN_DAYS = 45


@dataclass
class ReconcileResult:
    reconciled: bool
    discrepancy_cents: int


def signed_cents(txn: ParsedTransaction) -> int:
    """Credit is positive, debit is negative."""
    return txn.amount_cents if txn.direction == CREDIT else -txn.amount_cents


def reconcile(
    opening_balance_cents: Optional[int],
    transactions: Iterable[ParsedTransaction],
    closing_balance_cents: Optional[int],
) -> ReconcileResult:
    """Return whether the statement balances and by how much it is off.

    When either balance is missing the statement cannot be reconciled; it is
    flagged unreconciled with a zero discrepancy rather than raising.
    """
    if opening_balance_cents is None or closing_balance_cents is None:
        return ReconcileResult(reconciled=False, discrepancy_cents=0)
    expected = opening_balance_cents + sum(signed_cents(t) for t in transactions)
    discrepancy = closing_balance_cents - expected
    return ReconcileResult(reconciled=discrepancy == 0, discrepancy_cents=discrepancy)


def date_discrepancy(
    period_start: Optional[date],
    period_end: Optional[date],
    transactions: Iterable[ParsedTransaction],
    *,
    import_date: date,
    margin_days: int = DATE_MARGIN_DAYS,
) -> Optional[dict]:
    """Flag transactions whose dates look impossible for this statement.

    Returns a summary (counts and the date range only -- no amounts or merchant
    names) when any row is dated after ``import_date`` or more than
    ``margin_days`` outside the statement period, else ``None``. The pipeline
    stores this in the statement's ``extra`` so a bad date is surfaced rather
    than silently accepted; it never raises and never alters the rows.
    """
    txns = list(transactions)
    if not txns:
        return None
    dates = [t.posted_date for t in txns]
    future = [d for d in dates if d > import_date]
    out_of_period: list[date] = []
    if period_start is not None and period_end is not None:
        low = period_start - timedelta(days=margin_days)
        high = period_end + timedelta(days=margin_days)
        out_of_period = [d for d in dates if d < low or d > high]
    if not future and not out_of_period:
        return None
    return {
        "import_date": import_date.isoformat(),
        "margin_days": margin_days,
        "future_dated": len(future),
        "out_of_period": len(out_of_period),
        "min_posted_date": min(dates).isoformat(),
        "max_posted_date": max(dates).isoformat(),
    }

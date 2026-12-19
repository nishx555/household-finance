"""Utility-bill parsers: Enbridge Gas, Milton Hydro and TELUS Mobility.

Utility bills are amount-due snapshots, not transaction ledgers, so each parser
returns a ``StatementResult`` carrying ``amount_due_cents`` (and the billing
period and account last-4 where printed) with no transactions. They are not
reconciled -- there is no opening/closing balance to balance against -- so the
reconciler flags them unreconciled, which is correct for a bill.

The amount owing drives the bills view (month-over-month utility totals).
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect, resolve
from ..models import ParsedAccount, StatementResult
from ..registry import register

_MONEY = re.compile(r"\$\s?-?[\d,]+\.\d{2}")
_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _cents(token: str) -> int:
    value = token.replace("$", "").replace(",", "").strip()
    return int(round(float(value) * 100))


def _money_after(lines: list[str], label: str) -> Optional[int]:
    """First money value on or after the line containing ``label``."""
    for idx, line in enumerate(lines):
        if label.lower() in line.lower():
            for probe in lines[idx:]:
                match = _MONEY.search(probe)
                if match:
                    return _cents(match.group(0))
    return None


def _long_date(text: str) -> Optional[date]:
    match = re.search(r"([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})", text)
    if not match:
        return None
    month = _MONTHS.get(match.group(1).lower())
    if month is None:
        return None
    return date(int(match.group(3)), month, int(match.group(2)))


def _date_range(text: str) -> tuple[Optional[date], Optional[date]]:
    """Parse a ``Mon D, YYYY - Mon D, YYYY`` billing period."""
    match = re.search(
        r"([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})\s*-\s*"
        r"([A-Za-z]{3}[a-z]*\s+\d{1,2},\s*\d{4})",
        text,
    )
    if not match:
        return None, None
    return _long_date(match.group(1)), _long_date(match.group(2))


@register(detect.ENBRIDGE, doc_types=[detect.UTILITY_BILL])
class EnbridgeBillParser:
    """Enbridge Gas bill: ``Total Amount`` owing over a ``Billing Period``."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text or extracted.first_page_text
        lines = text.splitlines()

        amount_due = _money_after(lines, "Total Amount")
        if amount_due is None:
            return None

        period_start = period_end = None
        for idx, line in enumerate(lines):
            if "billing period" in line.lower():
                window = " ".join(lines[idx : idx + 2])
                period_start, period_end = _date_range(window)
                break

        account_last4 = None
        # Enbridge prints the account number in grouped digits, e.g.
        # "91 00 71 08775 6".
        acct = re.search(r"\d{2} \d{2} \d{2} \d{5} \d", text)
        if acct:
            account_last4 = re.sub(r"\D", "", acct.group(0))[-4:]

        account = ParsedAccount(
            product="Gas",
            account_last4=account_last4,
            owner=resolve.infer_owner([text]),
            currency="CAD",
            type="utility",
        )
        return StatementResult(
            institution=detect.ENBRIDGE,
            doc_type=detect.UTILITY_BILL,
            account=account,
            period_start=period_start,
            period_end=period_end,
            amount_due_cents=amount_due,
        )


@register(detect.MILTON_HYDRO, doc_types=[detect.UTILITY_BILL])
class MiltonHydroBillParser:
    """Milton Hydro bill. Handles both the mailed layout (with a payment slip
    carrying ``Amount Due:``) and the online layout (total printed just before
    the ``Payment Due on`` date)."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text or extracted.first_page_text
        lines = text.splitlines()

        amount_due = _money_after(lines, "Amount Due:")
        if amount_due is None:
            amount_due = self._amount_before_due_date(lines)
        if amount_due is None:
            return None

        period_start = period_end = None
        for idx, line in enumerate(lines):
            if "for the period of" in line.lower():
                window = " ".join(lines[idx : idx + 2])
                period_start, period_end = _date_range(window)
                break

        account_last4 = None
        acct = re.search(r"(\d{5,})-(\d{2})", text)
        if acct:
            account_last4 = (acct.group(1) + acct.group(2))[-4:]

        account = ParsedAccount(
            product="Hydro",
            account_last4=account_last4,
            owner=resolve.infer_owner([text]),
            currency="CAD",
            type="utility",
        )
        return StatementResult(
            institution=detect.MILTON_HYDRO,
            doc_type=detect.UTILITY_BILL,
            account=account,
            period_start=period_start,
            period_end=period_end,
            amount_due_cents=amount_due,
        )

    @staticmethod
    def _amount_before_due_date(lines: list[str]) -> Optional[int]:
        for idx, line in enumerate(lines):
            if line.strip().lower() == "payment due on":
                # Layout order is: <amount>, <due date>, "Payment Due on".
                for probe in reversed(lines[max(0, idx - 3) : idx]):
                    match = _MONEY.search(probe)
                    if match:
                        return _cents(match.group(0))
        return None


@register(detect.TELUS, doc_types=[detect.UTILITY_BILL])
class TelusBillParser:
    """TELUS Mobility bill: ``Total new charges`` for the billing month."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text or extracted.first_page_text
        lines = text.splitlines()

        amount_due = _money_after(lines, "Total new charges")
        if amount_due is None:
            amount_due = _money_after(lines, "Total due")
        if amount_due is None:
            return None

        acct = re.search(r"Account number:\s*([0-9]+)", text)
        account_last4 = acct.group(1)[-4:] if acct else None

        period_end = None
        bill = re.search(r"Your TELUS Mobility Bill\s*\n?\s*(.+)", text)
        if bill:
            period_end = _long_date(bill.group(1))
        if period_end is None:
            period_end = _long_date(text)

        account = ParsedAccount(
            product="Mobility",
            account_last4=account_last4,
            owner=resolve.infer_owner([text]),
            currency="CAD",
            type="utility",
        )
        return StatementResult(
            institution=detect.TELUS,
            doc_type=detect.UTILITY_BILL,
            account=account,
            period_end=period_end,
            amount_due_cents=amount_due,
        )

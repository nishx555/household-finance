"""Wealthsimple monthly statement parsers.

Two statement shapes occur in the corpus, both detected as
``detect.INVESTMENT_STATEMENT``:

* **Order-Execution-Only (OEO) investment statements** -- FHSA, TFSA, Spousal
  RRSP, Non-registered and Crypto. Header block ``Account No. / Owner / Statement
  Period``; a ``Portfolio Cash`` box with ``Last Statement Cash Balance`` and
  ``Closing Cash Balance``; and an ``Activity - Current period`` table with
  ``Debit`` (or ``Charged`` for crypto), ``Credit`` and running ``Balance``
  columns.
* **Chequing monthly statements** -- the Wealthsimple Cash/Chequing product.
  ``Account number: <digits>``, a ``Your <month> summary`` box with an opening
  and a closing ``BALANCE`` line, and an ``Activity`` table.

All figures are ``$CAD``. Each activity row is emitted as its own
``ParsedTransaction`` carrying the printed running balance in
``balance_after_cents`` so overlapping statements dedupe correctly. Direction is
set so ``opening + sum(signed) == closing`` (reconcile.py): a credit increases
the running cash balance, a debit decreases it.

Balance-confirmation letters are a separate document type and are not handled
here (see FEAT-003-parsers-ws-utilities.md for the deferred net-worth-snapshot
note).
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect, resolve
from ..models import (
    CREDIT,
    DEBIT,
    ParsedAccount,
    ParsedTransaction,
    StatementResult,
)
from ..registry import register

# A money token as printed by Wealthsimple, e.g. ``$0.94`` or ``$-35.55``.
_MONEY = re.compile(r"\$-?[\d,]+\.\d{2}")
# A line that is nothing but an amount (the debit/credit/balance columns each
# sit alone on their own line). The balance column sometimes omits the ``$``.
_VALUE_LINE = re.compile(r"^\$?-?[\d,]+\.\d{2}$")
# The start of an activity row: an ISO date at line start, followed by a space
# (then the transaction code) or end of line (code is on the next line). The
# trailing lookahead stops description lines like ``2022-09-07), FX Rate: ...``
# from being mistaken for a new row.
_ACTIVITY_ROW = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:\s|$)")
# A Wealthsimple account code such as ``HQ4XXXX00CAD`` or ``WK2XXXX00CAD``.
_WS_CODE = re.compile(r"\b[A-Z0-9]{7,10}CAD\b")
# A bare "page N of M" / "N/M" footer line to ignore inside the activity table.
_PAGE_FOOTER = re.compile(r"^\d+/\d+$")

# Markers that end the activity table on OEO statements.
_ACTIVITY_TERMINATORS = (
    "LEVERAGE DISCLOSURE",
    "STATEMENT NOTES",
    "Information about Statement Codes",
    "ENDNOTES",
)

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "oct": 10, "nov": 11, "dec": 12,
}


def _cents(token: str) -> int:
    """Turn a ``$1,637.17`` / ``$-35.55`` token into integer cents."""
    value = token.replace("$", "").replace(",", "").strip()
    return int(round(float(value) * 100))


def _first_money_after(lines: list[str], label: str) -> Optional[int]:
    """Return the first money value on or after the line containing ``label``."""
    for idx, line in enumerate(lines):
        if label.lower() in line.lower():
            for probe in lines[idx:]:
                match = _MONEY.search(probe)
                if match:
                    return _cents(match.group(0))
    return None


def _ws_last4(code: str) -> str:
    """Identify an account by the 4 chars before the trailing currency suffix."""
    core = code[:-3] if code.upper().endswith("CAD") else code
    return core[-4:]


def _long_date(text: str) -> Optional[date]:
    """Parse a ``Mon D, YYYY`` date (e.g. ``Jun 30, 2025``)."""
    match = re.search(r"([A-Za-z]{3})[a-z]*\s+(\d{1,2}),\s*(\d{4})", text)
    if not match:
        return None
    month = _MONTHS.get(match.group(1).lower())
    if month is None:
        return None
    return date(int(match.group(3)), month, int(match.group(2)))


@register(detect.WEALTHSIMPLE, doc_types=[detect.INVESTMENT_STATEMENT])
class WealthsimpleStatementParser:
    """Parse OEO investment and Cash/Chequing monthly statements."""

    def parse(
        self, extracted, detection
    ) -> Optional[StatementResult]:
        text = extracted.text or extracted.first_page_text
        lowered = text.lower()
        # CRM2 annual performance reports share the OEO header but carry no
        # monthly activity or cash balances; they are not monthly statements.
        if "annual period ending" in lowered:
            return None
        if "order execution only" in lowered or "portfolio cash" in lowered:
            return self._parse_oeo(text, extracted.name)
        if (
            "chequing monthly statement" in lowered
            or "cash monthly statement" in lowered
            or "account number:" in lowered
        ):
            return self._parse_chequing(text, extracted.name)
        return None

    # -- OEO investment statements ------------------------------------------
    def _parse_oeo(self, text: str, name: str = "") -> Optional[StatementResult]:
        lines = text.splitlines()

        code_match = _WS_CODE.search(text) or _WS_CODE.search(name or "")
        if not code_match:
            return None
        code = code_match.group(0)

        period_start = period_end = None
        period = re.search(
            r"(\d{4}-\d{2}-\d{2})\s*-\s*(\d{4}-\d{2}-\d{2})", text
        )
        if period:
            period_start = date.fromisoformat(period.group(1))
            period_end = date.fromisoformat(period.group(2))

        account_type, product = self._oeo_type(text)
        account = ParsedAccount(
            product=product,
            account_last4=_ws_last4(code),
            owner=resolve.infer_owner([text]),
            currency="CAD",
            type=account_type,
        )

        opening = _first_money_after(lines, "Last Statement Cash Balance")
        closing_box = _first_money_after(lines, "Closing Cash Balance")

        transactions = self._parse_oeo_activity(text)
        # The running-balance column is authoritative for reconciliation; the
        # "Closing Cash Balance" box floors negative crypto balances at $0.00.
        closing = transactions[-1].balance_after_cents if transactions else closing_box

        return StatementResult(
            institution=detect.WEALTHSIMPLE,
            doc_type=detect.INVESTMENT_STATEMENT,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=opening,
            closing_balance_cents=closing,
            transactions=transactions,
        )

    @staticmethod
    def _oeo_type(text: str) -> tuple[str, str]:
        lowered = text.lower()
        if "first home savings" in lowered:
            return "fhsa", "FHSA"
        if "tax-free savings" in lowered:
            return "tfsa", "TFSA"
        if "rrsp" in lowered:
            return "rrsp", "RRSP"
        # "crypto" alone appears in the leverage-disclosure boilerplate of every
        # statement; the CIPF note on an actual crypto account is specific.
        if "crypto trading" in lowered:
            return "crypto", "Crypto"
        return "investment", "Non-registered"

    def _parse_oeo_activity(self, text: str) -> list[ParsedTransaction]:
        marker = text.find("Activity - Current period")
        if marker == -1:
            return []
        lines = text[marker:].splitlines()

        # Split into per-transaction blocks. A block begins at a date row; the
        # transaction code is either the rest of that line or the next line.
        blocks: list[list[str]] = []
        current: Optional[list[str]] = None
        for raw in lines:
            line = raw.strip()
            if not line or _PAGE_FOOTER.match(line):
                continue
            if any(term in line for term in _ACTIVITY_TERMINATORS):
                break
            if _ACTIVITY_ROW.match(line):
                current = [line]
                blocks.append(current)
            elif current is not None:
                current.append(line)

        transactions: list[ParsedTransaction] = []
        for body in blocks:
            iso = body[0][:10]
            # The remainder of the first line (after the date) is the txn code.
            cells = [body[0][10:].strip()] + body[1:] if body[0][10:].strip() else body[1:]
            values = [c for c in cells if _VALUE_LINE.match(c)]
            if len(values) < 3:
                continue  # no Debit/Credit/Balance triple -> not a posted row
            debit, credit, balance = (_cents(v) for v in values[-3:])
            description = " ".join(
                c for c in cells if not _VALUE_LINE.match(c)
            ).strip() or "Activity"
            if credit != 0:
                amount, direction = credit, CREDIT
            elif debit != 0:
                amount, direction = debit, DEBIT
            else:
                continue  # $0.00 / $0.00 row has no effect on the balance
            transactions.append(
                ParsedTransaction(
                    posted_date=date.fromisoformat(iso),
                    description=description,
                    amount_cents=abs(amount),
                    direction=direction,
                    balance_after_cents=balance,
                )
            )
        return transactions

    # -- Cash/Chequing monthly statements -----------------------------------
    def _parse_chequing(self, text: str, name: str = "") -> Optional[StatementResult]:
        lines = text.splitlines()

        # Key the account by the stable WS product code in the filename
        # (consistent across the older "Cash" and newer "Chequing" wording and
        # across statements that omit the in-text account number).
        code_match = _WS_CODE.search(name or "") or _WS_CODE.search(text)
        last4 = _ws_last4(code_match.group(0)) if code_match else None
        if last4 is None:
            acct = re.search(r"Account number:\s*([0-9]+)", text)
            last4 = acct.group(1)[-4:] if acct else None

        period_end = None
        period_start = None
        title = re.search(
            r"([A-Za-z]{3,9})\s+(\d{1,2})\s*-\s*([A-Za-z]{3,9})?\s*(\d{1,2}),\s*(\d{4})",
            text,
        )
        if title:
            year = int(title.group(5))
            start_month = _MONTHS.get(title.group(1)[:3].lower())
            end_month = _MONTHS.get((title.group(3) or title.group(1))[:3].lower())
            if start_month and end_month:
                period_start = date(year, start_month, int(title.group(2)))
                period_end = date(year, end_month, int(title.group(4)))

        # Opening and closing come from the two "<DATE> BALANCE" summary lines.
        balances: list[int] = []
        for idx, line in enumerate(lines):
            if line.strip().upper().endswith("BALANCE"):
                for probe in lines[idx + 1 : idx + 3]:
                    match = _MONEY.search(probe)
                    if match:
                        balances.append(_cents(match.group(0)))
                        break
        opening = balances[0] if balances else None
        closing = balances[1] if len(balances) > 1 else None

        account = ParsedAccount(
            product="Cash",
            account_last4=last4,
            owner=resolve.infer_owner([text]),
            currency="CAD",
            type="chequing",
        )
        return StatementResult(
            institution=detect.WEALTHSIMPLE,
            doc_type=detect.INVESTMENT_STATEMENT,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=opening,
            closing_balance_cents=closing,
            transactions=[],
        )

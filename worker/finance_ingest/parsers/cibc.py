"""CIBC deterministic parsers.

Two CIBC statement shapes in the corpus:

* **CIBC Account Statement** -- joint chequing and savings. A running-balance
  "Transaction details" ledger (Date / Description / Withdrawals / Deposits /
  Balance) with "Opening/Closing balance on <date>" in the account summary.
* **CIBC Costco World Mastercard** credit card -- an "at a glance" summary
  (Previous balance / Total balance) with "Your payments" (credits) and "Your
  new charges and credits" (debits) transaction sections.

Note on CIBC-Joint-Cheq/onlineStatement_2024-03-31.pdf (the file macOS PDFKit
rejects): it has no encryption and PyMuPDF reads it like any other CIBC Account
Statement, so it needs no special handling here -- the generic bank parser
covers it. See FEAT-003-parsers-scotia-cibc-rogers.md.

Credit-card (liability) balances are stored negative so a charge is a debit, a
payment a credit, and reconcile's invariant holds against Previous/Total balance.
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect, resolve
from ..models import CREDIT, DEBIT, ParsedAccount, ParsedTransaction, StatementResult
from ..registry import register
from . import _scr_common as c

_INSTITUTION = detect.CIBC


@register(_INSTITUTION, doc_types=[detect.BANK_STATEMENT])
class CibcBankParser:
    """CIBC Account Statement (chequing/savings) running-balance ledger."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text
        opening = _amount_after(text, r"Opening balance on [A-Za-z]+ \d{1,2},? \d{4}")
        closing = _amount_after(text, r"Closing balance on [A-Za-z]+ \d{1,2},? \d{4}")
        period_start, period_end = _for_period(text)
        if opening is None or closing is None or period_start is None or period_end is None:
            return None

        txns = c.ledger_transactions(
            extracted.words, opening, period_start, period_end, x_min=40, x_max=590
        )

        acct = ParsedAccount(
            product=None,
            account_last4=_cibc_account_last4(text),
            owner=resolve.infer_owner([extracted.first_page_text]),
            currency="CAD",
            type="savings" if "savings" in text.lower() else "chequing",
        )
        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=acct,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=opening,
            closing_balance_cents=closing,
            transactions=txns,
        )


@register(_INSTITUTION, doc_types=[detect.CREDIT_CARD_STATEMENT])
class CibcCreditParser:
    """CIBC Costco World Mastercard credit-card statement (liability)."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text
        previous = _amount_after(text, r"Previous balance")
        new_balance = _amount_after(text, r"Total balance")
        period_start, period_end = _to_period(text)
        if previous is None or new_balance is None or period_start is None:
            return None

        txns = _credit_transactions(extracted.words, period_start, period_end)

        acct = ParsedAccount(
            product="CIBC Costco Mastercard",
            account_last4=_cibc_card_last4(text),
            owner=resolve.infer_owner([extracted.first_page_text]),
            currency="CAD",
            type="credit_card",
        )
        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=acct,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=-previous,
            closing_balance_cents=-new_balance,
            amount_due_cents=max(new_balance, 0),
            transactions=txns,
        )


def _credit_transactions(pages_words, period_start, period_end) -> list[ParsedTransaction]:
    """Parse the payments (credits) and new-charges (debits) sections."""
    txns: list[ParsedTransaction] = []
    section = DEBIT
    for words in pages_words:
        for row in c.group_rows(words):
            tokens = [w for _, w in row]
            low = " ".join(tokens).lower()
            if "your payments" in low:
                section = CREDIT
                continue
            if "your new charges" in low or "your interest" in low or "your fees" in low:
                # Interest and fees are charges (debits), like new charges.
                section = DEBIT
                continue
            if low.startswith("total"):
                continue
            dates = c._leading_dates(tokens, limit=2)
            if not dates:
                continue
            money = [w for w in tokens if c.is_money(w)]
            if not money:
                continue
            amount = c.to_cents(money[-1])
            if amount is None:
                continue
            credit_marker = tokens[-1].upper() in ("-", "CR")
            direction = CREDIT if (section == CREDIT or credit_marker or amount < 0) else DEBIT
            post = dates[-1]
            posted = date(
                c.infer_year(post[0], post[1], period_start, period_end), post[0], post[1]
            )
            desc = " ".join(
                w
                for w in tokens[2 * len(dates):]
                if not c.is_money(w) and w not in ("-", "CR") and w != "\u00dd"
            ).strip()
            txns.append(
                ParsedTransaction(
                    posted_date=posted,
                    description=desc,
                    amount_cents=abs(amount),
                    direction=direction,
                )
            )
    return txns


def _amount_after(text: str, label: str) -> Optional[int]:
    return c.amount_after(text, label)


_PERIOD = (
    r"([A-Za-z]{3,9}) (\d{1,2})(?:,? (\d{4}))? to ([A-Za-z]{3,9}) (\d{1,2}),? (\d{4})"
)


def _for_period(text: str):
    return _build_period(re.search(r"For " + _PERIOD, text, re.IGNORECASE))


def _to_period(text: str):
    return _build_period(re.search(_PERIOD, text, re.IGNORECASE))


def _build_period(m):
    """Parse 'Mon DD[, YYYY] to Mon DD, YYYY'; infer the start year when absent."""
    if not m:
        return None, None
    start_month = c.MONTHS.get(m.group(1)[:3].lower())
    end_month = c.MONTHS.get(m.group(4)[:3].lower())
    if not start_month or not end_month:
        return None, None
    end_year = int(m.group(6))
    if m.group(3):
        start_year = int(m.group(3))
    else:
        start_year = end_year if start_month <= end_month else end_year - 1
    try:
        start = date(start_year, start_month, int(m.group(2)))
        end = date(end_year, end_month, int(m.group(5)))
    except ValueError:
        return None, None
    return start, end


def _cibc_account_last4(text: str) -> Optional[str]:
    m = re.search(r"Account number\s*\n?\s*([\d][\d-]+)", text, re.IGNORECASE)
    return c.last4(m.group(1)) if m else None


def _cibc_card_last4(text: str) -> Optional[str]:
    m = re.search(r"Account number\s*\n?\s*([0-9X ]*\d{4})", text, re.IGNORECASE)
    return c.last4(m.group(1)) if m else None

"""Scotiabank deterministic parsers.

Covers three Scotiabank statement shapes seen in the corpus:

* Preferred Package / Basic Plus **chequing** (and the per-year debit
  statements) -- a running-balance ledger with "Opening/Closing Balance on
  <date>" and positional withdrawn/deposited/Balance columns.
* **Scotia Momentum** Visa credit card -- a REF# / TRANS DATE / POST DATE /
  DETAILS / AMOUNT list with a trailing "-" marking a credit (payment).
* **ScotiaLine** personal line of credit -- identical layout to the credit card.

Money is integer cents. For the credit card and line of credit (liabilities)
the balance is stored negative (owing money is negative net worth) so a charge
is a debit and a payment is a credit, and reconcile's "credit adds, debit
subtracts" invariant holds against the printed Previous/New balance.
"""

from __future__ import annotations

import re
from datetime import date, timedelta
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
from . import _scr_common as c

_INSTITUTION = detect.SCOTIABANK


@register(_INSTITUTION, doc_types=[detect.BANK_STATEMENT])
class ScotiaBankParser:
    """Scotiabank chequing/savings running-balance statement."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text
        opening = _amount_after(text, r"Opening Balance on [A-Za-z]+ \d{1,2},? \d{4}")
        closing = _amount_after(text, r"Closing Balance on [A-Za-z]+ \d{1,2},? \d{4}")
        period_start = _date_after(text, r"Opening Balance on")
        period_end = _date_after(text, r"Closing Balance on")
        if opening is None or closing is None or period_start is None or period_end is None:
            return None

        txns = c.ledger_transactions(
            extracted.words, opening, period_start, period_end, x_min=55, x_max=448
        )

        acct = ParsedAccount(
            product=_scotia_product(text),
            account_last4=_scotia_account_last4(text),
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


@register(_INSTITUTION, doc_types=[detect.CREDIT_CARD_STATEMENT, detect.LINE_OF_CREDIT_STATEMENT])
class ScotiaRevolvingParser:
    """Scotia Momentum credit card and ScotiaLine line of credit (liabilities)."""

    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text
        previous = _amount_after(text, r"Previous balance")
        new_balance = _amount_after(text, r"New\s+Balance")
        if previous is None or new_balance is None:
            return None
        period_start, period_end = _statement_period(text)
        if period_start is None or period_end is None:
            return None

        txns = _revolving_transactions(extracted.words, period_start, period_end)

        is_loc = detection.doc_type == detect.LINE_OF_CREDIT_STATEMENT
        acct = ParsedAccount(
            product="ScotiaLine" if is_loc else "Scotia Momentum",
            account_last4=_scotia_card_last4(text),
            owner=resolve.infer_owner([extracted.first_page_text]),
            currency="CAD",
            is_business=detection.is_business,
            type="loc" if is_loc else "credit_card",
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


def _revolving_transactions(pages_words, period_start, period_end) -> list[ParsedTransaction]:
    """Parse the REF# / TRANS DATE / POST DATE / DETAILS / AMOUNT list.

    A credit (payment, return/credit voucher) is marked either by a trailing
    "-" attached to the amount ("2,000.00-") or by a separate "-" token to the
    right of the amount; both forms occur in the corpus.
    """
    txns: list[ParsedTransaction] = []
    for words in pages_words:
        for row in c.group_rows(words, x_min=70):
            tokens = [w for _, w in row]
            if len(tokens) < 4 or not re.fullmatch(r"\d{1,3}", tokens[0]):
                continue
            dates = c._leading_dates(tokens[1:], limit=2)
            if not dates:
                continue
            money_items = [(x, w) for x, w in row if c.is_money(w)]
            if not money_items:
                continue
            amt_x, amt_w = money_items[-1]
            signed = c.to_cents(amt_w)
            if signed is None:
                continue
            is_credit = signed < 0 or any(w == "-" and x > amt_x for x, w in row)
            post = dates[-1]
            posted = date(
                c.infer_year(post[0], post[1], period_start, period_end), post[0], post[1]
            )
            desc_start = 1 + 2 * len(dates)
            desc = " ".join(
                w for w in tokens[desc_start:] if not c.is_money(w) and w != "-"
            ).strip()
            txns.append(
                ParsedTransaction(
                    posted_date=posted,
                    description=desc,
                    amount_cents=abs(signed),
                    direction=CREDIT if is_credit else DEBIT,
                )
            )
    return txns


def _amount_after(text: str, label: str) -> Optional[int]:
    return c.amount_after(text, label)


def _date_after(text: str, label: str) -> Optional[date]:
    m = re.search(label + r"\s+([A-Za-z]+ \d{1,2},? \d{4})", text, re.IGNORECASE)
    return c.parse_long_date(m.group(1)) if m else None


def _statement_period(text: str):
    m = re.search(
        r"Statement\s+Period\s+([A-Za-z]{3} \d{1,2}, \d{4})\s*-\s*([A-Za-z]{3} \d{1,2}, \d{4})",
        text,
        re.IGNORECASE,
    )
    if m:
        return c.parse_long_date(m.group(1)), c.parse_long_date(m.group(2))
    # Older layout: the period start is missing from the text. Fall back to the
    # period end (or the statement date) and approximate the start a month back
    # so year inference and reconciliation still work.
    m2 = re.search(
        r"Statement\s+Period[^A-Za-z]*-\s*([A-Za-z]{3} \d{1,2}, \d{4})", text, re.IGNORECASE
    )
    end = c.parse_long_date(m2.group(1)) if m2 else None
    if end is None:
        sd = re.search(
            r"Statement date\s*\n?\s*([A-Za-z]{3} \d{1,2}, \d{4})", text, re.IGNORECASE
        )
        end = c.parse_long_date(sd.group(1)) if sd else None
    if end is None:
        return None, None
    return end - timedelta(days=31), end


def _scotia_product(text: str) -> Optional[str]:
    m = re.search(r"Your\s+(.+?)\s+account summary", text, re.IGNORECASE)
    return m.group(1).strip() if m else None


def _scotia_account_last4(text: str) -> Optional[str]:
    m = re.search(r"account number:\s*\n?\s*([\d][\d ]+\d)", text, re.IGNORECASE)
    return c.last4(m.group(1)) if m else None


def _scotia_card_last4(text: str) -> Optional[str]:
    m = re.search(r"Account\s*#\s*([0-9X ]*\d{4})", text, re.IGNORECASE)
    return c.last4(m.group(1)) if m else None

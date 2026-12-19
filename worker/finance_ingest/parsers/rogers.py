"""Rogers Bank deterministic parser.

Rogers Red Mastercard statements (rogersbank.com): an "Account Details" /
"Calculating your balance" summary (Previous balance / New Balance) and a
"Transaction Details" list of Trans Date / Post Date / Description / Amount.
A credit (payment or rebate) is printed with a leading minus on the amount.

The card is a liability, so the stored balance is negative: a purchase is a
debit, a payment/rebate a credit, and reconcile's "credit adds, debit
subtracts" invariant holds against the printed Previous/New balance.
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect, resolve
from ..models import CREDIT, DEBIT, ParsedAccount, ParsedTransaction, StatementResult
from ..registry import register
from . import _scr_common as c


@register(detect.ROGERS_BANK, doc_types=[detect.CREDIT_CARD_STATEMENT])
class RogersStatementParser:
    def parse(self, extracted, detection) -> Optional[StatementResult]:
        text = extracted.text
        previous = _amount_after(text, r"Previous balance")
        new_balance = _amount_after(text, r"New Balance")
        period_start, period_end = _statement_period(text)
        if previous is None or new_balance is None or period_start is None:
            return None

        txns = _rogers_transactions(extracted.words, period_start, period_end)

        acct = ParsedAccount(
            product="Rogers Red Mastercard",
            account_last4=_rogers_last4(text),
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


def _rogers_transactions(pages_words, period_start, period_end) -> list[ParsedTransaction]:
    txns: list[ParsedTransaction] = []
    for words in pages_words:
        for row in c.group_rows(words):
            tokens = [w for _, w in row]
            dates = c._leading_dates(tokens, limit=2)
            if len(dates) < 2:
                continue
            money = [w for w in tokens if c.is_money(w)]
            if not money:
                continue
            amount = c.to_cents(money[-1])
            if amount is None:
                continue
            post = dates[-1]
            posted = date(
                c.infer_year(post[0], post[1], period_start, period_end), post[0], post[1]
            )
            desc = " ".join(w for w in tokens[4:] if not c.is_money(w)).strip()
            txns.append(
                ParsedTransaction(
                    posted_date=posted,
                    description=desc,
                    amount_cents=abs(amount),
                    direction=CREDIT if amount < 0 else DEBIT,
                )
            )
    return txns


def _amount_after(text: str, label: str) -> Optional[int]:
    return c.amount_after(text, label)


def _statement_period(text: str):
    m = re.search(
        r"Statement\s+Period\s+([A-Za-z]{3} \d{1,2}, \d{4})\s*-\s*([A-Za-z]{3} \d{1,2}, \d{4})",
        text,
        re.IGNORECASE,
    )
    if not m:
        return None, None
    return c.parse_long_date(m.group(1)), c.parse_long_date(m.group(2))


def _rogers_last4(text: str) -> Optional[str]:
    m = re.search(r"Account Number\s*\n?\s*([0-9X ]*\d{4})", text, re.IGNORECASE)
    return c.last4(m.group(1)) if m else None

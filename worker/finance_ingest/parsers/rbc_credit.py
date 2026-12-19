"""RBC Canadian credit card and small-business CreditLine statement parser.

Covers the personal/joint/corporate RBC Mastercards (credit_card_statement) and
the "RBC Visa CreditLine for Small Business" (line_of_credit_statement); both
share the same activity layout:

    TRANSACTION DATE | POSTING DATE | ACTIVITY DESCRIPTION | AMOUNT ($)

A transaction row carries two "MON DD" dates on the left and a single signed
amount on the right (a right-hand sidebar of rates/contacts is ignored by
x-position). These are liability accounts: the stored balance is the negative
outstanding amount owed, a purchase (positive printed amount) is a DEBIT that
increases what is owed, and a payment/credit (negative printed amount) is a
CREDIT. Opening/closing come from PREVIOUS/NEW balance, stored negative, so
``opening + sum(signed) == closing`` reconciles when every charge, payment and
interest line is itemised (interest that appears only in the summary leaves a
flagged discrepancy, never an error).
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect
from ..models import (
    CREDIT,
    DEBIT,
    OWNER_CORP,
    ExtractedDocument,
    ParsedAccount,
    ParsedTransaction,
    StatementResult,
)
from ..registry import register
from ..resolve import infer_owner
from . import rbc_common as rc

# Amount column lives to the right of the description and left of the sidebar.
_AMOUNT_X_MIN = 290.0
_AMOUNT_X_MAX = 388.0
# Transaction-date column (the left-most "MON DD").
_DATE_X_MAX = 92.0
_DESC_X_MIN = 120.0


@register(
    detect.RBC,
    doc_types=[detect.CREDIT_CARD_STATEMENT, detect.LINE_OF_CREDIT_STATEMENT],
)
class RbcCreditStatementParser:
    def parse(
        self, extracted: ExtractedDocument, detection
    ) -> Optional[StatementResult]:
        text = extracted.text
        low = text.lower()

        prev_owed = _find_balance(
            low, [r"previous (?:account|statement) balance"]
        )
        # "Total Account Balance" is always printed with its amount adjacent and
        # equals the new/credit balance; the remittance-slip "NEW BALANCE" sits
        # above a row of several amounts so it is not adjacent. A credit balance
        # (payments exceeded charges) prints a negative amount, which maps to a
        # positive stored balance (the bank owes the cardholder).
        new_owed = _find_balance(
            low, [r"total account balance", r"new balance", r"credit balance"]
        )
        if prev_owed is None or new_owed is None:
            return None
        opening = -prev_owed
        closing = -new_owed

        period_start, period_end = self._period(low)

        last4 = None
        m_card = re.search(r"\*{2,4}\s*(\d{4})(?!\d)", text)
        if m_card:
            last4 = m_card.group(1)

        owner = infer_owner([text])
        is_business = (
            owner == OWNER_CORP
            or detection.is_business
            or detection.doc_type == detect.LINE_OF_CREDIT_STATEMENT
        )
        acct_type = "loc" if detection.doc_type == detect.LINE_OF_CREDIT_STATEMENT else "credit_card"

        account = ParsedAccount(
            product=None,
            account_last4=last4,
            owner=owner,
            currency="USD" if detection.is_usd else "CAD",
            is_business=is_business,
            type=acct_type,
        )

        if period_end is None:
            # Transaction lines print only day + month, so the year comes from
            # the statement period. Without a readable period we refuse to guess
            # (falling back to the current year or the filename is exactly what
            # stamped these January statements with future dates): flag the
            # statement and emit no transactions rather than inventing dates.
            return StatementResult(
                institution=detection.institution,
                doc_type=detection.doc_type,
                account=account,
                period_start=period_start,
                period_end=period_end,
                opening_balance_cents=opening,
                closing_balance_cents=closing,
                transactions=[],
                extra={
                    "parse_error": "statement period unreadable; "
                    "transaction years not inferred"
                },
            )

        transactions = self._extract_transactions(extracted, period_start, period_end)

        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=opening,
            closing_balance_cents=closing,
            transactions=transactions,
        )

    @staticmethod
    def _period(low: str):  # noqa: D401
        # Within-year statements print one year at the end ("statement from mar
        # 21 to apr 19, 2023"); a statement that straddles the year boundary
        # prints the start date's own year too ("statement from dec 20, 2022 to
        # jan 19, 2023"). Capture that optional start year so cross-year Dec->Jan
        # statements read a period instead of leaving it null (the bug that let
        # every row fall back to the current year).
        m = re.search(
            r"statement from ([a-z]+) (\d{1,2})(?:,\s*(\d{4}))? to "
            r"([a-z]+) (\d{1,2}),\s*(\d{4})",
            low,
        )
        if not m:
            return None, None
        start_mon = rc.month_num(m.group(1))
        end_mon = rc.month_num(m.group(4))
        if start_mon is None or end_mon is None:
            return None, None
        end_year = int(m.group(6))
        if m.group(3):
            start_year = int(m.group(3))
        else:
            start_year = end_year if start_mon <= end_mon else end_year - 1
        try:
            return (
                date(start_year, start_mon, int(m.group(2))),
                date(end_year, end_mon, int(m.group(5))),
            )
        except ValueError:
            return None, None

    def _extract_transactions(self, extracted, period_start, period_end):
        transactions: list[ParsedTransaction] = []
        for page_words in extracted.words:
            for row in rc.group_lines(page_words):
                txn = self._row_transaction(row, period_start, period_end)
                if txn is not None:
                    transactions.append(txn)
        return transactions

    def _row_transaction(self, row, period_start, period_end) -> Optional[ParsedTransaction]:
        posted = self._transaction_date(row, period_start, period_end)
        if posted is None:
            return None

        amount_toks = [
            w for w in row if _AMOUNT_X_MIN <= w[0] < _AMOUNT_X_MAX and (rc.is_amount(w[4]) or w[4] == "-")
        ]
        money = [w for w in amount_toks if rc.is_amount(w[4])]
        if not money:
            return None
        joined = "".join(w[4] for w in amount_toks)
        signed = rc.parse_cents(money[-1][4])
        if signed is None:
            return None
        negative = "-" in joined
        amount = abs(signed)
        # Payment/refund (negative) increases a liability toward zero -> CREDIT;
        # a purchase (positive) increases what is owed -> DEBIT.
        direction = CREDIT if negative else DEBIT

        description = " ".join(
            w[4] for w in row if _DESC_X_MIN <= w[0] < _AMOUNT_X_MIN
        ).strip()

        return ParsedTransaction(
            posted_date=posted,
            description=description,
            amount_cents=amount,
            direction=direction,
            balance_after_cents=None,
        )

    @staticmethod
    def _transaction_date(row, period_start, period_end) -> Optional[date]:
        left = [w for w in row if w[0] < _DATE_X_MAX]
        month = day = None
        for w in left:
            t = w[4].strip()
            mn = rc.month_num(t)
            if mn is not None and month is None:
                month = mn
            elif t.isdigit() and 1 <= int(t) <= 31 and day is None:
                day = int(t)
        if month is None or day is None:
            return None
        return date(rc.year_for_month(month, period_start, period_end), month, day)


def _find_balance(low: str, labels: list[str]) -> Optional[int]:
    """Return the first label immediately followed by a (possibly negative) amount.

    Prose mentions of a label (e.g. "pay your New Balance in full") are skipped
    because the amount-capturing pattern only matches when a money value follows.
    """
    for label in labels:
        m = re.search(label + r"\s*(-?\$?[\d,]+\.\d{2})", low)
        if m:
            return rc.parse_cents(m.group(1))
    return None

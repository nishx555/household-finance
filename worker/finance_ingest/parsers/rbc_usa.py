"""RBC Bank (USA, USD) debit and credit statement parsers.

Two formats, both in USD:

* Direct Checking debit ("Account Activity" table):
      Date | Transactions | Debits | Credits | Balance
  Dates are MM/DD/YYYY; debits/credits/balance sit in positional columns.

* VisaSignature credit card ("Transactions" table):
      Trans Date | Posting Date | Transaction Description | Amount ($)
  Dates are MM/DD (year from the statement period); the amount column may carry a
  leading "-" as a separate token for payments/credits.

The debit account holds positive cash (credits add, debits subtract). The credit
card is a liability: balances are stored negative, purchases are debits, payments
and credits are credits (see rbc_common for the shared sign convention).
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

from .. import detect
from ..models import (
    CREDIT,
    DEBIT,
    ExtractedDocument,
    ParsedAccount,
    ParsedTransaction,
    StatementResult,
)
from ..registry import register
from ..resolve import infer_owner
from . import rbc_common as rc


@register(detect.RBC_US, doc_types=[detect.BANK_STATEMENT])
class RbcUsaDebitStatementParser:
    def parse(self, extracted: ExtractedDocument, detection) -> Optional[StatementResult]:
        low = extracted.text.lower()

        # The closing balance may be negative (overdraft), e.g. "-$3.07".
        m_open = re.search(r"balance last statement\s*(-?\$?[\d,]+\.\d{2})", low)
        m_close = re.search(r"closing balance\s*(-?\$?[\d,]+\.\d{2})", low)
        if not (m_open and m_close):
            return None

        period_start, period_end = _period_dash_or_to(low)

        last4 = None
        m_acct = re.search(r"direct checking\s*(\d+)", low)
        if m_acct:
            last4 = m_acct.group(1)[-4:]

        account = ParsedAccount(
            account_last4=last4,
            owner=infer_owner([extracted.text]),
            currency="USD",
            is_business=False,
            type="chequing",
        )

        transactions = self._extract(extracted)

        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=rc.parse_cents(m_open.group(1)),
            closing_balance_cents=rc.parse_cents(m_close.group(1)),
            transactions=transactions,
        )

    def _extract(self, extracted) -> list[ParsedTransaction]:
        out: list[ParsedTransaction] = []
        for page_words in extracted.words:
            rows = rc.group_lines(page_words)
            idx, cols = self._header(rows)
            if idx is None:
                continue
            self._parse_rows(rows[idx + 1 :], cols, out)
        return out

    @staticmethod
    def _header(rows):
        for i, row in enumerate(rows):
            labels = {w[4].lower(): w[0] for w in row}
            if "debits" in labels and "credits" in labels and "balance" in labels:
                return i, {
                    "date": labels.get("date", 54.0),
                    "description": labels.get("transactions", 122.0),
                    "debit": labels["debits"],
                    "deposit": labels["credits"],
                    "balance": labels["balance"],
                }
        return None, None

    def _parse_rows(self, rows, cols, out):
        desc_x = cols["description"]
        wd_bound = (cols["debit"] + cols["deposit"]) / 2.0
        db_bound = (cols["deposit"] + cols["balance"]) / 2.0
        amount_min = cols["debit"] - 40.0

        for row in rows:
            desc = " ".join(
                w[4] for w in row if desc_x - 8 <= w[0] < amount_min
            ).strip()
            low_desc = desc.lower()
            if low_desc.startswith("opening balance"):
                continue
            if low_desc.startswith("closing balance"):
                break
            posted = self._row_date(row, cols["date"], desc_x)
            if posted is None:
                continue

            debit = credit = None
            for w in row:
                if w[0] < amount_min or not rc.is_amount(w[4]):
                    continue
                cents = rc.parse_cents(w[4])
                if cents is None:
                    continue
                c = rc.center_x(w)
                if c < wd_bound:
                    debit = cents
                elif c < db_bound:
                    credit = cents
            if debit is None and credit is None:
                continue
            if debit is not None:
                amount, direction = abs(debit), DEBIT
            else:
                amount, direction = abs(credit), CREDIT
            out.append(
                ParsedTransaction(
                    posted_date=posted,
                    description=desc,
                    amount_cents=amount,
                    direction=direction,
                )
            )

    @staticmethod
    def _row_date(row, date_x, desc_x) -> Optional[date]:
        for w in row:
            if date_x - 8 <= w[0] < desc_x - 8:
                m = re.fullmatch(r"(\d{2})/(\d{2})/(\d{4})", w[4])
                if m:
                    return date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
        return None


@register(detect.RBC_US, doc_types=[detect.CREDIT_CARD_STATEMENT])
class RbcUsaCreditStatementParser:
    _DATE_X_MAX = 145.0
    _DESC_X_MIN = 200.0
    _AMOUNT_X_MIN = 440.0

    def parse(self, extracted: ExtractedDocument, detection) -> Optional[StatementResult]:
        low = extracted.text.lower()

        m_prev = re.search(r"previous balance\s*\$?([\d,]+\.\d{2})", low)
        m_new = re.search(r"new balance\s*\$?([\d,]+\.\d{2})", low)
        if not (m_prev and m_new):
            return None

        prev_owed = rc.parse_cents(m_prev.group(1))
        new_owed = rc.parse_cents(m_new.group(1))

        period_start, period_end = _period_dash_or_to(low)

        last4 = None
        m_acct = re.search(r"account number ending in:\s*(\d{4})", low)
        if m_acct:
            last4 = m_acct.group(1)

        account = ParsedAccount(
            account_last4=last4,
            owner=infer_owner([extracted.text]),
            currency="USD",
            is_business=False,
            type="credit_card",
        )

        transactions = self._extract(extracted, period_start, period_end)

        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=-prev_owed if prev_owed is not None else None,
            closing_balance_cents=-new_owed if new_owed is not None else None,
            transactions=transactions,
        )

    def _extract(self, extracted, period_start, period_end):
        out: list[ParsedTransaction] = []
        for page_words in extracted.words:
            for row in rc.group_lines(page_words):
                txn = self._row(row, period_start, period_end)
                if txn is not None:
                    out.append(txn)
        return out

    def _row(self, row, period_start, period_end) -> Optional[ParsedTransaction]:
        posted = self._date(row, period_start, period_end)
        if posted is None:
            return None
        amount_toks = [
            w for w in row if w[0] >= self._AMOUNT_X_MIN and (rc.is_amount(w[4]) or w[4] == "-")
        ]
        money = [w for w in amount_toks if rc.is_amount(w[4])]
        if not money:
            return None
        signed = rc.parse_cents(money[-1][4])
        if signed is None:
            return None
        negative = any(w[4] == "-" for w in amount_toks) or signed < 0
        description = " ".join(
            w[4] for w in row if self._DESC_X_MIN <= w[0] < self._AMOUNT_X_MIN
        ).strip()
        return ParsedTransaction(
            posted_date=posted,
            description=description,
            amount_cents=abs(signed),
            direction=CREDIT if negative else DEBIT,
        )

    def _date(self, row, period_start, period_end) -> Optional[date]:
        for w in row:
            if w[0] < self._DATE_X_MAX:
                m = re.fullmatch(r"(\d{2})/(\d{2})", w[4])
                if m:
                    month, day = int(m.group(1)), int(m.group(2))
                    if 1 <= month <= 12 and 1 <= day <= 31:
                        return date(
                            rc.year_for_month(month, period_start, period_end), month, day
                        )
        return None


def _period_dash_or_to(low: str):
    """Parse 'Statement Period: <date> - <date>' or '<date> to <date>'."""
    m = re.search(
        r"statement period:\s*([a-z]+ \d{1,2}, \d{4})\s*(?:-|to)\s*([a-z]+ \d{1,2}, \d{4})",
        low,
    )
    if not m:
        return None, None
    return rc.parse_full_date(m.group(1)), rc.parse_full_date(m.group(2))

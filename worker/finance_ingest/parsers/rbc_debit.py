"""RBC personal and business chequing/savings statement parser.

Handles the "RBC personal banking account statement" (chequing and savings, for
the personal and shared/corp holders) and the corporate "Business Account
Statement". Both print a positional activity table with no ruled lines:

    Date | Description | Withdrawals ($) | Deposits ($) | Balance ($)        (personal)
    Date | Description | Cheques & Debits ($) | Deposits & Credits ($) | Balance ($)   (business)

Columns are assigned from word x-coordinates. Each statement prints a per-line
running balance, which the parser stores as ``balance_after_cents`` (a strong
dedupe disambiguator). Deposits are credits, withdrawals/cheques are debits, so
``opening + sum(signed) == closing`` reconciles.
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

# Legal/footer prose that can appear inside the activity table region.
_FOOTER_PHRASES = (
    "please check this account statement",
    "if you opted to receive",
    "please retain this statement",
    "important information about your account",
    "gst registration number",
    "trademark",
    "trade-mark",
    "public accountability statement",
)


@register(detect.RBC, doc_types=[detect.BANK_STATEMENT])
class RbcDebitStatementParser:
    def parse(
        self, extracted: ExtractedDocument, detection
    ) -> Optional[StatementResult]:
        text = extracted.text
        low = text.lower()

        # The "on <date>" suffix is absent on a first statement ("opening
        # balance $0.00") and the amount may be negative (overdraft).
        m_open = re.search(
            r"opening balance(?: on [a-z]+ \d{1,2}, \d{4})?\s*=?\s*(-?\$?[\d,]+\.\d{2})",
            low,
        )
        m_close = re.search(
            r"closing balance(?: on [a-z]+ \d{1,2}, \d{4})?\s*=?\s*(-?\$?[\d,]+\.\d{2})",
            low,
        )
        if not (m_open and m_close):
            # Not a deposit-account statement (e.g. a mortgage disclosure that
            # also says "Royal Bank of Canada"); let the registry fall back.
            return None

        opening = rc.parse_cents(m_open.group(1))
        closing = rc.parse_cents(m_close.group(1))

        m_period = re.search(
            r"([a-z]+ \d{1,2}, \d{4}) to ([a-z]+ \d{1,2}, \d{4})", low
        )
        period_start = rc.parse_full_date(m_period.group(1)) if m_period else None
        period_end = rc.parse_full_date(m_period.group(2)) if m_period else None

        m_acct = re.search(r"account number:\s*([\d][\d\- ]*\d)", low)
        last4 = None
        if m_acct:
            digits = re.sub(r"\D", "", m_acct.group(1))
            last4 = digits[-4:] if len(digits) >= 4 else None

        owner = infer_owner([text])
        is_business = owner == OWNER_CORP or "business account" in low
        acct_type = "savings" if "savings" in low[:1500] else "chequing"

        account = ParsedAccount(
            product=None,
            account_last4=last4,
            owner=owner,
            currency="USD" if detection.is_usd else "CAD",
            is_business=is_business,
            type=acct_type,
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

    def _extract_transactions(
        self,
        extracted: ExtractedDocument,
        period_start: Optional[date],
        period_end: Optional[date],
    ) -> list[ParsedTransaction]:
        transactions: list[ParsedTransaction] = []
        cur_date: Optional[date] = None
        for page_words in extracted.words:
            rows = rc.group_lines(page_words)
            header_idx, cols = self._find_header(rows)
            if header_idx is None:
                continue
            # The activity table spans pages; a transaction can continue onto the
            # next page's table without repeating its date, so the running date
            # is carried across pages rather than reset per page.
            cur_date = self._parse_page(
                rows[header_idx + 1 :], cols, period_start, period_end, transactions, cur_date
            )
        return transactions

    @staticmethod
    def _find_header(rows):
        """Locate the activity header and the three money columns.

        Amounts are right-aligned under the three "($)" column markers (which
        follow "Withdrawals"/"Cheques & Debits", "Deposits"/"Deposits & Credits"
        and "Balance"), so the right edge of each "($)" is the reference used to
        assign a column. The wide "Cheques & Debits" business label means its
        leftmost word is far from where its amounts sit, so the "($)" markers are
        more reliable than the label words. When the markers are missing the
        parser falls back to the label x-positions.
        """
        for i, row in enumerate(rows):
            labels = {w[4].lower(): w[0] for w in row}
            if not (
                "deposits" in labels
                and "balance" in labels
                and ("withdrawals" in labels or "cheques" in labels)
            ):
                continue
            markers = [rc.center_x(w) for w in row if w[4] == "($)"]
            if len(markers) == 3:
                r_debit, r_deposit, r_balance = sorted(markers)
            else:
                r_debit = labels.get("withdrawals", labels.get("cheques"))
                r_deposit = labels["deposits"]
                r_balance = labels["balance"]
            return i, {
                "date": labels.get("date", 45.0),
                "description": labels.get("description", 90.0),
                "debit": r_debit,
                "deposit": r_deposit,
                "balance": r_balance,
            }
        return None, None

    def _parse_page(self, rows, cols, period_start, period_end, out, cur_date):
        date_x = cols["date"]
        desc_x = cols["description"]
        wd_bound = (cols["debit"] + cols["deposit"]) / 2.0
        db_bound = (cols["deposit"] + cols["balance"]) / 2.0
        amount_min = cols["debit"] - 70.0

        pending_desc: list[str] = []
        last_txn: Optional[ParsedTransaction] = None

        for row in rows:
            toks = [w for w in row if w[0] >= date_x - 8]
            if not toks:
                continue
            desc_text = " ".join(
                w[4] for w in toks if desc_x - 8 <= w[0] < amount_min
            ).strip()
            low_desc = desc_text.lower()

            if low_desc.startswith("opening balance"):
                pending_desc = []
                last_txn = None
                continue
            if low_desc.startswith("closing balance"):
                break
            if any(p in low_desc for p in _FOOTER_PHRASES):
                # Legal/footer prose can sit between the header and a trailing
                # transaction (e.g. bonus interest); drop it so it neither
                # pollutes a description nor is mistaken for a transaction.
                pending_desc = []
                continue

            new_date = self._row_date(
                [w for w in toks if date_x - 8 <= w[0] < desc_x - 8], period_start, period_end
            )
            if new_date is not None:
                cur_date = new_date

            withdrawal = deposit = balance = None
            for w in toks:
                if w[0] < amount_min or not rc.is_amount(w[4]):
                    continue
                cents = rc.parse_cents(w[4])
                if cents is None:
                    continue
                right_edge = w[2]
                if right_edge < wd_bound:
                    withdrawal = cents
                elif right_edge < db_bound:
                    deposit = cents
                else:
                    balance = cents

            if withdrawal is not None or deposit is not None:
                if cur_date is None:
                    continue
                description = " ".join(filter(None, [" ".join(pending_desc), desc_text])).strip()
                if withdrawal is not None:
                    amount, direction = abs(withdrawal), DEBIT
                else:
                    amount, direction = abs(deposit), CREDIT
                txn = ParsedTransaction(
                    posted_date=cur_date,
                    description=description,
                    amount_cents=amount,
                    direction=direction,
                    balance_after_cents=balance,
                )
                out.append(txn)
                last_txn = txn
                pending_desc = []
            elif balance is not None and not desc_text:
                if last_txn is not None and last_txn.balance_after_cents is None:
                    last_txn.balance_after_cents = balance
            elif desc_text:
                pending_desc.append(desc_text)

        return cur_date

    @staticmethod
    def _row_date(date_toks, period_start, period_end) -> Optional[date]:
        day = month = None
        for w in date_toks:
            t = w[4].strip()
            if t.isdigit() and 1 <= int(t) <= 31 and day is None:
                day = int(t)
            elif rc.month_num(t) is not None and month is None:
                month = rc.month_num(t)
        if day is None or month is None:
            return None
        return date(rc.year_for_month(month, period_start, period_end), month, day)

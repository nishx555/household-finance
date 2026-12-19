"""RBC annual mortgage statement parser.

The annual statement is balance-only: it reports the principal balance remaining
at the statement date and the prior balance, with no dated transaction ledger to
reconcile (per the plan). The mortgage is a liability, so both balances are
stored negative. The companion "Mortgage Disclosure" document is not a statement
and is not handled here (it declines via the registry).
"""

from __future__ import annotations

import re
from typing import Optional

from .. import detect
from ..models import ExtractedDocument, ParsedAccount, StatementResult
from ..registry import register
from ..resolve import infer_owner
from . import rbc_common as rc


@register(detect.RBC, doc_types=[detect.ANNUAL_MORTGAGE_STATEMENT])
class RbcMortgageStatementParser:
    def parse(self, extracted: ExtractedDocument, detection) -> Optional[StatementResult]:
        low = extracted.text.lower()

        m_current = re.search(
            r"current \([a-z]+ \d{1,2}, \d{4}\)\s*\$?([\d,]+\.\d{2})", low
        )
        m_prior = re.search(
            r"prior \([a-z]+ \d{1,2}, \d{4}\)\s*\$?([\d,]+\.\d{2})", low
        )
        if m_current is None:
            return None

        current = rc.parse_cents(m_current.group(1))
        prior = rc.parse_cents(m_prior.group(1)) if m_prior else None

        m_period = re.search(
            r"for ([a-z]+ \d{1,2}, \d{4})\s*-\s*([a-z]+ \d{1,2}, \d{4})", low
        )
        period_start = rc.parse_full_date(m_period.group(1)) if m_period else None
        period_end = rc.parse_full_date(m_period.group(2)) if m_period else None

        last4: Optional[str] = None
        m_num = re.search(r"mortgage number:\s*([\d]+)", low)
        if m_num:
            last4 = m_num.group(1)[-4:]

        account = ParsedAccount(
            account_last4=last4,
            owner=infer_owner([extracted.text]),
            currency="CAD",
            is_business=False,
            type="mortgage",
        )

        return StatementResult(
            institution=detection.institution,
            doc_type=detection.doc_type,
            account=account,
            period_start=period_start,
            period_end=period_end,
            opening_balance_cents=-prior if prior is not None else None,
            closing_balance_cents=-current if current is not None else None,
            transactions=[],
        )

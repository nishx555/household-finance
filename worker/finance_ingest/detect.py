"""Institution and document-type identification from first-page text.

Rules are evaluated in order; the first whose every marker appears in the
(case-insensitive) text wins. Order matters: more specific institutions and
document types are listed before the generic ones (RBC Bank USA before generic
RBC, Scotia Momentum/ScotiaLine before a plain Scotia account, Wealthsimple
balance-confirmation letters before generic Wealthsimple statements).

Institution slugs are stable keys shared with the parser registry (parsers
register against the same slugs); they are not the human-readable
``institutions.name`` values, which the resolver layer maps.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from .models import Detection

# Institution slugs.
RBC = "rbc"
RBC_US = "rbc_us"
CIBC = "cibc"
SCOTIABANK = "scotiabank"
WEALTHSIMPLE = "wealthsimple"
ENBRIDGE = "enbridge"
MILTON_HYDRO = "milton_hydro"
TELUS = "telus"
ROGERS_BANK = "rogers_bank"

# Document-type slugs.
BANK_STATEMENT = "bank_statement"
CREDIT_CARD_STATEMENT = "credit_card_statement"
LINE_OF_CREDIT_STATEMENT = "line_of_credit_statement"
ANNUAL_MORTGAGE_STATEMENT = "annual_mortgage_statement"
MORTGAGE_DISCLOSURE = "mortgage_disclosure"
BALANCE_CONFIRMATION = "balance_confirmation"
INVESTMENT_STATEMENT = "investment_statement"
UTILITY_BILL = "utility_bill"
PAYMENT_RECEIPT = "payment_receipt"
OTHER = "other"


@dataclass(frozen=True)
class _Rule:
    markers: tuple[str, ...]
    institution: Optional[str]
    doc_type: str
    is_usd: bool = False
    is_business: bool = False


# Ordered, specific-first. Each marker is matched case-insensitively.
_RULES: tuple[_Rule, ...] = (
    # --- Scotiabank (all doc types) and the CIBC credit card: match these
    #     institution-specific markers before the RBC/generic rules, because
    #     other banks' names appear in these statements' transaction lines
    #     (e.g. a "ROYAL BANK OF CANADA" or "CIBC Mastercard" merchant on a
    #     Scotia statement). These markers do not occur on RBC pages, so this
    #     does not pre-empt the RBC rules (Scotia/CIBC parser track). ---
    _Rule(("scotia momentum",), SCOTIABANK, CREDIT_CARD_STATEMENT),
    _Rule(("scotialine",), SCOTIABANK, LINE_OF_CREDIT_STATEMENT),
    _Rule(("bank of nova scotia",), SCOTIABANK, BANK_STATEMENT),
    _Rule(("scotiabank",), SCOTIABANK, BANK_STATEMENT),
    _Rule(("cibc", "your account at a glance"), CIBC, CREDIT_CARD_STATEMENT),
    # --- RBC Bank (USA, USD) must beat generic RBC. The VisaSignature credit
    # card and the rbcbank.com "Direct Checking" statement carry their own
    # markers; the bare "rbc bank" rule stays last as a generic USD fallback so
    # it never pre-empts the Canadian rules below (Corp chequing statements say
    # "RBC banking representative", which contains "rbc bank"). ---
    _Rule(("visasignature",), RBC_US, CREDIT_CARD_STATEMENT, is_usd=True),
    _Rule(("rbcbank.com",), RBC_US, BANK_STATEMENT, is_usd=True),
    # --- RBC Canada document types, specific-first. The CreditLine and the
    # credit-card remittance slips both say "credit card payment centre", so the
    # small-business CreditLine rule must precede the credit-card rule, and both
    # precede the generic "royal bank of canada" bank statement. The CreditLine
    # marker drops the leading "visa" because the real text reads
    # "Visa\u2021 CreditLine for Small Business". ---
    _Rule(("annual mortgage statement",), RBC, ANNUAL_MORTGAGE_STATEMENT),
    _Rule(("mortgage disclosure",), RBC, MORTGAGE_DISCLOSURE),
    _Rule(("creditline for small business",), RBC, LINE_OF_CREDIT_STATEMENT, is_business=True),
    _Rule(("credit card payment centre",), RBC, CREDIT_CARD_STATEMENT),
    _Rule(("royal bank of canada",), RBC, BANK_STATEMENT),
    _Rule(("rbc bank",), RBC_US, BANK_STATEMENT, is_usd=True),
    # --- CIBC account statement (bank). The CIBC credit card and every
    #     Scotiabank doc type are matched earlier, at the top of the table. ---
    _Rule(("cibc",), CIBC, BANK_STATEMENT),
    # --- Wealthsimple: balance-confirmation letters before generic statements ---
    _Rule(("wealthsimple", "balance_confirmation"), WEALTHSIMPLE, BALANCE_CONFIRMATION),
    _Rule(("wealthsimple", "balance confirmation"), WEALTHSIMPLE, BALANCE_CONFIRMATION),
    _Rule(("wealthsimple",), WEALTHSIMPLE, INVESTMENT_STATEMENT),
    # --- Utilities ---
    _Rule(("enbridge",), ENBRIDGE, UTILITY_BILL),
    _Rule(("milton hydro",), MILTON_HYDRO, UTILITY_BILL),
    _Rule(("telus",), TELUS, UTILITY_BILL),
    # --- Rogers Bank credit card ---
    _Rule(("rogersbank.com",), ROGERS_BANK, CREDIT_CARD_STATEMENT),
    _Rule(("rogers bank",), ROGERS_BANK, CREDIT_CARD_STATEMENT),
)


def detect(text: str) -> Detection:
    """Identify institution + doc_type from first-page text.

    Unrecognized documents (one-off non-statements such as flight itineraries,
    tax notices or payment receipts) return ``institution=None`` with
    ``doc_type='other'`` so they are stored but not parsed as statements.
    """
    haystack = (text or "").lower()
    for rule in _RULES:
        if all(marker in haystack for marker in rule.markers):
            return Detection(
                institution=rule.institution,
                doc_type=rule.doc_type,
                is_usd=rule.is_usd,
                is_business=rule.is_business,
                marker=rule.markers[0],
            )
    return Detection(institution=None, doc_type=OTHER)

"""Generic, deterministic post-parse enrichment of parsed transactions.

Every parser returns a bank/card line as a ``ParsedTransaction`` with a
description, amount and direction. Rather than teach each of the 13 parsers to
derive the same downstream fields, the pipeline runs this one pass over their
output so no parser-specific work is duplicated and no data is dropped:

  * ``txn_type`` - purchase / payment / payroll / interest / fee / refund /
    transfer / e-transfer / dividend / contribution / withdrawal / ... derived
    from the description, the direction and the account type.
  * ``merchant`` / ``merchant_location`` - a cleaned merchant name and, where
    printed, a trailing CITY/PROV location.
  * ``is_transfer`` - own-account transfers and credit-card payments, so the
    reporting views never count them as spending or income.
  * ``original_currency`` / ``original_amount_cents`` / ``fx_rate`` - foreign
    currency details when the line prints them (flags travel candidates).
  * ``raw_text`` - defaults to the description when the parser did not capture
    a distinct source line.

The result is advisory: a user can always recategorize, and the rule engine in
the API can override. Nothing here is lossy - unknown stays ``other``.
"""

from __future__ import annotations

import re
from typing import Optional

from . import models
from .dedupe import normalize_description

# --- keyword tables (matched against the upper-cased description) ---
_TRANSFER_MARKERS = (
    "INTERNET TRANSFER",
    "MB-TRANSFER",
    "ONLINE TRANSFER",
    "TRANSFER TO",
    "TRANSFER FROM",
    "TFR-TO",
    "TFR-FR",
    "WS INV",
    "WEALTHSIMPLE",
)
_CC_PAYMENT_MARKERS = (
    "PAYMENT - THANK YOU",
    "PAYMENT THANK YOU",
    "PAIEMENT - MERCI",
    "MERCI PAIEMENT",
    "MB-CREDIT CARD",
    "CREDIT CARD/PRT",
    "PAYMENT RECEIVED",
    "PAIEMENT RECU",
)
_E_TRANSFER_MARKERS = ("E-TRANSFER", "ETRANSFER", "INTERAC E-TRANSFER", "EMAIL TRNSFR")
_PAYROLL_MARKERS = (
    "PAYROLL",
    "PAY/PAIE",
    "PAIE DE",
    "DIRECT DEPOSIT",
    "DIR DEP",
    "SALARY",
    "DEPOSIT PAYROLL",
)
_CONTRIBUTION_MARKERS = ("CONTRIBUTION", "RRSP CONTRIB", "TFSA CONTRIB", "FHSA CONTRIB")
_FEE_MARKERS = (
    "SERVICE CHARGE",
    "SERVICE FEE",
    "MONTHLY FEE",
    "ANNUAL FEE",
    "OVERLIMIT",
    "NSF FEE",
    "OVERDRAFT",
    "TRANSACTION FEE",
    "FOREIGN CURRENCY CONVERSION",
)
_INTEREST_MARKERS = ("INTEREST", "INTERET")
_REFUND_MARKERS = ("REFUND", "RETURN", "REBATE", "REVERSAL", "CREDIT VOUCHER")
_CASH_ADVANCE_MARKERS = ("CASH ADVANCE", "CASH WITHDRAWAL", "ATM WITHDRAWAL", "ABM WITHDRAWAL")
_BILL_PAYMENT_MARKERS = ("BILL PAYMENT", "PMT TO", "PAYMENT TO", "PREAUTHORIZED", "PRE-AUTH")
_DIVIDEND_MARKERS = ("DIVIDEND", "DISTRIBUTION", "DIV REINVEST")
_WITHDRAWAL_MARKERS = ("WITHDRAWAL", "WITHDRAW")
_DEPOSIT_MARKERS = ("DEPOSIT", "DEPOT")

# Noise prefixes to strip when deriving a merchant name.
_MERCHANT_PREFIXES = (
    "IDP PURCHASE -",
    "IDP PURCHASE",
    "POS PURCHASE -",
    "POS PURCHASE",
    "POINT OF SALE PURCHASE",
    "VISA DEBIT PURCHASE -",
    "VISA DEBIT PURCHASE",
    "INTERAC PURCHASE -",
    "INTERAC PURCHASE",
    "RETAIL PURCHASE",
    "PURCHASE -",
    "DEBIT PURCHASE",
    "PREAUTHORIZED DEBIT",
    "PRE-AUTH PAYMENT",
    "RECURRING PAYMENT",
    "WWW PURCHASE",
    "CONTACTLESS",
)
# Online aggregators that prefix the real merchant (Square, Toast, PayPal...).
_AGG_PREFIXES = re.compile(r"^(SQ|SQU|TST|SP|PY|PAYPAL|PP|GOOGLE|AMZN MKTP|APL)\s*[\*\-]\s*", re.I)
_PROVINCES = {
    "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT",
}
_ASSET_TYPES = {"chequing", "savings", "investment", "tfsa", "fhsa", "rrsp", "crypto"}
_LIABILITY_TYPES = {"credit_card", "loc", "mortgage"}

# Foreign-currency patterns, e.g. "FOREIGN CURRENCY USD 50.00 EXCHANGE RATE 1.3512".
_FX_AMOUNT = re.compile(r"(?:FOREIGN CURRENCY|FX)\s+([A-Z]{3})\s+([\d,]+\.\d{2})", re.I)
_FX_RATE = re.compile(r"EXCHANGE RATE\s+([\d.]+)", re.I)


def _has(upper: str, markers) -> bool:
    return any(m in upper for m in markers)


def classify_txn_type(upper: str, direction: str, account_type: Optional[str]) -> str:
    """Best-effort transaction type from the description, direction and account."""
    is_liability = account_type in _LIABILITY_TYPES
    if _has(upper, _CC_PAYMENT_MARKERS):
        return models.TXN_PAYMENT
    if _has(upper, _TRANSFER_MARKERS):
        return models.TXN_TRANSFER
    if _has(upper, _CONTRIBUTION_MARKERS):
        return models.TXN_CONTRIBUTION
    if _has(upper, _E_TRANSFER_MARKERS):
        return models.TXN_E_TRANSFER
    if _has(upper, _DIVIDEND_MARKERS):
        return models.TXN_DIVIDEND
    if _has(upper, _CASH_ADVANCE_MARKERS):
        return models.TXN_CASH_ADVANCE
    if _has(upper, _FEE_MARKERS):
        return models.TXN_FEE
    if _has(upper, _INTEREST_MARKERS):
        return models.TXN_INTEREST
    if direction == models.CREDIT:
        # money in
        if _has(upper, _PAYROLL_MARKERS):
            return models.TXN_PAYROLL
        if _has(upper, _REFUND_MARKERS):
            return models.TXN_REFUND
        if _has(upper, _DEPOSIT_MARKERS):
            return models.TXN_DEPOSIT
        if is_liability:
            # a credit on a card that is not a payment/refund is a reversal/credit
            return models.TXN_REFUND
        return models.TXN_DEPOSIT
    # money out
    if _has(upper, _WITHDRAWAL_MARKERS):
        return models.TXN_WITHDRAWAL
    if _has(upper, _BILL_PAYMENT_MARKERS):
        return models.TXN_BILL_PAYMENT
    return models.TXN_PURCHASE


def _is_own_transfer(txn_type: str) -> bool:
    """Own-account transfers + credit-card payments + investment contributions.

    These move money between the household's own accounts, so they must not be
    counted as spending or income (the reporting views exclude is_transfer)."""
    return txn_type in (models.TXN_TRANSFER, models.TXN_PAYMENT, models.TXN_CONTRIBUTION)


def extract_merchant(description: str) -> tuple[Optional[str], Optional[str]]:
    """Return (merchant, location) parsed from a transaction description."""
    text = re.sub(r"\s+", " ", (description or "").strip())
    if not text:
        return None, None
    upper = text.upper()
    for prefix in _MERCHANT_PREFIXES:
        if upper.startswith(prefix):
            text = text[len(prefix):].strip(" -")
            upper = text.upper()
            break
    text = _AGG_PREFIXES.sub("", text).strip()
    if not text:
        return None, None

    # Trailing location "... CITY PROV" -> keep the single city word + province
    # as the location, leaving the rest as the merchant.
    tokens = text.split(" ")
    location = None
    if (
        len(tokens) >= 3
        and tokens[-1].upper() in _PROVINCES
        and re.match(r"^[A-Za-z.'-]+$", tokens[-2])
    ):
        location = f"{tokens[-2]} {tokens[-1].upper()}"
        tokens = tokens[:-2]
    merchant = " ".join(tokens).strip(" #*-")
    # Drop a leading reference-number run and a trailing one.
    merchant = re.sub(r"^#?\d{3,}\s+", "", merchant)
    merchant = re.sub(r"\s+#?\d{3,}$", "", merchant).strip()
    if not merchant:
        return None, location
    return merchant[:120], location


def _extract_fx(upper: str) -> tuple[Optional[str], Optional[int], Optional[float]]:
    cur = amount = rate = None
    m = _FX_AMOUNT.search(upper)
    if m:
        cur = m.group(1).upper()
        try:
            amount = int(round(float(m.group(2).replace(",", "")) * 100))
        except ValueError:
            amount = None
    r = _FX_RATE.search(upper)
    if r:
        try:
            rate = float(r.group(1))
        except ValueError:
            rate = None
    return cur, amount, rate


def enrich_transaction(txn: models.ParsedTransaction, account_type: Optional[str]) -> None:
    """Fill derived fields on a single transaction in place (never overwrites a
    value a parser already set)."""
    if not txn.description_norm:
        txn.description_norm = normalize_description(txn.description)
    upper = txn.description.upper() if txn.description else ""

    if txn.raw_text is None:
        txn.raw_text = txn.description
    if txn.txn_type is None:
        txn.txn_type = classify_txn_type(upper, txn.direction, account_type)
    if txn.merchant is None:
        merchant, location = extract_merchant(txn.description)
        txn.merchant = merchant
        if txn.merchant_location is None:
            txn.merchant_location = location
    if txn.original_currency is None:
        cur, amount, rate = _extract_fx(upper)
        if cur:
            txn.original_currency = cur
            if txn.original_amount_cents is None:
                txn.original_amount_cents = amount
            if txn.fx_rate is None:
                txn.fx_rate = rate
    # Own-account transfer flag: honour a parser that already set it, else derive.
    if not txn.is_transfer:
        txn.is_transfer = _is_own_transfer(txn.txn_type)


def enrich_result(result: models.StatementResult) -> None:
    """Enrich every transaction on a parsed statement."""
    account_type = result.account.type if result.account else None
    for txn in result.transactions:
        enrich_transaction(txn, account_type)

"""Unit tests for the generic enrichment pass (txn_type, merchant, transfer, FX)."""

from datetime import date

from finance_ingest import enrich, models


def _txn(desc, direction=models.DEBIT, balance=None):
    return models.ParsedTransaction(
        posted_date=date(2026, 3, 1),
        description=desc,
        amount_cents=1234,
        direction=direction,
        balance_after_cents=balance,
    )


def test_classify_purchase_default():
    assert enrich.classify_txn_type("TIM HORTONS ANYTOWN ON", models.DEBIT, "chequing") == models.TXN_PURCHASE


def test_classify_credit_card_payment_and_transfer_flag():
    t = _txn("PAYMENT - THANK YOU/PAIEMENT - MERCI", direction=models.CREDIT)
    enrich.enrich_transaction(t, "credit_card")
    assert t.txn_type == models.TXN_PAYMENT
    assert t.is_transfer is True  # credit-card payment excluded from income


def test_classify_own_transfer():
    t = _txn("INTERNET TRANSFER 000123", direction=models.DEBIT)
    enrich.enrich_transaction(t, "chequing")
    assert t.txn_type == models.TXN_TRANSFER
    assert t.is_transfer is True


def test_classify_payroll_income_not_transfer():
    t = _txn("PAYROLL DEP ACME CORP", direction=models.CREDIT)
    enrich.enrich_transaction(t, "chequing")
    assert t.txn_type == models.TXN_PAYROLL
    assert t.is_transfer is False


def test_classify_interest_fee_refund():
    assert enrich.classify_txn_type("OVERDRAFT SERVICE CHARGE", models.DEBIT, "chequing") == models.TXN_FEE
    assert enrich.classify_txn_type("INTEREST PAID", models.CREDIT, "savings") == models.TXN_INTEREST
    assert enrich.classify_txn_type("AMAZON REFUND", models.CREDIT, "credit_card") == models.TXN_REFUND


def test_classify_dividend_contribution():
    assert enrich.classify_txn_type("DIVIDEND REINVEST", models.CREDIT, "tfsa") == models.TXN_DIVIDEND
    t = _txn("TFSA CONTRIBUTION", direction=models.CREDIT)
    enrich.enrich_transaction(t, "tfsa")
    assert t.txn_type == models.TXN_CONTRIBUTION
    assert t.is_transfer is True


def test_merchant_strips_pos_prefix_and_location():
    merchant, location = enrich.extract_merchant("IDP PURCHASE - 1234 LOBLAWS ANYTOWN ON")
    assert "LOBLAWS" in merchant.upper()
    assert location is not None and location.endswith("ON")


def test_raw_text_defaults_to_description():
    t = _txn("COSTCO WHOLESALE")
    enrich.enrich_transaction(t, "credit_card")
    assert t.raw_text == "COSTCO WHOLESALE"
    assert t.description_norm == "COSTCO WHOLESALE"


def test_fx_extraction_flags_foreign_currency():
    t = _txn("HOTEL PARIS FOREIGN CURRENCY EUR 120.00 EXCHANGE RATE 1.4712")
    enrich.enrich_transaction(t, "credit_card")
    assert t.original_currency == "EUR"
    assert t.original_amount_cents == 12000
    assert abs((t.fx_rate or 0) - 1.4712) < 1e-6


# --- fee / sign-direction regression (the "fee counted as income" bug) ---
# A chequing fee is money out: it must stay a debit, classify as a fee, and
# never be treated as an own-transfer (so it is not income). The remaining
# income/spending classification lives in the DB view (overview_class), which
# keeps a fee/spending-kind row out of income; enrich must not undo that by
# flipping the direction or mislabelling the type.

def test_service_charge_debit_stays_debit_fee_not_transfer():
    t = _txn("MONTHLY FEE SERVICE CHARGE", direction=models.DEBIT)
    enrich.enrich_transaction(t, "chequing")
    assert t.direction == models.DEBIT  # sign never flipped
    assert t.txn_type == models.TXN_FEE
    assert t.is_transfer is False  # a fee is not an own-account transfer


def test_fee_credit_classifies_as_fee_not_payroll_or_deposit():
    # Even a fee posted as a credit (e.g. a fee reversal in the deposit column)
    # classifies as a fee, never as payroll/deposit income.
    t = _txn("SERVICE CHARGE", direction=models.CREDIT)
    enrich.enrich_transaction(t, "chequing")
    assert t.txn_type == models.TXN_FEE
    assert t.txn_type not in (models.TXN_PAYROLL, models.TXN_DEPOSIT)
    assert t.is_transfer is False


def test_spending_refund_credit_not_classified_as_payroll():
    # A refund-style credit must not be read as payroll income.
    t = _txn("AMAZON REFUND", direction=models.CREDIT)
    enrich.enrich_transaction(t, "credit_card")
    assert t.txn_type == models.TXN_REFUND
    assert t.txn_type != models.TXN_PAYROLL
    assert t.direction == models.CREDIT

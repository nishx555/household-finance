"""Detection of the RBC document variants the RBC parsers consume.

These assert the RBC-specific rules added to ``detect.py``: the Canadian credit
card, the RBC Bank USA debit and credit cards, the small-business CreditLine,
and the ordering guarantees that keep Corp chequing statements (which mention an
"RBC banking representative") out of the USD rbc_us bucket and keep the
CreditLine out of the plain credit-card bucket. All text here is synthetic.
"""

from finance_ingest import detect


def test_rbc_canada_credit_card() -> None:
    result = detect.detect(
        "RBC ROYAL BANK\nCREDIT CARD PAYMENT CENTRE\n"
        "RBC\u00ae Cash Back Mastercard\nSTATEMENT FROM MAR 21 TO APR 19, 2024"
    )
    assert result.institution == detect.RBC
    assert result.doc_type == detect.CREDIT_CARD_STATEMENT
    assert result.is_usd is False


def test_rbc_us_debit_by_rbcbank_domain() -> None:
    result = detect.detect(
        "Account Statement For:\nDirect Checking 000105310000\n"
        "Visit Us Online:\nwww.rbcbank.com"
    )
    assert result.institution == detect.RBC_US
    assert result.doc_type == detect.BANK_STATEMENT
    assert result.is_usd is True


def test_rbc_us_credit_card_by_visasignature() -> None:
    result = detect.detect(
        "VisaSignature Credit CardStatement\nIssued By: RBC Bank\n"
        "Primary Account Number Ending in: 0000"
    )
    assert result.institution == detect.RBC_US
    assert result.doc_type == detect.CREDIT_CARD_STATEMENT
    assert result.is_usd is True


def test_rbc_small_business_creditline_with_ligature() -> None:
    # Real statements print "Visa\u2021 CreditLine for Small Business"; the \u2021
    # between "Visa" and "CreditLine" is why the marker drops the leading "visa".
    result = detect.detect(
        "RBC\u00ae Visa\u2021 CreditLine for Small Business\u2122\n"
        "99887766 CANADA INC  4514 05** **** 0000\nCREDIT CARD PAYMENT CENTRE"
    )
    assert result.institution == detect.RBC
    assert result.doc_type == detect.LINE_OF_CREDIT_STATEMENT
    assert result.is_business is True


def test_corp_chequing_not_misread_as_usd_rbc_us() -> None:
    # Corp chequing statements say "please contact your RBC banking
    # representative" (contains "rbc bank") but must resolve to the Canadian
    # bank statement, not the USD rbc_us bucket.
    result = detect.detect(
        "Royal Bank of Canada\nYour RBC personal banking account statement\n"
        "How to reach us: please contact your RBC banking representative"
    )
    assert result.institution == detect.RBC
    assert result.doc_type == detect.BANK_STATEMENT
    assert result.is_usd is False

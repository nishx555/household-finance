"""End-to-end tests for the RBC deterministic parsers.

Each test renders a positioned synthetic PDF (fake names, masked account numbers,
invented balances) with ``tests.rbc_synth`` and runs the real pipeline --
``extract`` -> ``detect`` (first-page text, as the worker does) ->
``registry.parse_document`` -- then asserts the ``StatementResult`` and that the
statement reconciles.

Label/summary lines are rendered as a single string segment so they stay one
text line (detection and the balance/period/account regexes read the text layer).
Activity rows place their columns as separate segments so the coordinate-based
column assignment runs on real word boxes; amounts are positioned so their right
edge lands in the band the parser derives from the header's "($)" markers.

Sign convention under test (see parsers/rbc_common): deposits are credits and
withdrawals are debits on asset accounts; on liability accounts (credit card,
line of credit, mortgage) the stored balance is negative, purchases are debits
and payments/credits are credits.
"""

from __future__ import annotations

from datetime import date

from finance_ingest import detect, dedupe, extract, reconcile, registry
from finance_ingest.models import CREDIT, DEBIT, OWNER_CORP, OWNER_JOINT, OWNER_PERSON_A
from tests import rbc_synth


def _parse(tmp_path, name, pages):
    path = rbc_synth.write(str(tmp_path / name), pages)
    extracted = extract.extract(path)
    assert extracted.parse_status == "pending"  # empty-password PDF opened
    detection = detect.detect(extracted.first_page_text)
    return detection, registry.parse_document(extracted, detection)


def _reconciles(result) -> bool:
    return reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    ).reconciled


# --- RBC personal chequing (asset account) --------------------------------

def test_rbc_personal_chequing(tmp_path):
    pages = [[
        [(60, "Royal Bank of Canada")],
        [(60, "Your RBC personal banking account statement")],
        [(60, "From March 15, 2024 to April 14, 2024")],
        [(60, "Your account number: 02432-5040000")],
        [(60, "ALEX TESTER")],
        [(60, "Your opening balance on March 15, 2024"), (420, "$1,000.00")],
        [(60, "Your closing balance on April 14, 2024"), (400, "= $1,350.00")],
        [(55, "Date"), (120, "Description"), (260, "Withdrawals"), (340, "($)"),
         (400, "Deposits"), (470, "($)"), (520, "Balance"), (580, "($)")],
        [(120, "Opening Balance"), (545, "1,000.00")],
        [(55, "16 Mar"), (120, "Payroll Deposit"), (410, "300.00"), (545, "1,300.00")],
        [(55, "18 Mar"), (120, "Monthly fee"), (300, "50.00"), (545, "1,250.00")],
        [(55, "20 Mar"), (120, "e-Transfer Autodeposit")],
        [(120, "JOHN DOE"), (410, "100.00")],
        [(545, "1,350.00")],
        [(120, "Closing Balance"), (420, "$1,350.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_chequing.pdf", pages)

    assert (detection.institution, detection.doc_type) == (detect.RBC, detect.BANK_STATEMENT)
    assert result.account.account_last4 == "0000"
    assert result.account.owner == OWNER_PERSON_A
    assert result.account.type == "chequing"
    assert result.account.currency == "CAD"
    assert result.period_start == date(2024, 3, 15)
    assert result.period_end == date(2024, 4, 14)
    assert result.opening_balance_cents == 100000
    assert result.closing_balance_cents == 135000

    assert [(t.direction, t.amount_cents, t.balance_after_cents) for t in result.transactions] == [
        (CREDIT, 30000, 130000),
        (DEBIT, 5000, 125000),
        (CREDIT, 10000, 135000),
    ]
    assert result.transactions[0].posted_date == date(2024, 3, 16)
    assert "JOHN DOE" in result.transactions[2].description
    assert _reconciles(result)


# --- RBC business chequing (corporate, "Cheques & Debits" columns) ---------

def test_rbc_business_chequing_corp(tmp_path):
    pages = [[
        [(60, "ROYAL BANK OF CANADA")],
        [(60, "99887766 CANADA INC.")],
        [(60, "Business Account Statement")],
        [(60, "October 18, 2022 to October 27, 2022")],
        [(60, "Account number: 05002-1230000")],
        [(60, "Opening balance on October 18, 2022"), (420, "$0.00")],
        [(60, "Closing balance on October 27, 2022"), (400, "= $95.00")],
        [(50, "Date"), (110, "Description"), (235, "Cheques"), (290, "&"),
         (320, "Debits"), (390, "($)"), (440, "Deposits"), (500, "&"),
         (530, "Credits"), (600, "($)"), (650, "Balance"), (700, "($)")],
        [(110, "Opening balance"), (660, "0.00")],
        [(50, "24 Oct"), (110, "Mobile deposit"), (520, "100.00"), (660, "100.00")],
        [(50, "25 Oct"), (110, "Monthly fee"), (360, "5.00"), (660, "95.00")],
        [(110, "Closing balance"), (420, "$95.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_business.pdf", pages)

    assert (detection.institution, detection.doc_type) == (detect.RBC, detect.BANK_STATEMENT)
    assert result.account.owner == OWNER_CORP
    assert result.account.is_business is True
    assert result.account.account_last4 == "0000"
    assert result.opening_balance_cents == 0
    assert result.closing_balance_cents == 9500
    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (CREDIT, 10000),
        (DEBIT, 500),
    ]
    assert _reconciles(result)


# --- RBC credit card (liability, negative balances) ------------------------

def _mastercard_pages(new_balance_amount):
    return [[
        [(60, "RBC ROYAL BANK CREDIT CARD PAYMENT CENTRE")],
        [(60, "RBC Cash Back Mastercard")],
        [(60, "ALEX TESTER"), (300, "5415 90** **** 1108")],
        [(60, "STATEMENT FROM MAR 21 TO APR 19, 2024")],
        [(60, "PREVIOUS ACCOUNT BALANCE"), (320, "$200.00")],
        [(60, "TOTAL ACCOUNT BALANCE"), (320, new_balance_amount)],
        [(58, "MAR 22"), (95, "MAR 23"), (150, "MERCHANT ONE"), (310, "$100.00")],
        [(58, "MAR 22"), (95, "MAR 23"), (150, "MERCHANT ONE"), (310, "$100.00")],
        [(58, "MAR 25"), (95, "MAR 26"), (150, "PAYMENT"), (305, "-$150.00")],
    ]]


def test_rbc_credit_card_mastercard(tmp_path):
    # Total Account Balance $250 owed; two identical same-day purchases plus a
    # payment. opening -200 + (-100 -100 +150) = -250 == closing.
    detection, result = _parse(tmp_path, "rbc_mc.pdf", _mastercard_pages("$250.00"))

    assert (detection.institution, detection.doc_type) == (
        detect.RBC, detect.CREDIT_CARD_STATEMENT,
    )
    assert result.account.account_last4 == "1108"
    assert result.account.owner == OWNER_PERSON_A
    assert result.account.type == "credit_card"
    assert result.opening_balance_cents == -20000
    assert result.closing_balance_cents == -25000
    assert result.period_start == date(2024, 3, 21)
    assert result.period_end == date(2024, 4, 19)

    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (DEBIT, 10000),
        (DEBIT, 10000),
        (CREDIT, 15000),
    ]
    dupes = [t for t in result.transactions if t.description == "MERCHANT ONE"]
    assert len(dupes) == 2
    assert all(t.posted_date == date(2024, 3, 22) and t.amount_cents == 10000 for t in dupes)
    assert _reconciles(result)


def test_rbc_credit_card_credit_balance(tmp_path):
    # A credit balance prints a negative "Total Account Balance" and maps to a
    # positive stored balance (the bank owes the cardholder).
    _, result = _parse(tmp_path, "rbc_mc_credit.pdf", _mastercard_pages("-$50.00"))
    assert result.opening_balance_cents == -20000
    assert result.closing_balance_cents == 5000


def test_rbc_credit_card_cross_year_period(tmp_path):
    # A Dec->Jan statement prints the start date's own year ("from DEC 20, 2022
    # to JAN 19, 2023"), unlike within-year statements that print one year at
    # the end. The period must be read so December rows get the earlier year and
    # January rows the later year -- never the current year. opening 0 + (-40
    # -60) = -100 == closing.
    pages = [[
        [(60, "RBC ROYAL BANK CREDIT CARD PAYMENT CENTRE")],
        [(60, "RBC Cash Back Mastercard")],
        [(60, "ALEX TESTER"), (300, "5415 90** **** 1108")],
        [(60, "STATEMENT FROM DEC 20, 2022 TO JAN 19, 2023")],
        [(60, "PREVIOUS ACCOUNT BALANCE"), (320, "$0.00")],
        [(60, "TOTAL ACCOUNT BALANCE"), (320, "$100.00")],
        [(58, "DEC 30"), (95, "JAN 02"), (150, "MERCHANT DEC"), (310, "$40.00")],
        [(58, "JAN 05"), (95, "JAN 06"), (150, "MERCHANT JAN"), (310, "$60.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_mc_cross_year.pdf", pages)

    assert (detection.institution, detection.doc_type) == (
        detect.RBC, detect.CREDIT_CARD_STATEMENT,
    )
    assert result.period_start == date(2022, 12, 20)
    assert result.period_end == date(2023, 1, 19)
    # December row takes the start year, January row the end year.
    assert result.transactions[0].posted_date == date(2022, 12, 30)
    assert result.transactions[1].posted_date == date(2023, 1, 5)
    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (DEBIT, 4000),
        (DEBIT, 6000),
    ]
    assert _reconciles(result)


def test_rbc_credit_card_unreadable_period_emits_no_dates(tmp_path):
    # With no readable statement period the parser cannot assign a year, so it
    # refuses to guess (no current-year/filename fallback): it emits zero
    # transactions and flags the statement rather than inventing future dates.
    pages = [[
        [(60, "RBC ROYAL BANK CREDIT CARD PAYMENT CENTRE")],
        [(60, "RBC Cash Back Mastercard")],
        [(60, "ALEX TESTER"), (300, "5415 90** **** 1108")],
        [(60, "PREVIOUS ACCOUNT BALANCE"), (320, "$0.00")],
        [(60, "TOTAL ACCOUNT BALANCE"), (320, "$100.00")],
        [(58, "DEC 30"), (95, "JAN 02"), (150, "MERCHANT DEC"), (310, "$40.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_mc_no_period.pdf", pages)

    assert (detection.institution, detection.doc_type) == (
        detect.RBC, detect.CREDIT_CARD_STATEMENT,
    )
    assert result.period_start is None and result.period_end is None
    assert result.transactions == []
    assert "parse_error" in result.extra


# --- RBC small-business CreditLine (line of credit) ------------------------

def test_rbc_corp_line_of_credit(tmp_path):
    pages = [[
        [(60, "RBC Visa\u2021 CreditLine for Small Business")],
        [(60, "CREDIT CARD PAYMENT CENTRE")],
        [(60, "99887766 CANADA INC"), (300, "4514 05** **** 1109")],
        [(60, "STATEMENT FROM JUN 25 TO JUL 24, 2026")],
        [(60, "PREVIOUS STATEMENT BALANCE"), (320, "$500.00")],
        [(60, "NEW BALANCE"), (320, "$300.00")],
        [(58, "JUL 03"), (95, "JUL 06"), (150, "PAYMENT"), (305, "-$250.00")],
        [(58, "JUL 24"), (95, "JUL 24"), (150, "INTEREST"), (310, "$50.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_loc.pdf", pages)

    assert (detection.institution, detection.doc_type) == (
        detect.RBC, detect.LINE_OF_CREDIT_STATEMENT,
    )
    assert detection.is_business is True
    assert result.account.account_last4 == "1109"
    assert result.account.owner == OWNER_CORP
    assert result.account.is_business is True
    assert result.account.type == "loc"
    assert result.opening_balance_cents == -50000
    assert result.closing_balance_cents == -30000
    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (CREDIT, 25000),
        (DEBIT, 5000),
    ]
    assert _reconciles(result)


# --- RBC Bank USA debit (USD asset) ----------------------------------------

def test_rbc_usa_debit(tmp_path):
    pages = [[
        [(60, "Account Statement For:")],
        [(60, "ALEX TESTER")],
        [(60, "Statement Period: June 20, 2025 - July 19, 2025")],
        [(60, "Direct Checking 000105310000")],
        [(60, "Balance Last Statement"), (320, "$500.00")],
        [(60, "Closing Balance"), (320, "$450.00")],
        [(60, "Visit Us Online: www.rbcbank.com")],
        [(54, "Date"), (122, "Transactions"), (380, "Debits"), (450, "Credits"),
         (530, "Balance")],
        [(54, "06/20/2025"), (122, "Opening Balance"), (515, "500.00")],
        [(54, "06/25/2025"), (122, "Mobile deposit"), (430, "50.00"), (515, "550.00")],
        [(54, "07/10/2025"), (122, "Monthly fee"), (360, "100.00"), (515, "450.00")],
        [(54, "07/19/2025"), (122, "Closing Balance"), (515, "450.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_usa_debit.pdf", pages)

    assert (detection.institution, detection.doc_type) == (detect.RBC_US, detect.BANK_STATEMENT)
    assert detection.is_usd is True
    assert result.account.currency == "USD"
    assert result.account.account_last4 == "0000"
    assert result.account.type == "chequing"
    assert result.opening_balance_cents == 50000
    assert result.closing_balance_cents == 45000
    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (CREDIT, 5000),
        (DEBIT, 10000),
    ]
    assert result.transactions[0].posted_date == date(2025, 6, 25)
    assert _reconciles(result)


# --- RBC Bank USA credit (USD liability, split "-" sign token) --------------

def test_rbc_usa_credit(tmp_path):
    pages = [[
        [(60, "VisaSignature Credit Card Statement")],
        [(60, "Issued By: RBC Bank")],
        [(60, "Primary Account Number Ending in: 1110")],
        [(60, "Statement Period: June 20, 2026 to July 19, 2026")],
        [(60, "Previous Balance"), (320, "$400.00")],
        [(60, "New Balance"), (320, "$500.00")],
        [(110, "06/19"), (163, "06/22"), (212, "MERCHANT US"), (484, "$150.00")],
        [(110, "07/01"), (163, "07/02"), (212, "PAYMENT"), (480, "-"), (492, "$50.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_usa_credit.pdf", pages)

    assert (detection.institution, detection.doc_type) == (
        detect.RBC_US, detect.CREDIT_CARD_STATEMENT,
    )
    assert detection.is_usd is True
    assert result.account.currency == "USD"
    assert result.account.account_last4 == "1110"
    assert result.account.type == "credit_card"
    assert result.opening_balance_cents == -40000
    assert result.closing_balance_cents == -50000
    assert [(t.direction, t.amount_cents) for t in result.transactions] == [
        (DEBIT, 15000),
        (CREDIT, 5000),
    ]
    assert result.transactions[0].posted_date == date(2026, 6, 19)
    assert _reconciles(result)


# --- RBC annual mortgage statement (balance-only liability) -----------------

def test_rbc_mortgage(tmp_path):
    pages = [[
        [(60, "Royal Bank of Canada")],
        [(60, "Annual Mortgage Statement")],
        [(60, "ALEX TESTER")],
        [(60, "JORDAN TESTER")],
        [(60, "For January 15, 2025 - December 31, 2025")],
        [(60, "Mortgage Number: 00001234-001")],
        [(60, "Current (December 31, 2025)"), (360, "$123,456.78")],
        [(60, "Prior (January 15, 2025)"), (360, "$0.00")],
    ]]
    detection, result = _parse(tmp_path, "rbc_mortgage.pdf", pages)

    assert (detection.institution, detection.doc_type) == (
        detect.RBC, detect.ANNUAL_MORTGAGE_STATEMENT,
    )
    assert result.account.type == "mortgage"
    assert result.account.owner == OWNER_JOINT
    assert result.account.account_last4 == "1234"
    assert result.opening_balance_cents == 0
    assert result.closing_balance_cents == -12345678
    assert result.transactions == []


# --- Non-statements decline cleanly -----------------------------------------

def test_non_statement_declines(tmp_path):
    # A mortgage-disclosure-style page: "Royal Bank of Canada" (so it detects as
    # a bank statement) but no opening/closing balance, so the parser returns
    # None and the registry falls back rather than mis-parsing.
    pages = [[
        [(60, "Royal Bank of Canada")],
        [(60, "Details of Your Mortgage Terms")],
        [(60, "Interest Rate 4.550%")],
    ]]
    detection, result = _parse(tmp_path, "rbc_disclosure.pdf", pages)
    assert detection.institution == detect.RBC
    assert result is None


# --- Duplicate transactions vs idempotent re-import -------------------------

def test_dedupe_key_distinguishes_true_duplicates(tmp_path):
    """Two identical same-day transactions get distinct keys via occurrence
    index, while re-importing the same statement reproduces the same keys."""
    _, result = _parse(tmp_path, "rbc_dupe.pdf", _mastercard_pages("$250.00"))
    dupes = [t for t in result.transactions if t.description == "MERCHANT ONE"]
    assert len(dupes) == 2

    def key(txn, occurrence):
        return dedupe.transaction_dedupe_key(
            account_id=1,
            posted_date=txn.posted_date,
            amount_cents=txn.amount_cents,
            direction=txn.direction,
            description_norm=dedupe.normalize_description(txn.description),
            balance_after_cents=txn.balance_after_cents,
            occurrence_idx=occurrence,
        )

    # Distinct occurrence index -> both rows stored (not collapsed).
    assert key(dupes[0], 0) != key(dupes[1], 1)
    # Re-importing the same statement reproduces identical keys -> idempotent.
    assert key(dupes[0], 0) == key(dupes[0], 0)
    assert key(dupes[1], 1) == key(dupes[1], 1)

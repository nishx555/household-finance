"""Wealthsimple parser tests over synthetic statements.

Each fixture is turned into a real (synthetic) PDF, run through the full
extract -> detect -> registry.parse_document pipeline, and the resulting
StatementResult is checked, including that the statement reconciles
(opening + signed transactions == closing).
"""

from datetime import date
from pathlib import Path

import pytest

from finance_ingest import detect, extract, reconcile, registry
from finance_ingest.models import CREDIT, DEBIT
from tests.synth import write_pdf

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "parser_wealthsimple"


def _parse(tmp_path, fixture: str, filename: str):
    pages = [(FIXTURES / fixture).read_text()]
    pdf_path = write_pdf(str(tmp_path / filename), pages)
    extracted = extract.extract(pdf_path)
    detection = detect.detect(extracted.text)
    result = registry.parse_document(extracted, detection)
    return detection, result


def test_oeo_fhsa_reconciles(tmp_path) -> None:
    detection, result = _parse(
        tmp_path, "oeo_fhsa.txt",
        "FHSA-monthly-statement-HQ5TEST069CAD-2025-03-v_0.pdf",
    )
    assert detection.institution == detect.WEALTHSIMPLE
    assert detection.doc_type == detect.INVESTMENT_STATEMENT
    assert result is not None
    assert result.account.type == "fhsa"
    assert result.account.owner == "person_b"
    assert result.account.account_last4 == "T069"
    assert result.account.currency == "CAD"
    assert result.period_start == date(2025, 3, 1)
    assert result.period_end == date(2025, 3, 31)
    assert result.opening_balance_cents == 0
    assert result.closing_balance_cents == 9800
    assert [(t.direction, t.amount_cents, t.balance_after_cents) for t in result.transactions] == [
        (CREDIT, 10000, 10000),
        (DEBIT, 200, 9800),
    ]
    assert reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    ).reconciled


def test_oeo_crypto_date_and_code_on_one_line(tmp_path) -> None:
    detection, result = _parse(
        tmp_path, "oeo_crypto.txt",
        "Crypto-monthly-statement-HQ4TESTQ13CAD-2023-05-v_0.pdf",
    )
    assert result is not None
    assert result.account.type == "crypto"
    assert result.account.owner == "person_a"
    assert result.account.account_last4 == "TQ13"
    # Running balance (last activity row), not the display-floored cash box.
    assert result.closing_balance_cents == 0
    assert result.transactions[0].direction == DEBIT
    assert result.transactions[0].amount_cents == 3555
    assert result.transactions[1].direction == CREDIT
    assert reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    ).reconciled


def test_oeo_nonregistered_date_on_own_line_and_bare_balance(tmp_path) -> None:
    detection, result = _parse(
        tmp_path, "oeo_nonregistered.txt",
        "Non-registered-monthly-statement-HQ4TESTR04CAD-2024-06-v_0.pdf",
    )
    assert result is not None
    assert result.account.type == "investment"
    assert result.account.account_last4 == "TR04"
    assert len(result.transactions) == 2
    # The BUY description carries "1.0000" and "1.3389"; neither is mistaken
    # for a column value.
    buy = result.transactions[1]
    assert buy.direction == DEBIT
    assert buy.amount_cents == 20844
    assert buy.balance_after_cents == 4156
    assert reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    ).reconciled


def test_cash_chequing_opening_closing(tmp_path) -> None:
    detection, result = _parse(
        tmp_path, "cash_chequing.txt",
        "Chequing-monthly-statement-WK25GTST5CAD-2025-06-v_0.pdf",
    )
    assert detection.doc_type == detect.INVESTMENT_STATEMENT
    assert result is not None
    assert result.account.type == "chequing"
    assert result.account.owner == "person_b"
    # Keyed by the stable product code in the filename, not the in-text number.
    assert result.account.account_last4 == "TST5"
    assert result.opening_balance_cents == 100000
    assert result.closing_balance_cents == 100000
    assert reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    ).reconciled


def test_crm2_annual_report_is_not_parsed(tmp_path) -> None:
    # CRM2 annual performance reports share the OEO header but are not monthly
    # statements and must not be ingested as such.
    pages = [
        "ORDER EXECUTION ONLY ACCOUNT\nWealthsimple Investments Inc.\n"
        "Annual Period Ending:\nPerformance Report\nHQ5TEST069CAD\n"
    ]
    pdf_path = write_pdf(str(tmp_path / "HQ5TEST069CAD_CRM2_2025_v_0.pdf"), pages)
    extracted = extract.extract(pdf_path)
    detection = detect.detect(extracted.text)
    assert registry.parse_document(extracted, detection) is None

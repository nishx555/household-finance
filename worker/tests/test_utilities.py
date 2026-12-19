"""Utility-bill parser tests (Enbridge, Milton Hydro, TELUS).

Utility bills carry an amount due, not a transaction ledger, so the parsers
produce a StatementResult with ``amount_due_cents`` and no transactions.
"""

from datetime import date
from pathlib import Path

from finance_ingest import detect, extract, registry
from tests.synth import write_pdf

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "parser_utilities"


def _parse(tmp_path, fixture: str):
    pages = [(FIXTURES / fixture).read_text()]
    pdf_path = write_pdf(str(tmp_path / (fixture.replace(".txt", ".pdf"))), pages)
    extracted = extract.extract(pdf_path)
    detection = detect.detect(extracted.text)
    return detection, registry.parse_document(extracted, detection)


def test_enbridge_amount_due_and_period(tmp_path) -> None:
    detection, result = _parse(tmp_path, "enbridge.txt")
    assert detection.institution == detect.ENBRIDGE
    assert detection.doc_type == detect.UTILITY_BILL
    assert result is not None
    assert result.account.type == "utility"
    assert result.account.owner == "person_a"
    assert result.account.account_last4 == "0012"
    assert result.amount_due_cents == 13619
    assert result.period_start == date(2025, 2, 20)
    assert result.period_end == date(2025, 3, 17)
    assert result.transactions == []


def test_milton_hydro_mailed_slip(tmp_path) -> None:
    detection, result = _parse(tmp_path, "milton_hydro_slip.txt")
    assert detection.institution == detect.MILTON_HYDRO
    assert result is not None
    assert result.account.account_last4 == "0011"
    assert result.account.owner == "person_a"
    assert result.amount_due_cents == 21978
    assert result.period_start == date(2025, 1, 30)
    assert result.period_end == date(2025, 3, 3)


def test_milton_hydro_online_layout_without_slip(tmp_path) -> None:
    _, result = _parse(tmp_path, "milton_hydro_online.txt")
    assert result is not None
    # Total printed just before the "Payment Due on" date.
    assert result.amount_due_cents == 25001
    assert result.account.account_last4 == "0011"


def test_telus_total_new_charges(tmp_path) -> None:
    detection, result = _parse(tmp_path, "telus.txt")
    assert detection.institution == detect.TELUS
    assert result is not None
    assert result.account.account_last4 == "0034"
    assert result.account.owner == "person_b"
    assert result.amount_due_cents == 8390
    assert result.period_end == date(2026, 5, 11)

"""Institution/doc_type detection from synthetic first-page text fixtures.

Each fixture file is named ``<institution_slug>__<doc_type_slug>.txt``; the test
asserts detect() returns that institution and doc_type. ``other__*`` fixtures
carry no known marker and must come back as an unknown institution / 'other'.
"""

from pathlib import Path

import pytest

from finance_ingest import detect

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "detect"

_CASES = sorted(FIXTURES.glob("*.txt"))


@pytest.mark.parametrize("fixture", _CASES, ids=[p.stem for p in _CASES])
def test_detect_classifies_fixture(fixture: Path) -> None:
    institution_slug, doc_type_slug = fixture.stem.split("__", 1)
    result = detect.detect(fixture.read_text())

    if institution_slug == "other":
        assert result.institution is None
        assert result.doc_type == detect.OTHER
    else:
        assert result.institution == institution_slug
        assert result.doc_type == doc_type_slug


def test_rbc_us_flagged_usd_and_beats_generic_rbc() -> None:
    result = detect.detect("RBC Bank\nU.S. Personal Checking\nAmounts in USD")
    assert result.institution == detect.RBC_US
    assert result.is_usd is True


def test_small_business_line_of_credit_flagged_business() -> None:
    result = detect.detect("Royal Bank of Canada\nRBC Visa CreditLine for Small Business")
    assert result.institution == detect.RBC
    assert result.doc_type == detect.LINE_OF_CREDIT_STATEMENT
    assert result.is_business is True


def test_unknown_text_is_other() -> None:
    result = detect.detect("Some unrelated receipt with no bank markers")
    assert result.institution is None
    assert result.doc_type == detect.OTHER

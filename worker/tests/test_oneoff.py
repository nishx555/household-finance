"""One-off non-statement documents must be classified as skippable.

Flight itineraries, the AHPRA registration letter, a clinic invoice, an
employment offer, the municipal property-tax statement and utility payment
receipts are not account statements. The plan routes them to ``doc_type=other``
with no institution, so the registry has no parser for them and the import
pipeline skips them (recorded, never parsed as a statement). These tests lock in
that classification so a future detection change cannot silently start parsing
them.
"""

from pathlib import Path

import pytest

from finance_ingest import detect, extract, registry
from tests.synth import write_pdf

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "parser_oneoff"

_CASES = sorted(FIXTURES.glob("*.txt"))


@pytest.mark.parametrize("fixture", _CASES, ids=[p.stem for p in _CASES])
def test_oneoff_detects_as_other_and_has_no_parser(tmp_path, fixture: Path) -> None:
    pdf_path = write_pdf(str(tmp_path / (fixture.stem + ".pdf")), [fixture.read_text()])
    extracted = extract.extract(pdf_path)
    detection = detect.detect(extracted.text)

    assert detection.institution is None
    assert detection.doc_type == detect.OTHER
    # No institution means the registry cannot route it to any parser, and the
    # no-op fallback returns None, so the document is skipped, not parsed.
    assert registry.get_parser(detection.institution, detection.doc_type) is None
    assert registry.parse_document(extracted, detection) is None

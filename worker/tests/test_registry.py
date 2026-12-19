"""Parser registry dispatch and the no-op fallback seam.

The fallback (future LLM extractor) must stay un-invoked when a deterministic
parser returns a result, and must be consulted when no parser matches or the
parser returns None.
"""

from datetime import date

import pytest

from finance_ingest import registry
from finance_ingest.models import Detection, ExtractedDocument, ParsedAccount, StatementResult
from finance_ingest.parsers.base import NoOpExtractorFallback


@pytest.fixture
def clean_registry(monkeypatch):
    monkeypatch.setattr(registry, "_REGISTRY", [])
    monkeypatch.setattr(registry, "_loaded", True)  # skip filesystem discovery
    return registry


def _doc() -> ExtractedDocument:
    return ExtractedDocument(path="x.pdf", name="x.pdf", file_hash="h", parse_status="pending")


def _result() -> StatementResult:
    return StatementResult(
        institution="cibc", doc_type="bank_statement", account=ParsedAccount()
    )


class _SpyFallback:
    def __init__(self):
        self.called = False

    def extract(self, extracted, detection):
        self.called = True
        return None


def test_noop_fallback_returns_none() -> None:
    assert NoOpExtractorFallback().extract(_doc(), Detection("cibc", "bank_statement")) is None


def test_fallback_not_invoked_when_parser_succeeds(clean_registry) -> None:
    result = _result()

    @clean_registry.register("cibc", doc_types=["bank_statement"])
    class _P:
        def parse(self, extracted, detection):
            return result

    spy = _SpyFallback()
    detection = Detection("cibc", "bank_statement")
    out = clean_registry.parse_document(_doc(), detection, fallback=spy)
    assert out is result
    assert spy.called is False


def test_fallback_invoked_when_no_parser_matches(clean_registry) -> None:
    spy = _SpyFallback()
    out = clean_registry.parse_document(_doc(), Detection("cibc", "bank_statement"), fallback=spy)
    assert out is None
    assert spy.called is True


def test_fallback_invoked_when_parser_returns_none(clean_registry) -> None:
    @clean_registry.register("cibc", doc_types=["bank_statement"])
    class _P:
        def parse(self, extracted, detection):
            return None

    spy = _SpyFallback()
    clean_registry.parse_document(_doc(), Detection("cibc", "bank_statement"), fallback=spy)
    assert spy.called is True


def test_exact_doc_type_match_beats_institution_wide(clean_registry) -> None:
    wide = _result()
    exact = _result()

    @clean_registry.register("cibc")
    class _Wide:
        def parse(self, extracted, detection):
            return wide

    @clean_registry.register("cibc", doc_types=["bank_statement"])
    class _Exact:
        def parse(self, extracted, detection):
            return exact

    out = clean_registry.parse_document(_doc(), Detection("cibc", "bank_statement"))
    assert out is exact

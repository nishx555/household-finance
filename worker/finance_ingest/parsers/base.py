"""Parser interface and the LLM-extractor fallback seam.

A ``Parser`` turns an ``ExtractedDocument`` plus its ``Detection`` into a
``StatementResult``, or returns ``None`` when it cannot handle the document. The
``ExtractorFallback`` is the seam for a future LLM-based extractor; in M1 it is
``NoOpExtractorFallback``, which always returns ``None`` and is only consulted
when the deterministic parser declines (see registry.parse_document).
"""

from __future__ import annotations

from typing import Optional, Protocol, runtime_checkable

from ..models import Detection, ExtractedDocument, StatementResult


@runtime_checkable
class Parser(Protocol):
    def parse(
        self, extracted: ExtractedDocument, detection: Detection
    ) -> Optional[StatementResult]:
        """Return a StatementResult, or None to defer to the fallback."""
        ...


@runtime_checkable
class ExtractorFallback(Protocol):
    def extract(
        self, extracted: ExtractedDocument, detection: Detection
    ) -> Optional[StatementResult]:
        """Best-effort extraction when no deterministic parser succeeds."""
        ...


class NoOpExtractorFallback:
    """M1 placeholder for a future LLM extractor. Always returns None."""

    def extract(
        self, extracted: ExtractedDocument, detection: Detection
    ) -> Optional[StatementResult]:
        return None

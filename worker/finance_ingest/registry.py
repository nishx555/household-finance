"""Parser registry and dispatch.

Parser modules call ``register(institution, doc_types=...)`` at import time. The
registry resolves a parser for a ``Detection`` (an exact institution+doc_type
match wins over an institution-wide parser) and ``parse_document`` runs it,
falling back to the no-op ``ExtractorFallback`` only when the deterministic
parser is absent or returns ``None``.

To add a parser, drop a module in ``finance_ingest/parsers/`` that registers a
class or instance implementing the ``Parser`` protocol::

    from finance_ingest import detect
    from finance_ingest.registry import register

    @register(detect.CIBC, doc_types=[detect.BANK_STATEMENT])
    class CibcStatementParser:
        def parse(self, extracted, detection):
            ...  # return a StatementResult or None
"""

from __future__ import annotations

import importlib
import pkgutil
from dataclasses import dataclass
from typing import Optional

from .models import Detection, ExtractedDocument, StatementResult
from .parsers.base import ExtractorFallback, NoOpExtractorFallback, Parser


@dataclass
class _Entry:
    institution: str
    doc_types: Optional[frozenset[str]]
    parser: Parser


_REGISTRY: list[_Entry] = []
_loaded = False


def register(institution: str, doc_types: Optional[list[str]] = None):
    """Decorator registering a parser class or instance for an institution.

    When ``doc_types`` is given the parser only handles those document types;
    when omitted it handles every document for the institution.
    """

    def decorator(target):
        parser = target() if isinstance(target, type) else target
        types = frozenset(doc_types) if doc_types else None
        _REGISTRY.append(_Entry(institution=institution, doc_types=types, parser=parser))
        return target

    return decorator


def load_parsers() -> None:
    """Import every module in the parsers package so parsers self-register."""
    global _loaded
    if _loaded:
        return
    from . import parsers as package

    for module in pkgutil.iter_modules(package.__path__):
        if module.name == "base":
            continue
        importlib.import_module(f"{package.__name__}.{module.name}")
    _loaded = True


def get_parser(institution: Optional[str], doc_type: str) -> Optional[Parser]:
    """Resolve a parser: exact institution+doc_type first, then institution-wide."""
    if institution is None:
        return None
    for entry in _REGISTRY:
        if entry.institution == institution and entry.doc_types and doc_type in entry.doc_types:
            return entry.parser
    for entry in _REGISTRY:
        if entry.institution == institution and entry.doc_types is None:
            return entry.parser
    return None


def parse_document(
    extracted: ExtractedDocument,
    detection: Detection,
    fallback: Optional[ExtractorFallback] = None,
) -> Optional[StatementResult]:
    """Run the deterministic parser, then the fallback only if needed.

    The fallback is never invoked when a registered parser returns a result.
    """
    load_parsers()
    fallback = fallback if fallback is not None else NoOpExtractorFallback()
    parser = get_parser(detection.institution, detection.doc_type)
    if parser is not None:
        result = parser.parse(extracted, detection)
        if result is not None:
            return result
    return fallback.extract(extracted, detection)

"""PDF text/coordinate extraction with empty-password decrypt.

All RBC statements are AES-encrypted with an empty user password, which PyMuPDF
opens transparently (and which we also handle explicitly via ``authenticate("")``).
A file that needs a genuine, non-empty password is marked ``needs_password`` and
surfaced to the UI; the worker never guesses a password. Any other failure is
marked ``failed`` with the reason, so the per-file report can explain it.
"""

from __future__ import annotations

import os

import fitz  # PyMuPDF

from .dedupe import file_hash
from .models import FAILED, NEEDS_PASSWORD, PENDING, ExtractedDocument


def extract(path: str) -> ExtractedDocument:
    """Open a PDF and return its text, per-page text and word coordinates.

    ``parse_status`` is ``pending`` on success (the parser sets ``parsed`` later),
    ``needs_password`` when a non-empty password is required, and ``failed`` on
    any read/open/extraction error. Never raises.
    """
    name = os.path.basename(path)
    try:
        with open(path, "rb") as fh:
            data = fh.read()
    except OSError as exc:
        return ExtractedDocument(
            path=path, name=name, file_hash="", parse_status=FAILED,
            error_reason=f"read error: {exc}",
        )

    digest = file_hash(data)

    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:  # noqa: BLE001 - report any open failure, never crash
        return ExtractedDocument(
            path=path, name=name, file_hash=digest, parse_status=FAILED,
            error_reason=f"open error: {exc}",
        )

    try:
        if doc.needs_pass:
            # Try only the empty user password; never guess a real one.
            if doc.authenticate("") == 0:
                doc.close()
                return ExtractedDocument(
                    path=path, name=name, file_hash=digest,
                    parse_status=NEEDS_PASSWORD,
                    error_reason="requires a non-empty password",
                )

        pages: list[str] = []
        words: list[list[tuple]] = []
        for page in doc:
            pages.append(page.get_text())
            words.append(page.get_text("words"))
        page_count = doc.page_count
        doc.close()
        return ExtractedDocument(
            path=path, name=name, file_hash=digest, parse_status=PENDING,
            text="\n".join(pages), pages=pages, words=words, page_count=page_count,
        )
    except Exception as exc:  # noqa: BLE001 - report extraction failure, never crash
        try:
            doc.close()
        except Exception:  # noqa: BLE001
            pass
        return ExtractedDocument(
            path=path, name=name, file_hash=digest, parse_status=FAILED,
            error_reason=f"extraction error: {exc}",
        )

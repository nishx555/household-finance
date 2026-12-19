"""Synthetic PDF builder for the test harness.

Turns plain text into an in-memory PDF so tests (and parser tests) never touch
real statements. Supports the two encryption shapes seen in the corpus: an
empty user password (opens transparently, like every RBC statement) and a
genuine non-empty user password (must be marked needs_password, never guessed).

Fixtures are synthetic text under ``tests/fixtures/`` (see fixtures/README.md).
Keep every value fake: no real account numbers (mask to last 4) or balances.
"""

from __future__ import annotations

from typing import Optional, Sequence

import fitz  # PyMuPDF

_OWNER_PW = "synthetic-owner"


def text_to_pdf(
    pages: Sequence[str],
    *,
    user_password: Optional[str] = None,
    owner_password: Optional[str] = None,
) -> bytes:
    """Render each string in ``pages`` as one page and return the PDF bytes.

    Passing ``user_password`` or ``owner_password`` produces an AES-256 encrypted
    PDF. An empty-string user password encrypts the file yet still opens without a
    password (the RBC case); a non-empty user password requires it.
    """
    doc = fitz.open()
    for page_text in pages:
        page = doc.new_page()
        y = 72.0
        for line in page_text.splitlines() or [""]:
            page.insert_text((72, y), line, fontsize=10)
            y += 14.0

    if user_password is not None or owner_password is not None:
        data = doc.tobytes(
            encryption=fitz.PDF_ENCRYPT_AES_256,
            user_pw=user_password or "",
            owner_pw=owner_password or _OWNER_PW,
        )
    else:
        data = doc.tobytes()
    doc.close()
    return bytes(data)


def write_pdf(path: str, pages: Sequence[str], **kwargs) -> str:
    """Write ``text_to_pdf`` output to ``path`` and return the path."""
    with open(path, "wb") as fh:
        fh.write(text_to_pdf(pages, **kwargs))
    return path

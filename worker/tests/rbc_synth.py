"""Positioned synthetic-PDF builder for the RBC parser tests.

The RBC parsers assign transaction columns from word x-coordinates, so these
tests need PDFs whose words land in specific columns -- unlike ``tests.synth``
which places every line at a single left margin. ``render`` lays out explicit
``(x, text)`` words per row and (by default) encrypts the file with an empty
user password, matching the AES empty-password shape of every real RBC file.

Everything built here is synthetic: fake names, account numbers masked to the
last four, and invented balances. No real statement data appears.
"""

from __future__ import annotations

from typing import Sequence

import fitz  # PyMuPDF

Row = Sequence[tuple[float, str]]
Page = Sequence[Row]


def render(pages: Sequence[Page], *, encrypt_empty: bool = True) -> bytes:
    """Render pages of positioned words to PDF bytes.

    Each page is a sequence of rows; each row is a sequence of ``(x, text)``
    words placed on one baseline. Rows are spaced far enough apart that the
    parsers group each into a distinct visual line.
    """
    doc = fitz.open()
    for page_rows in pages:
        page = doc.new_page(width=720, height=842)
        y = 60.0
        for row in page_rows:
            for x, text in row:
                page.insert_text((x, y), text, fontsize=9)
            y += 16.0
    if encrypt_empty:
        data = doc.tobytes(
            encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="", owner_pw="synthetic-owner"
        )
    else:
        data = doc.tobytes()
    doc.close()
    return bytes(data)


def write(path: str, pages: Sequence[Page], **kwargs) -> str:
    """Render ``pages`` to ``path`` and return the path."""
    with open(path, "wb") as fh:
        fh.write(render(pages, **kwargs))
    return path

"""Extraction over synthetic PDFs, including the encryption cases.

An empty-password-encrypted PDF (the RBC case) opens transparently and yields
text; a PDF with a genuine user password is marked needs_password and never
guessed.
"""

from finance_ingest import extract
from finance_ingest.models import FAILED, NEEDS_PASSWORD, PENDING

from .synth import text_to_pdf

_PAGE = "Royal Bank of Canada\nChequing Account Statement\nAccount ****1101"


def test_extracts_text_from_plain_pdf(tmp_path) -> None:
    path = tmp_path / "plain.pdf"
    path.write_bytes(text_to_pdf([_PAGE]))
    result = extract.extract(str(path))
    assert result.parse_status == PENDING
    assert "Royal Bank of Canada" in result.text
    assert result.file_hash
    assert result.page_count == 1
    assert result.words and result.words[0]  # word coordinates present


def test_empty_password_encrypted_pdf_opens_transparently(tmp_path) -> None:
    path = tmp_path / "encrypted_empty.pdf"
    path.write_bytes(text_to_pdf([_PAGE], user_password=""))
    result = extract.extract(str(path))
    assert result.parse_status == PENDING
    assert "Royal Bank of Canada" in result.text


def test_password_required_pdf_is_marked_needs_password(tmp_path) -> None:
    path = tmp_path / "locked.pdf"
    path.write_bytes(text_to_pdf([_PAGE], user_password="not-empty"))
    result = extract.extract(str(path))
    assert result.parse_status == NEEDS_PASSWORD
    assert result.text == ""  # never guessed, no content extracted
    assert result.file_hash  # hash is still computed for reporting


def test_unreadable_file_is_marked_failed(tmp_path) -> None:
    path = tmp_path / "broken.pdf"
    path.write_bytes(b"not a pdf at all")
    result = extract.extract(str(path))
    assert result.parse_status == FAILED
    assert result.error_reason

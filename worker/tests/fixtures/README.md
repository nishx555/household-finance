# Test fixtures

Everything here is **synthetic**. Never add a real statement, a real account
number (mask to the last 4 digits), or a real balance. Real PDFs are gitignored
(`*.pdf`) and real fixtures must live under `fixtures/real/` (also gitignored)
and never be committed.

## Layout

```
fixtures/
  detect/                     first-page text snippets, one file per
                              institution + doc_type, fed to test_detect.py
                              Naming: <institution_slug>__<doc_type_slug>.txt
  statements/<institution>/   (parser authors add these) synthetic full-statement
                              text a parser turns into a StatementResult
```

## Building synthetic PDFs

Detection works on plain text, so `detect/*.txt` is read directly. For tests
that need an actual PDF (extraction, end-to-end parser tests), build one from
text with the harness in `tests/synth.py`:

```python
from tests.synth import text_to_pdf

pdf_bytes = text_to_pdf(["<page 1 text>", "<page 2 text>"])
# empty user password (opens transparently, the RBC case):
enc = text_to_pdf(["..."], user_password="")
# genuine password (extract marks it needs_password):
locked = text_to_pdf(["..."], user_password="secret")
```

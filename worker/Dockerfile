# Multi-arch: python:3.12-slim ships linux/amd64 (NAS) and linux/arm64 (dev Mac).
# PyMuPDF, pdfplumber and psycopg[binary] all publish wheels for both.
FROM python:3.12-slim

WORKDIR /app

COPY pyproject.toml ./
COPY finance_ingest ./finance_ingest
RUN pip install --no-cache-dir .

ENV PDF_STORE_PATH=/data/statements \
    WATCH_DIR=/data/inbox

CMD ["python", "-m", "finance_ingest"]

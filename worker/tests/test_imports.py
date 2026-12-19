def test_core_dependencies_import() -> None:
    import fitz  # PyMuPDF
    import pdfplumber
    import psycopg

    assert fitz is not None
    assert pdfplumber is not None
    assert psycopg is not None


def test_package_imports() -> None:
    import finance_ingest

    assert finance_ingest.__version__

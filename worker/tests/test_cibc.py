"""CIBC parser tests (joint chequing, savings, Costco Mastercard credit).

Includes the CIBC-Joint-Cheq/onlineStatement_2024-03-31.pdf case: that real
file is not encrypted and PyMuPDF reads it like any other CIBC Account
Statement, so no special handling is needed -- the bank parser covers it. Here
we assert the generic bank parser reads a CIBC statement built as a normal PDF.
"""

from pathlib import Path

from finance_ingest import detect, dedupe, extract, reconcile, registry
from finance_ingest.models import CREDIT, DEBIT, OWNER_JOINT, OWNER_PERSON_A
from tests.synth import text_to_pdf

FIX = Path(__file__).resolve().parent / "fixtures" / "parser_cibc"


def _run(rel: str, tmp_path):
    pdf = text_to_pdf([(FIX / rel).read_text()])
    path = tmp_path / "statement.pdf"
    path.write_bytes(pdf)
    ex = extract.extract(str(path))
    det = detect.detect(ex.first_page_text)
    return ex, det, registry.parse_document(ex, det)


def test_cibc_chequing(tmp_path):
    ex, det, res = _run("cibc_cheque.txt", tmp_path)
    assert (det.institution, det.doc_type) == (detect.CIBC, detect.BANK_STATEMENT)
    assert res is not None
    assert res.account.owner == OWNER_JOINT
    assert res.account.type == "chequing"
    assert res.account.account_last4 == "0000"
    assert res.opening_balance_cents == 200000
    assert res.closing_balance_cents == 226000
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled

    etransfer = next(t for t in res.transactions if "E-TRANSFER" in t.description)
    assert etransfer.direction == CREDIT and etransfer.amount_cents == 90000
    # The date-less "Jordan Tester" line folds into the preceding transaction.
    assert "Jordan" in etransfer.description
    charge = next(t for t in res.transactions if "SERVICE CHARGE" in t.description)
    assert charge.direction == DEBIT and charge.amount_cents == 4000
    assert ex.parse_status == "pending"  # the onlineStatement_2024-03-31 case reads fine


def test_cibc_savings(tmp_path):
    _, det, res = _run("cibc_savings.txt", tmp_path)
    assert (det.institution, det.doc_type) == (detect.CIBC, detect.BANK_STATEMENT)
    assert res is not None
    assert res.account.type == "savings"
    assert res.account.account_last4 == "1111"
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled
    interest = next(t for t in res.transactions if "INTEREST" in t.description)
    assert interest.direction == CREDIT and interest.amount_cents == 1250


def test_cibc_credit(tmp_path):
    _, det, res = _run("cibc_credit.txt", tmp_path)
    assert (det.institution, det.doc_type) == (detect.CIBC, detect.CREDIT_CARD_STATEMENT)
    assert res is not None
    assert res.account.owner == OWNER_PERSON_A
    assert res.account.type == "credit_card"
    assert res.account.account_last4 == "0000"
    assert res.opening_balance_cents == -20000
    assert res.closing_balance_cents == -16000
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled

    payment = next(t for t in res.transactions if "PAYMENT" in t.description)
    assert payment.direction == CREDIT and payment.amount_cents == 10000
    uncle = next(t for t in res.transactions if "UNCLE TETSU" in t.description)
    assert uncle.direction == DEBIT and uncle.amount_cents == 5000
    # Interest sits under a "Your interest" section and must be a charge (debit).
    interest = next(t for t in res.transactions if "REGULAR PURCHASES" in t.description)
    assert interest.direction == DEBIT and interest.amount_cents == 200

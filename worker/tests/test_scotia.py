"""Scotiabank parser tests (chequing, Scotia Momentum credit, ScotiaLine LOC).

Synthetic statements are rendered to a PDF via tests.synth.text_to_pdf and run
through the real extract -> detect -> registry pipeline, then reconciled. No
real account numbers or balances appear here.
"""

from pathlib import Path

from finance_ingest import detect, dedupe, extract, reconcile, registry
from finance_ingest.models import CREDIT, DEBIT, OWNER_PERSON_A
from tests.synth import text_to_pdf

FIX = Path(__file__).resolve().parent / "fixtures" / "parser_scotia"


def _run(rel: str, tmp_path, user_password=None):
    pdf = text_to_pdf([(FIX / rel).read_text()], user_password=user_password)
    path = tmp_path / "statement.pdf"
    path.write_bytes(pdf)
    ex = extract.extract(str(path))
    det = detect.detect(ex.first_page_text)
    return ex, det, registry.parse_document(ex, det)


def _keys(res, account_id=1):
    return [
        dedupe.transaction_dedupe_key(
            account_id,
            t.posted_date,
            t.amount_cents,
            t.direction,
            dedupe.normalize_description(t.description),
            t.balance_after_cents,
            occurrence_idx=i,
        )
        for i, t in enumerate(res.transactions)
    ]


def test_scotia_cheque(tmp_path):
    ex, det, res = _run("scotia_cheque.txt", tmp_path)
    assert (det.institution, det.doc_type) == (detect.SCOTIABANK, detect.BANK_STATEMENT)
    assert res is not None
    assert res.account.owner == OWNER_PERSON_A
    assert res.account.type == "chequing"
    assert res.account.account_last4 == "9011"
    assert res.opening_balance_cents == 100000
    assert res.closing_balance_cents == 149000
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled

    deposit = next(t for t in res.transactions if "Payroll" in t.description)
    assert deposit.direction == CREDIT and deposit.amount_cents == 50000
    hydro = next(t for t in res.transactions if "Hydro" in t.description)
    assert hydro.direction == DEBIT
    # The date-less "Interac" line is folded into the preceding transaction.
    assert "Interac" in hydro.description


def test_scotia_cheque_keeps_identical_same_day_transactions(tmp_path):
    _, _, res = _run("scotia_cheque.txt", tmp_path)
    positions = [i for i, t in enumerate(res.transactions) if "Coffee" in t.description]
    assert len(positions) == 2
    # Both are stored: the per-line running balance disambiguates the keys.
    keys = _keys(res)
    assert keys[positions[0]] != keys[positions[1]]
    # Re-parsing the same document yields identical keys (idempotent re-import).
    _, _, res2 = _run("scotia_cheque.txt", tmp_path)
    assert _keys(res2) == keys


def test_scotia_credit(tmp_path):
    ex, det, res = _run("scotia_credit.txt", tmp_path)
    assert (det.institution, det.doc_type) == (
        detect.SCOTIABANK,
        detect.CREDIT_CARD_STATEMENT,
    )
    assert res is not None
    assert res.account.type == "credit_card"
    assert res.account.account_last4 == "9018"
    # Liability stored negative: previous $200 -> -20000, new $160 -> -16000.
    assert res.opening_balance_cents == -20000
    assert res.closing_balance_cents == -16000
    assert res.amount_due_cents == 16000
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled

    payment = next(t for t in res.transactions if "PAYMENT" in t.description)
    assert payment.direction == CREDIT and payment.amount_cents == 15000
    # A return printed with the minus attached to the amount ("20.00-") is a credit.
    ret = next(t for t in res.transactions if "RETURN" in t.description)
    assert ret.direction == CREDIT and ret.amount_cents == 2000
    purchase = next(t for t in res.transactions if "COFFEE" in t.description)
    assert purchase.direction == DEBIT


def test_scotia_credit_identical_same_day_need_occurrence_index(tmp_path):
    _, _, res = _run("scotia_credit.txt", tmp_path)
    positions = [i for i, t in enumerate(res.transactions) if "TAXI" in t.description]
    assert len(positions) == 2
    # No per-line balance on a credit card, so the dedupe key falls back to the
    # occurrence index to keep two genuinely identical same-day charges distinct.
    assert all(res.transactions[i].balance_after_cents is None for i in positions)
    keys = _keys(res)
    assert keys[positions[0]] != keys[positions[1]]
    assert _keys(res) == keys  # stable / idempotent


def test_scotia_loc(tmp_path):
    ex, det, res = _run("scotia_loc.txt", tmp_path)
    assert (det.institution, det.doc_type) == (
        detect.SCOTIABANK,
        detect.LINE_OF_CREDIT_STATEMENT,
    )
    assert res is not None
    assert res.account.type == "loc"
    assert res.account.account_last4 == "7777"
    assert res.opening_balance_cents == -210000
    assert res.closing_balance_cents == -204829
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled
    interest = next(t for t in res.transactions if "INTEREST" in t.description)
    assert interest.direction == DEBIT and interest.amount_cents == 4829
    payment = next(t for t in res.transactions if "PAYMENT" in t.description)
    assert payment.direction == CREDIT


def test_scotia_cheque_parses_when_empty_password_encrypted(tmp_path):
    # Scotia statements are not encrypted, but the pipeline must still read an
    # empty-password-encrypted PDF transparently (same path as RBC).
    ex, det, res = _run("scotia_cheque.txt", tmp_path, user_password="")
    assert ex.parse_status == "pending"
    assert res is not None and res.closing_balance_cents == 149000

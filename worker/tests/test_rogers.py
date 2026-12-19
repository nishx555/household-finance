"""Rogers Red Mastercard parser tests."""

from pathlib import Path

from finance_ingest import detect, dedupe, extract, reconcile, registry
from finance_ingest.models import CREDIT, DEBIT, OWNER_PERSON_A
from finance_ingest.parsers.base import NoOpExtractorFallback
from tests.synth import text_to_pdf

FIX = Path(__file__).resolve().parent / "fixtures" / "parser_rogers"


def _run(rel: str, tmp_path):
    pdf = text_to_pdf([(FIX / rel).read_text()])
    path = tmp_path / "statement.pdf"
    path.write_bytes(pdf)
    ex = extract.extract(str(path))
    det = detect.detect(ex.first_page_text)
    return ex, det, registry.parse_document(ex, det)


def test_rogers_red(tmp_path):
    ex, det, res = _run("rogers_red.txt", tmp_path)
    assert (det.institution, det.doc_type) == (
        detect.ROGERS_BANK,
        detect.CREDIT_CARD_STATEMENT,
    )
    assert res is not None
    assert res.account.owner == OWNER_PERSON_A
    assert res.account.type == "credit_card"
    assert res.account.account_last4 == "0000"
    # Liability stored negative: previous $100 -> -10000, new $45 -> -4500.
    assert res.opening_balance_cents == -10000
    assert res.closing_balance_cents == -4500
    assert res.amount_due_cents == 4500
    assert reconcile.reconcile(
        res.opening_balance_cents, res.transactions, res.closing_balance_cents
    ).reconciled

    # A leading-minus amount ("-5.00") is a credit (rebate); plain amounts debit.
    rebate = next(t for t in res.transactions if "Rebate" in t.description)
    assert rebate.direction == CREDIT and rebate.amount_cents == 500
    payment = next(t for t in res.transactions if "PAYMENT" in t.description)
    assert payment.direction == CREDIT and payment.amount_cents == 12500
    grocery = next(t for t in res.transactions if "GROCERY" in t.description)
    assert grocery.direction == DEBIT and grocery.amount_cents == 5500


def test_rogers_identical_same_day_need_occurrence_index(tmp_path):
    _, _, res = _run("rogers_red.txt", tmp_path)
    coffees = [t for t in res.transactions if "COFFEE" in t.description]
    assert len(coffees) == 2
    assert all(t.balance_after_cents is None for t in coffees)
    keys = [
        dedupe.transaction_dedupe_key(
            1, t.posted_date, t.amount_cents, t.direction,
            dedupe.normalize_description(t.description), t.balance_after_cents,
            occurrence_idx=i,
        )
        for i, t in enumerate(res.transactions)
    ]
    positions = [i for i, t in enumerate(res.transactions) if "COFFEE" in t.description]
    assert keys[positions[0]] != keys[positions[1]]


def test_rogers_deterministic_parser_wins_over_fallback(tmp_path):
    # The no-op LLM fallback must not be consulted when the parser succeeds.
    class _Spy(NoOpExtractorFallback):
        called = False

        def extract(self, extracted, detection):
            type(self).called = True
            return None

    pdf = text_to_pdf([(FIX / "rogers_red.txt").read_text()])
    path = tmp_path / "statement.pdf"
    path.write_bytes(pdf)
    ex = extract.extract(str(path))
    det = detect.detect(ex.first_page_text)
    spy = _Spy()
    res = registry.parse_document(ex, det, fallback=spy)
    assert res is not None
    assert spy.called is False

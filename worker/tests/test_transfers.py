"""Unit tests for the transfer matcher, on synthetic legs only (no DB)."""

from datetime import date

from finance_ingest import models, transfers
from finance_ingest.transfers import Leg, group_id_for, match_legs


def _leg(
    leg_id,
    account_id,
    direction,
    amount_cents,
    *,
    day=1,
    currency="CAD",
    cad_cents=None,
    account_type="chequing",
    transfer_source=None,
):
    return Leg(
        id=leg_id,
        account_id=account_id,
        account_type=account_type,
        posted_date=date(2026, 3, day),
        amount_cents=amount_cents,
        direction=direction,
        currency=currency,
        cad_cents=amount_cents if cad_cents is None else cad_cents,
        transfer_source=transfer_source,
    )


def test_same_amount_cad_pair_across_accounts_is_flagged():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=50000, day=2),
    ]
    result = match_legs(legs, day_window=4)
    assert len(result.pairs) == 1
    debit_id, credit_id, gid = result.pairs[0]
    assert {debit_id, credit_id} == {1, 2}
    assert gid.startswith("tg_")
    # both legs share the one group id
    assert result.assignments() == {1: gid, 2: gid}


def test_same_amount_in_same_account_does_not_pair():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1),
        _leg(2, account_id=10, direction=models.CREDIT, amount_cents=50000, day=1),
    ]
    assert match_legs(legs).pairs == []


def test_cross_currency_pair_within_fx_tolerance():
    # USD 1000.00 debit worth ~1357.00 CAD, matched to a CAD 1356.00 credit.
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=100000,
             currency="USD", cad_cents=135700, day=1),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=135600,
             currency="CAD", cad_cents=135600, day=2),
    ]
    result = match_legs(legs, day_window=4, fx_tolerance=0.03)
    assert len(result.pairs) == 1
    assert {result.pairs[0][0], result.pairs[0][1]} == {1, 2}


def test_cross_currency_outside_tolerance_does_not_pair():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=100000,
             currency="USD", cad_cents=135700, day=1),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=100000,
             currency="CAD", cad_cents=100000, day=2),
    ]
    assert match_legs(legs, fx_tolerance=0.03).pairs == []


def test_chequing_to_card_payment_pairs():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=120000,
             account_type="chequing", day=3),
        _leg(2, account_id=30, direction=models.CREDIT, amount_cents=120000,
             account_type="credit_card", day=4),
    ]
    result = match_legs(legs, day_window=4)
    assert len(result.pairs) == 1
    assert {result.pairs[0][0], result.pairs[0][1]} == {1, 2}


def test_outside_day_window_does_not_pair():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=50000, day=10),
    ]
    assert match_legs(legs, day_window=4).pairs == []


def test_manual_rows_are_left_untouched():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1,
             transfer_source="manual"),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=50000, day=2),
    ]
    result = match_legs(legs, day_window=4)
    assert result.pairs == []  # the manual debit is not eligible, so no pair
    assert result.skipped_manual == 1


def test_previous_match_rows_are_eligible_again():
    # A row a prior matcher run owns (transfer_source='match') stays eligible.
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1,
             transfer_source="match"),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=50000, day=2,
             transfer_source="match"),
    ]
    result = match_legs(legs, day_window=4)
    assert len(result.pairs) == 1


def test_running_twice_produces_identical_group_ids():
    legs = [
        _leg(1, account_id=10, direction=models.DEBIT, amount_cents=50000, day=1),
        _leg(2, account_id=20, direction=models.CREDIT, amount_cents=50000, day=2),
        _leg(3, account_id=10, direction=models.DEBIT, amount_cents=25000, day=5),
        _leg(4, account_id=30, direction=models.CREDIT, amount_cents=25000, day=6),
    ]
    first = match_legs(legs, day_window=4)
    second = match_legs(legs, day_window=4)
    assert first.pairs == second.pairs
    assert first.assignments() == second.assignments()


def test_group_id_is_order_independent_and_deterministic():
    assert group_id_for(2, 1) == group_id_for(1, 2)
    assert group_id_for(1, 2) == group_id_for(1, 2)


def test_compute_cad_cents_uses_latest_rate_on_or_before_date():
    fx = {"USD": [(date(2026, 1, 1), 1.30), (date(2026, 3, 1), 1.40)]}
    # posted after the 1.40 rate -> 1000.00 USD = 1400.00 CAD
    assert transfers.compute_cad_cents(100000, "USD", date(2026, 3, 15), fx) == 140000
    # posted between the two -> uses the 1.30 rate
    assert transfers.compute_cad_cents(100000, "USD", date(2026, 2, 1), fx) == 130000
    # posted before any rate -> falls back to the earliest known rate
    assert transfers.compute_cad_cents(100000, "USD", date(2025, 12, 1), fx) == 130000
    # CAD is always 1:1
    assert transfers.compute_cad_cents(100000, "CAD", date(2026, 2, 1), fx) == 100000

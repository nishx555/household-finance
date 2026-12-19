"""Pair own-account transfer legs so the reporting views stop counting money
moved between the household's own accounts as income or spending.

All accounts in the database are the household's own accounts (the two personal
owners, joint and corporate), so pairing needs no names: an outgoing (debit) leg in one
account is matched to an incoming (credit) leg in a *different* account when the
amounts agree (exactly for the same currency, within an FX tolerance for
CAD<->USD) and the posting dates are within a few days. Chequing/savings/LOC
debits that pay a credit-card/LOC balance match the credit posted on the card.

Both legs are flagged ``is_transfer`` and given one shared, deterministic
``transfer_group_id`` so a re-run reproduces the same groups. The matcher only
touches rows it owns: ``transfer_source`` NULL (ingest-derived) or ``'match'``
(a previous matcher run). A row a user set by hand (``transfer_source='manual'``)
is never changed. Re-runnable: each run first clears its own previous ``'match'``
rows, then re-matches, so running twice is a no-op on the result.

Rows are never deleted; only the transfer flag / group / source are updated.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from datetime import date
from typing import Optional

from . import models

# A card/LOC payment is an asset (chequing/savings) debit paired to a liability
# (credit_card/loc) credit; a plain transfer is asset<->asset. Both are handled
# by the one generic "different account, matching amount, close dates" rule, so
# no account-type table is needed here.

# transfer_source values a user did not set, so the matcher may overwrite them.
_ELIGIBLE_SOURCES = (None, "match")


@dataclass
class Leg:
    """One transaction considered for transfer pairing (money already in CAD
    cents via ``cad_cents`` so cross-currency legs compare directly)."""

    id: int
    account_id: int
    account_type: Optional[str]
    posted_date: date
    amount_cents: int
    direction: str
    currency: str
    cad_cents: int
    transfer_source: Optional[str] = None
    is_transfer: bool = False
    transfer_group_id: Optional[str] = None

    @property
    def eligible(self) -> bool:
        return self.transfer_source in _ELIGIBLE_SOURCES


@dataclass
class MatchResult:
    """Outcome of a matching pass (no DB writes)."""

    pairs: list[tuple[int, int, str]] = field(default_factory=list)  # (debit_id, credit_id, group_id)
    skipped_manual: int = 0

    @property
    def leg_count(self) -> int:
        return len(self.pairs) * 2

    def assignments(self) -> dict[int, str]:
        """Map every matched leg id to its shared transfer_group_id."""
        out: dict[int, str] = {}
        for debit_id, credit_id, group_id in self.pairs:
            out[debit_id] = group_id
            out[credit_id] = group_id
        return out


def group_id_for(a: int, b: int) -> str:
    """Deterministic shared id for the two leg ids (order-independent)."""
    lo, hi = sorted((a, b))
    digest = hashlib.sha256(f"{lo}:{hi}".encode("utf-8")).hexdigest()
    return "tg_" + digest[:16]


def compute_cad_cents(
    amount_cents: int,
    currency: str,
    posted_date: date,
    fx_rates: dict[str, list[tuple[date, float]]],
) -> int:
    """CAD-cents value of a leg, mirroring ``v_txn_facts``: CAD is 1:1; otherwise
    use the latest ``fx_rates`` on/ before the posting date, else the earliest
    known rate, else 1.0."""
    if currency == "CAD":
        return amount_cents
    series = fx_rates.get(currency)
    if not series:
        return amount_cents
    rate = None
    for as_of, value in series:  # series sorted ascending by as_of
        if as_of <= posted_date:
            rate = value
        else:
            break
    if rate is None:
        rate = series[0][1]  # earliest known rate
    return int(round(amount_cents * rate))


def _amounts_match(debit: Leg, credit: Leg, fx_tolerance: float) -> bool:
    """Exact native-cents equality for same-currency legs; CAD value within
    ``fx_tolerance`` (a fraction, e.g. 0.03 = 3%) for cross-currency legs."""
    if debit.currency == credit.currency:
        return debit.amount_cents == credit.amount_cents
    scale = max(abs(debit.cad_cents), abs(credit.cad_cents), 1)
    return abs(debit.cad_cents - credit.cad_cents) <= fx_tolerance * scale


def match_legs(legs: list[Leg], *, day_window: int = 4, fx_tolerance: float = 0.03) -> MatchResult:
    """Pure matcher: pair eligible debit legs to eligible credit legs in a
    different account. Greedy by nearest posting date, each leg used once.
    Deterministic (sorted by posting date then id), so identical input yields
    identical pairs and group ids."""
    result = MatchResult()
    result.skipped_manual = sum(1 for leg in legs if leg.transfer_source == "manual")

    eligible = [leg for leg in legs if leg.eligible]
    debits = sorted(
        (leg for leg in eligible if leg.direction == models.DEBIT),
        key=lambda leg: (leg.posted_date, leg.id),
    )
    credits = sorted(
        (leg for leg in eligible if leg.direction == models.CREDIT),
        key=lambda leg: (leg.posted_date, leg.id),
    )
    used: set[int] = set()

    for debit in debits:
        best: Optional[Leg] = None
        best_key: Optional[tuple[int, int]] = None
        for credit in credits:
            if credit.id in used or credit.account_id == debit.account_id:
                continue
            day_diff = abs((credit.posted_date - debit.posted_date).days)
            if day_diff > day_window:
                continue
            if not _amounts_match(debit, credit, fx_tolerance):
                continue
            key = (day_diff, credit.id)
            if best_key is None or key < best_key:
                best, best_key = credit, key
        if best is not None:
            used.add(best.id)
            result.pairs.append((debit.id, best.id, group_id_for(debit.id, best.id)))

    result.pairs.sort(key=lambda p: (p[0], p[1]))
    return result


def _load_fx_rates(conn) -> dict[str, list[tuple[date, float]]]:
    rates: dict[str, list[tuple[date, float]]] = {}
    with conn.cursor() as cur:
        cur.execute(
            "SELECT currency, as_of, rate_to_cad FROM fx_rates ORDER BY currency, as_of ASC"
        )
        for currency, as_of, rate in cur.fetchall():
            rates.setdefault(currency.strip(), []).append((as_of, float(rate)))
    return rates


def _load_legs(conn, fx_rates: dict[str, list[tuple[date, float]]]) -> list[Leg]:
    legs: list[Leg] = []
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT t.id, t.account_id, a.type, t.posted_date, t.amount_cents,
                   t.direction, t.currency, t.is_transfer, t.transfer_group_id,
                   t.transfer_source
            FROM transactions t
            JOIN accounts a ON a.id = t.account_id
            ORDER BY t.id ASC
            """
        )
        for row in cur.fetchall():
            (tid, account_id, acc_type, posted_date, amount_cents, direction,
             currency, is_transfer, group_id, transfer_source) = row
            cur_code = (currency or "CAD").strip()
            legs.append(
                Leg(
                    id=tid,
                    account_id=account_id,
                    account_type=acc_type,
                    posted_date=posted_date,
                    amount_cents=amount_cents,
                    direction=direction,
                    currency=cur_code,
                    cad_cents=compute_cad_cents(amount_cents, cur_code, posted_date, fx_rates),
                    transfer_source=transfer_source,
                    is_transfer=is_transfer,
                    transfer_group_id=group_id,
                )
            )
    return legs


def _reset_match_rows(conn) -> int:
    """Clear rows a previous matcher run owns, so a re-run starts clean. Rows the
    user set (``manual``) or a rule set (``rule``) are left untouched."""
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE transactions
               SET is_transfer = false, transfer_group_id = NULL, transfer_source = NULL
             WHERE transfer_source = 'match'
            """
        )
        return cur.rowcount


def _write_pairs(conn, pairs: list[tuple[int, int, str]]) -> None:
    with conn.cursor() as cur:
        for debit_id, credit_id, gid in pairs:
            cur.execute(
                """
                UPDATE transactions
                   SET is_transfer = true, transfer_group_id = %s, transfer_source = 'match'
                 WHERE id = ANY(%s)
                """,
                (gid, [debit_id, credit_id]),
            )


def match_transfers(
    conn,
    *,
    day_window: int = 4,
    fx_tolerance: float = 0.03,
    dry_run: bool = False,
) -> dict:
    """Load every transaction, pair own-account transfer legs, and persist the
    flags. Re-runnable/idempotent: clears its own prior ``match`` rows first,
    then re-matches deterministically. Returns a summary dict."""
    fx_rates = _load_fx_rates(conn)
    legs = _load_legs(conn, fx_rates)
    result = match_legs(legs, day_window=day_window, fx_tolerance=fx_tolerance)

    reset = 0
    if not dry_run:
        reset = _reset_match_rows(conn)
        _write_pairs(conn, result.pairs)
        conn.commit()

    return {
        "pairs": len(result.pairs),
        "legs": result.leg_count,
        "skipped_manual": result.skipped_manual,
        "reset": reset,
        "dry_run": dry_run,
    }

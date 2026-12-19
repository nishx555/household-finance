"""Idempotency helpers: file-level and transaction-level dedupe keys.

Both keys are sha256 hex digests. ``documents.file_hash`` skips a re-imported
file; ``transactions.dedupe_key`` lets overlapping statements be imported with
``INSERT ... ON CONFLICT (dedupe_key) DO NOTHING`` (see db.py) without creating
duplicate rows.
"""

from __future__ import annotations

import hashlib
import re
from datetime import date
from typing import Optional

_WHITESPACE = re.compile(r"\s+")


def normalize_description(description: str) -> str:
    """Collapse whitespace and upper-case so cosmetic spacing never changes the key."""
    return _WHITESPACE.sub(" ", description.strip()).upper()


def _date_str(value) -> str:
    if isinstance(value, date):
        return value.isoformat()
    return str(value)


def transaction_dedupe_key(
    account_id: int,
    posted_date,
    amount_cents: int,
    direction: str,
    description_norm: str,
    balance_after_cents: Optional[int] = None,
    occurrence_idx: Optional[int] = None,
) -> str:
    """sha256 over account, date, amount, direction, normalized description and
    BOTH disambiguators: the running ``balance_after_cents`` (empty when the
    statement prints no running balance) and the ``occurrence_idx`` (the index of
    this transaction among otherwise-identical ones on the same statement).

    Including both means two genuinely identical same-day transactions always get
    distinct keys (via the occurrence index) so both persist, while re-importing
    the same statement reproduces identical keys (the occurrence index is
    assigned deterministically in document order), so ``INSERT ... ON CONFLICT
    (dedupe_key) DO NOTHING`` keeps re-import idempotent.
    """
    occ = 0 if occurrence_idx is None else occurrence_idx
    bal = "" if balance_after_cents is None else str(balance_after_cents)
    parts = [
        str(account_id),
        _date_str(posted_date),
        str(amount_cents),
        direction,
        description_norm,
        bal,
        str(occ),
    ]
    raw = "|".join(parts)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def assign_occurrence_indices(transactions) -> None:
    """Assign ``occurrence_idx`` to a statement's transactions in document order.

    Transactions that are identical on (date, amount, direction, normalized
    description, running balance) get 0, 1, 2, ... so two same-day identical
    purchases are disambiguated. Mutates each ``ParsedTransaction`` in place.
    Deterministic: the same statement always produces the same assignment, which
    is what keeps re-import idempotent.
    """
    seen: dict[tuple, int] = {}
    for txn in transactions:
        norm = txn.description_norm or normalize_description(txn.description)
        key = (
            _date_str(txn.posted_date),
            txn.amount_cents,
            txn.direction,
            norm,
            txn.balance_after_cents,
        )
        idx = seen.get(key, 0)
        txn.occurrence_idx = idx
        seen[key] = idx + 1


def file_hash(data: bytes) -> str:
    """sha256 of the raw PDF bytes, used for ``documents.file_hash``."""
    return hashlib.sha256(data).hexdigest()

"""Category-rule apply pass, a faithful Python mirror of ``applyRules`` in
``packages/api/src/rules.ts``.

The worker runs this automatically after every ingest (see ``run_post_ingest``)
so the user never has to click "Re-apply rules". Results must stay identical to
``POST /rules/apply``: this is a line-for-line port, NOT a reimplementation, and
``rules.ts`` is the source of truth. If you change one, change both.

Key behaviours copied from ``applyRules``:
  * Rules are sorted highest ``priority`` first, ties broken by ascending ``id``;
    the first matching rule wins per transaction.
  * ``category_source = 'manual'`` is never overwritten (a human decision wins).
  * ``sets_transfer`` only sets the transfer flag when ``transfer_source`` is not
    'manual'; a matcher-paired leg ('match') keeps that provenance so a later
    match-transfers run can still reset and re-pair it.
  * A second "household name" pass tags own-name e-transfers / funds transfers
    using the user-configured ``household.name_patterns`` substrings.

Correctness-critical detail mirrored from ``applyRules``: the transaction
snapshot is loaded ONCE and is never mutated between the two passes, so the
household pass reads each row's ORIGINAL ``category_source`` / ``transfer_source``
(the same as the TypeScript, which loads ``txns`` once and never writes back into
that array). Writes go to the database, not to the snapshot.
"""

from __future__ import annotations

import re
from typing import Any, Optional

from . import transfers

HOUSEHOLD_SETTING_KEY = "household.name_patterns"


def matches(
    match_type: str,
    field: str,
    pattern: str,
    description: str,
    description_norm: str,
) -> bool:
    """Port of the ``matches`` closure in ``rules.ts``: the ``merchant`` field
    reads ``description_norm``, otherwise ``description``. Regex is
    case-insensitive (``new RegExp(pattern, "i")`` -> ``re.IGNORECASE``) and a
    malformed stored pattern never matches; ``contains`` is a case-insensitive
    substring test."""
    value = description_norm if field == "merchant" else description
    if match_type == "regex":
        try:
            return re.search(pattern, value, re.IGNORECASE) is not None
        except re.error:
            return False  # a malformed stored pattern never matches
    return pattern.lower() in value.lower()


def _load_rules(conn) -> list[dict[str, Any]]:
    """All category rules, highest priority first then ascending id (so the
    first match wins), mirroring the sort in ``applyRules``."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, match_type, field, pattern, account_id, priority,
                   category_id, sets_transfer
            FROM category_rules
            ORDER BY priority DESC, id ASC
            """
        )
        cols = ["id", "match_type", "field", "pattern", "account_id", "priority",
                "category_id", "sets_transfer"]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def _load_transactions(conn) -> list[dict[str, Any]]:
    """The one-time transaction snapshot both passes read from (never mutated)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT id, account_id, description, description_norm, txn_type,
                   category_source, transfer_source
            FROM transactions
            """
        )
        cols = ["id", "account_id", "description", "description_norm", "txn_type",
                "category_source", "transfer_source"]
        return [dict(zip(cols, row)) for row in cur.fetchall()]


def _read_household_patterns(conn) -> list[str]:
    """Port of ``readHouseholdPatterns`` (settings.ts): the household's own-name
    substrings from ``app_settings`` under ``household.name_patterns``, defaulting
    to [] when unset or malformed."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT value FROM app_settings WHERE key = %s LIMIT 1",
            (HOUSEHOLD_SETTING_KEY,),
        )
        row = cur.fetchone()
    value = row[0] if row and row[0] else {}
    patterns = value.get("patterns") if isinstance(value, dict) else None
    if not isinstance(patterns, list):
        return []
    return [p for p in patterns if isinstance(p, str)]


def _transfer_category_id(conn) -> Optional[int]:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id FROM categories WHERE name = 'Transfer' AND kind = 'transfer' LIMIT 1"
        )
        row = cur.fetchone()
    return row[0] if row else None


def _first_matching_rule(rules: list[dict[str, Any]], txn: dict[str, Any]):
    for rule in rules:
        if rule["account_id"] is not None and rule["account_id"] != txn["account_id"]:
            continue
        if matches(rule["match_type"], rule["field"], rule["pattern"],
                   txn["description"], txn["description_norm"]):
            return rule
    return None


def _apply_update(cur, txn_id: int, set_cols: dict[str, Any]) -> None:
    assignments = ", ".join(f"{col} = %s" for col in set_cols)
    cur.execute(
        f"UPDATE transactions SET {assignments} WHERE id = %s",
        (*set_cols.values(), txn_id),
    )


def apply_category_rules(conn, *, dry_run: bool = False) -> dict[str, int]:
    """Re-apply every rule to every non-manual transaction, then run the
    household-name transfer pass. Returns how many transactions were
    (re)categorized and how many were marked transfer. A faithful port of
    ``applyRules``: one snapshot, two passes, same guards. Commits unless
    ``dry_run``."""
    rules = _load_rules(conn)
    txns = _load_transactions(conn)

    categorized = 0
    marked_transfer = 0

    with conn.cursor() as cur:
        # Category pass.
        for txn in txns:
            if txn["category_source"] == "manual":
                continue  # manual wins, never overwritten
            rule = _first_matching_rule(rules, txn)
            if rule is None:
                continue
            set_cols: dict[str, Any] = {
                "category_id": rule["category_id"],
                "category_source": "rule",
            }
            # Automation may set is_transfer only when nobody set it manually. A
            # leg the matcher paired ('match') keeps that provenance so a later
            # match-transfers run can still reset and re-pair it; downgrading it
            # to 'rule' would strand the leg and leak it back into spending.
            if rule["sets_transfer"] and txn["transfer_source"] != "manual":
                set_cols["is_transfer"] = True
                if txn["transfer_source"] != "match":
                    set_cols["transfer_source"] = "rule"
                marked_transfer += 1
            if not dry_run:
                _apply_update(cur, txn["id"], set_cols)
            categorized += 1

        # Household-name pass: own-name / household-member e-transfers and funds
        # transfers the generic rules cannot catch without a name. Reads the
        # ORIGINAL snapshot values, never touching manual or matcher-paired rows.
        patterns = [p.strip().lower() for p in _read_household_patterns(conn)]
        patterns = [p for p in patterns if p]
        transfer_rules = [r for r in rules if r["sets_transfer"]]
        transfer_cat_id = _transfer_category_id(conn)

        if patterns and transfer_cat_id is not None:
            for txn in txns:
                if txn["transfer_source"] in ("manual", "match"):
                    continue
                desc_lower = txn["description"].lower()
                if not any(p in desc_lower for p in patterns):
                    continue
                is_transfer_like = txn["txn_type"] == "e_transfer" or any(
                    matches(r["match_type"], r["field"], r["pattern"],
                            txn["description"], txn["description_norm"])
                    for r in transfer_rules
                )
                if not is_transfer_like:
                    continue
                set_cols = {"is_transfer": True, "transfer_source": "rule"}
                # Keep a manual category choice; otherwise label it Transfer.
                if txn["category_source"] != "manual":
                    set_cols["category_id"] = transfer_cat_id
                    set_cols["category_source"] = "rule"
                if not dry_run:
                    _apply_update(cur, txn["id"], set_cols)
                marked_transfer += 1

    if not dry_run:
        conn.commit()

    return {"categorized": categorized, "marked_transfer": marked_transfer}


def run_post_ingest(conn) -> dict[str, int]:
    """Automatic post-ingest processing run after every parsed document: first
    pair own-account transfer legs, then apply the category rules. Order matters
    (match_transfers first): the matcher only touches legs with transfer_source
    NULL or 'match', so running the rule pass first would mark setsTransfer legs
    'rule' and permanently block pairing. Returns the category-rule summary."""
    transfers.match_transfers(conn)
    return apply_category_rules(conn)

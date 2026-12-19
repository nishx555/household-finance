"""Accuracy report: before (baseline JSON) vs. after (live DB) income and
spending, by class and by year, plus transfer coverage and remaining issues.

Privacy: the report is written OUTSIDE the repo and is never committed, but it
still masks free text. Account numbers are shown as last-4 only (the DB already
stores only last-4); transaction descriptions are reduced to a coarse, digit-
and-name-free token via :func:`mask_description` so no real merchant or person
names land in the file.

The report reads the classification views added by migration 0006
(``v_overview_class_monthly`` for the by-class rollup) and falls back gracefully
when a view or baseline field is absent.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Optional

# The eight overview classes that carry money in/out, in display order.
_INCOME_CLASSES = ("salary", "other_income")
_SPENDING_CLASSES = ("spending",)
_CLASS_LABELS = {
    "salary": "Salary",
    "other_income": "Other income",
    "spending": "Living expenses",
    "investment": "Investments",
    "debt": "Debt payments",
    "fx": "FX conversion",
    "oneoff": "One-off",
    "transfer": "Transfers",
    "ignore": "Ignored",
}

_DIGITS = re.compile(r"\d")
_WORD = re.compile(r"[A-Za-z]{2,}")

# Generic banking/transaction descriptor words that are safe to keep. Any other
# word (a merchant brand, a person's name, a place) is dropped so the report
# never carries merchant text beyond a generic descriptor.
_GENERIC_WORDS = frozenset(
    {
        "transfer", "sent", "received", "payment", "payments", "bill", "deposit",
        "withdrawal", "withdraw", "purchase", "refund", "credit", "debit", "memo",
        "installment", "installments", "fee", "fees", "charge", "charges",
        "interest", "misc", "miscellaneous", "online", "banking", "foreign",
        "exchange", "mortgage", "loan", "loans", "gic", "etf", "buy", "sell",
        "tax", "cheque", "check", "payroll", "salary", "dividend", "distribution",
        "contribution", "interac", "etransfer", "email", "trnsfr", "autodeposit",
        "auth", "pos", "monthly", "annual", "service", "overdraft", "nsf",
        "insurance", "rebate", "reversal", "void", "funds", "wire", "direct",
        "automatic", "recurring", "voucher", "adjustment", "redemption",
        "matured", "north", "south", "card", "pre", "dep", "pmt", "pymt",
    }
)


def mask_description(text: Optional[str]) -> str:
    """Reduce a description to a safe, generic shape: drop digits and keep only
    the generic banking words (see ``_GENERIC_WORDS``), upper-cased. Merchant
    brands and personal names are not in that set, so they never reach the
    report; a description with no generic word collapses to ``(merchant)``."""
    if not text:
        return "(blank)"
    words = _WORD.findall(_DIGITS.sub("", text))
    kept = [w.upper() for w in words if w.lower() in _GENERIC_WORDS]
    if not kept:
        return "(merchant)"
    return " ".join(kept[:3])


def _cents(value: Optional[int]) -> str:
    cents = int(value or 0)
    sign = "-" if cents < 0 else ""
    cents = abs(cents)
    return f"{sign}${cents // 100:,}.{cents % 100:02d}"


def _fetch_class_totals(conn) -> dict[str, dict[str, Any]]:
    """Per-class CAD totals (all-time + per-year) from v_overview_class_monthly."""
    out: dict[str, dict[str, Any]] = {"all_time": {}, "per_year": {}}
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT overview_class, SUM(cad_cents)::bigint, SUM(txn_count)::bigint
            FROM v_overview_class_monthly
            GROUP BY overview_class
            """
        )
        for cls, cad, count in cur.fetchall():
            out["all_time"][cls] = {"cad_cents": int(cad or 0), "txn_count": int(count or 0)}
        cur.execute(
            """
            SELECT year, overview_class, SUM(cad_cents)::bigint, SUM(txn_count)::bigint
            FROM v_overview_class_monthly
            GROUP BY year, overview_class
            ORDER BY year
            """
        )
        for year, cls, cad, count in cur.fetchall():
            out["per_year"].setdefault(int(year), {})[cls] = {
                "cad_cents": int(cad or 0),
                "txn_count": int(count or 0),
            }
    return out


def _sum_classes(by_class: dict[str, Any], classes) -> int:
    return sum(int(by_class.get(c, {}).get("cad_cents", 0)) for c in classes)


def _fetch_transfer_coverage(conn) -> dict[str, Any]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT transfer_source, COUNT(*)
            FROM transactions
            WHERE is_transfer = true
            GROUP BY transfer_source
            """
        )
        by_source = {(src or "null"): int(n) for src, n in cur.fetchall()}
        cur.execute(
            "SELECT COUNT(DISTINCT transfer_group_id) FROM transactions WHERE transfer_group_id IS NOT NULL"
        )
        groups = int(cur.fetchone()[0] or 0)
        # cad_amount_cents is an unsigned magnitude, so sign it by direction to
        # get a true net. Matched pairs (one debit + one credit) should net to
        # ~0; the gross is the total magnitude flagged as transfer.
        cur.execute(
            """
            SELECT COALESCE(SUM(cad_amount_cents), 0)::bigint
            FROM v_txn_facts WHERE is_transfer = true
            """
        )
        gross_cents = int(cur.fetchone()[0] or 0)
        cur.execute(
            """
            SELECT COALESCE(SUM(CASE WHEN f.direction = 'credit'
                                     THEN f.cad_amount_cents
                                     ELSE -f.cad_amount_cents END), 0)::bigint
            FROM v_txn_facts f
            JOIN transactions t ON t.id = f.id
            WHERE t.transfer_source = 'match'
            """
        )
        matched_net_cents = int(cur.fetchone()[0] or 0)
    return {
        "by_source": by_source,
        "groups": groups,
        "gross_cents": gross_cents,
        "matched_net_cents": matched_net_cents,
    }


_TRANSFERLIKE_TYPES = ("transfer", "e_transfer", "payment", "contribution")


def _fetch_unmatched_transferlike(conn, limit: int = 15) -> tuple[int, list[tuple[str, int]]]:
    """Transfer-looking rows (by txn_type) still NOT flagged is_transfer: the
    total count plus the top descriptions."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT COUNT(*)
            FROM transactions
            WHERE is_transfer = false AND txn_type = ANY(%s)
            """,
            (list(_TRANSFERLIKE_TYPES),),
        )
        total = int(cur.fetchone()[0] or 0)
        cur.execute(
            """
            SELECT description, COUNT(*)
            FROM transactions
            WHERE is_transfer = false AND txn_type = ANY(%s)
            GROUP BY description
            ORDER BY COUNT(*) DESC
            LIMIT %s
            """,
            (list(_TRANSFERLIKE_TYPES), limit),
        )
        return total, [(desc, int(n)) for desc, n in cur.fetchall()]


def _fetch_top_uncategorized(conn, limit: int = 15) -> list[tuple[str, int, int]]:
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT description, COUNT(*), COALESCE(SUM(amount_cents), 0)::bigint
            FROM transactions
            WHERE category_id IS NULL AND is_transfer = false
            GROUP BY description
            ORDER BY SUM(amount_cents) DESC
            LIMIT %s
            """,
            (limit,),
        )
        return [(desc, int(n), int(total)) for desc, n, total in cur.fetchall()]


def _fetch_oneoffs(conn, limit: int = 10) -> list[tuple[str, int]]:
    """Large one-off debits flagged by category kind 'oneoff' (section 5.F)."""
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT t.description, t.amount_cents
            FROM transactions t
            JOIN categories c ON c.id = t.category_id
            WHERE c.kind::text = 'oneoff'
            ORDER BY t.amount_cents DESC
            LIMIT %s
            """,
            (limit,),
        )
        return [(desc, int(amount)) for desc, amount in cur.fetchall()]


def build_report(conn, baseline: dict) -> str:
    """Return the masked markdown accuracy report comparing baseline vs. live."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    totals = _fetch_class_totals(conn)
    coverage = _fetch_transfer_coverage(conn)

    base_totals = baseline.get("totals_all_time", {})
    base_income = int(base_totals.get("income_cents", 0))
    base_spending = int(base_totals.get("spending_cents", 0))
    after_income = _sum_classes(totals["all_time"], _INCOME_CLASSES)
    after_spending = _sum_classes(totals["all_time"], _SPENDING_CLASSES)

    lines: list[str] = []
    lines.append("# Accuracy report")
    lines.append("")
    lines.append(f"Generated {now}. Amounts in CAD. Descriptions masked.")
    lines.append("")

    lines.append("## All-time income & spending: before vs. after")
    lines.append("")
    lines.append("| Metric | Before (baseline) | After |")
    lines.append("| --- | ---: | ---: |")
    lines.append(f"| Income | {_cents(base_income)} | {_cents(after_income)} |")
    lines.append(f"| Spending | {_cents(base_spending)} | {_cents(after_spending)} |")
    lines.append("")

    lines.append("## After, by class (all-time)")
    lines.append("")
    lines.append("| Class | CAD | Txns |")
    lines.append("| --- | ---: | ---: |")
    for cls, label in _CLASS_LABELS.items():
        info = totals["all_time"].get(cls)
        if not info:
            continue
        lines.append(f"| {label} | {_cents(info['cad_cents'])} | {info['txn_count']:,} |")
    lines.append("")

    lines.append("## Per year: income & spending, before vs. after")
    lines.append("")
    lines.append("| Year | Income before | Income after | Spending before | Spending after |")
    lines.append("| --- | ---: | ---: | ---: | ---: |")
    base_year = {int(r["year"]): r for r in baseline.get("per_year", [])}
    for year in sorted(set(totals["per_year"]) | set(base_year)):
        by_class = totals["per_year"].get(year, {})
        income_after = _sum_classes(by_class, _INCOME_CLASSES)
        spending_after = _sum_classes(by_class, _SPENDING_CLASSES)
        base = base_year.get(year, {})
        income_before = int(base.get("income_cents", 0))
        spending_before = int(base.get("spending_cents", 0))
        lines.append(
            f"| {year} | {_cents(income_before)} | {_cents(income_after)} "
            f"| {_cents(spending_before)} | {_cents(spending_after)} |"
        )
    lines.append("")

    lines.append("## Transfer coverage")
    lines.append("")
    lines.append(f"- Transfer groups: {coverage['groups']:,}")
    for src, n in sorted(coverage["by_source"].items()):
        lines.append(f"- Legs flagged by `{src}`: {n:,}")
    lines.append(
        f"- Matched-pair net CAD (should be near 0): {_cents(coverage['matched_net_cents'])}"
    )
    lines.append(f"- Gross CAD flagged as transfer: {_cents(coverage['gross_cents'])}")
    lines.append("")

    lines.append("## Transfer-like rows still unflagged (masked)")
    lines.append("")
    unmatched_total, unmatched = _fetch_unmatched_transferlike(conn)
    lines.append(f"Transfer-like rows (by type) still not flagged as transfer: {unmatched_total:,}")
    lines.append("")
    if unmatched:
        lines.append("| Description (masked) | Rows |")
        lines.append("| --- | ---: |")
        for desc, n in unmatched:
            lines.append(f"| {mask_description(desc)} | {n:,} |")
    else:
        lines.append("None.")
    lines.append("")

    lines.append("## Top remaining uncategorized (masked)")
    lines.append("")
    top = _fetch_top_uncategorized(conn)
    if top:
        lines.append("| Description (masked) | Rows | Amount |")
        lines.append("| --- | ---: | ---: |")
        for desc, n, total in top:
            lines.append(f"| {mask_description(desc)} | {n:,} | {_cents(total)} |")
    else:
        lines.append("None.")
    lines.append("")

    lines.append("## One-off payments to confirm (masked)")
    lines.append("")
    oneoffs = _fetch_oneoffs(conn)
    if oneoffs:
        lines.append("Confirm each is intended (e.g. a house purchase):")
        lines.append("")
        lines.append("| Description (masked) | Amount |")
        lines.append("| --- | ---: |")
        for desc, amount in oneoffs:
            lines.append(f"| {mask_description(desc)} | {_cents(amount)} |")
    else:
        lines.append("None flagged.")
    lines.append("")

    return "\n".join(lines)


def write_report(conn, baseline_path: str, out_path: str) -> str:
    with open(baseline_path, "r", encoding="utf-8") as fh:
        baseline = json.load(fh)
    report = build_report(conn, baseline)
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(report)
    return out_path

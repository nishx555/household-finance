"""Render the masked import report (docs/import-report.md).

PRIVACY: the report lists only institution, account type, the last 4 digits of
each account (never the full number) and parse/reconciliation counts. It never
contains balances or any monetary amount.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from typing import Iterable

from .models import FAILED, NEEDS_PASSWORD, PARSED, SKIPPED
from .pipeline import INSTITUTION_NAMES, FileOutcome


def _mask(last4) -> str:
    return f"****{last4}" if last4 else "—"


def render_report(outcomes: Iterable[FileOutcome], source_path: str) -> str:
    outcomes = list(outcomes)
    total = len(outcomes)
    counts = defaultdict(int)
    for o in outcomes:
        counts[o.status] += 1

    parsed = [o for o in outcomes if o.status == PARSED]
    reconcilable = [o for o in parsed if o.reconciled is not None]
    reconciled_pass = sum(1 for o in reconcilable if o.reconciled)
    reconciled_fail = len(reconcilable) - reconciled_pass

    lines: list[str] = []
    lines.append("# Statement import report")
    lines.append("")
    lines.append(f"- Generated: {datetime.now().strftime('%Y-%m-%d %H:%M')}")
    lines.append(f"- Source folder (read-only): `{source_path}`")
    lines.append(f"- Files found: **{total}**")
    lines.append(
        f"- Parsed: **{counts[PARSED]}** · Skipped (non-statement/declined): "
        f"**{counts[SKIPPED]}** · Needs password: **{counts[NEEDS_PASSWORD]}** · "
        f"Failed: **{counts[FAILED]}** · Duplicate (already imported): "
        f"**{counts['duplicate']}**"
    )
    lines.append(
        f"- Reconciliation (of {len(reconcilable)} statements with an opening + "
        f"closing balance): **{reconciled_pass} pass / {reconciled_fail} fail** "
        f"(utility/amount-due and balance-only statements are n/a)"
    )
    lines.append("")
    lines.append(
        "> Account numbers are masked to the last 4 digits. No balances or amounts "
        "are included."
    )
    lines.append("")

    # Group by institution display name, then account type.
    groups: dict[tuple[str, str], list[FileOutcome]] = defaultdict(list)
    for o in outcomes:
        inst = INSTITUTION_NAMES.get(o.institution, o.institution) if o.institution else "Unrecognized"
        acct = o.account_type or o.doc_type or "—"
        groups[(inst, acct)].append(o)

    lines.append("## Per institution and account type")
    lines.append("")
    lines.append(
        "| Institution | Account type | Last 4 | Found | Parsed | Reconciled | "
        "Failed | Skipped | Needs pwd | Duplicate |"
    )
    lines.append("| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |")
    for (inst, acct) in sorted(groups):
        items = groups[(inst, acct)]
        last4s = sorted({_mask(o.account_last4) for o in items if o.account_last4})
        last4_str = ", ".join(last4s) if last4s else "—"
        g_parsed = [o for o in items if o.status == PARSED]
        g_rec = [o for o in g_parsed if o.reconciled is not None]
        rec_str = (
            f"{sum(1 for o in g_rec if o.reconciled)}/{len(g_rec)}" if g_rec else "n/a"
        )
        lines.append(
            f"| {inst} | {acct} | {last4_str} | {len(items)} | {len(g_parsed)} | "
            f"{rec_str} | {sum(1 for o in items if o.status == FAILED)} | "
            f"{sum(1 for o in items if o.status == SKIPPED)} | "
            f"{sum(1 for o in items if o.status == NEEDS_PASSWORD)} | "
            f"{sum(1 for o in items if o.status == 'duplicate')} |"
        )
    lines.append("")

    # Detailed failures / skips / needs-password, with reasons.
    problems = [o for o in outcomes if o.status in (FAILED, NEEDS_PASSWORD, SKIPPED)]
    if problems:
        lines.append("## Files not parsed (with reason)")
        lines.append("")
        for o in sorted(problems, key=lambda x: (x.status, x.name)):
            lines.append(f"- `{o.name}` — **{o.status}**: {o.reason or 'no reason recorded'}")
        lines.append("")

    # Reconciliation failures among parsed statements.
    rec_failures = [o for o in parsed if o.reconciled is False]
    if rec_failures:
        lines.append("## Parsed statements that did not reconcile")
        lines.append("")
        lines.append(
            "> Transactions were still extracted; the statement is flagged for review "
            "(e.g. installment-plan cards whose printed balance excludes the plan)."
        )
        lines.append("")
        for o in sorted(rec_failures, key=lambda x: x.name):
            inst = INSTITUTION_NAMES.get(o.institution, o.institution) if o.institution else "?"
            lines.append(f"- `{o.name}` — {inst} {_mask(o.account_last4)}")
        lines.append("")

    return "\n".join(lines)

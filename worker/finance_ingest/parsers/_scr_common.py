"""Shared helpers for the Scotiabank, CIBC and Rogers deterministic parsers.

This module registers no parser (``registry.load_parsers`` imports it, it just
provides utilities). It keeps the three institution modules (``scotia.py``,
``cibc.py``, ``rogers.py``) free of duplicated word-grouping, money parsing and
date-inference code.

The parsers work off PyMuPDF ``get_text("words")`` coordinates via
``group_rows`` so they are tolerant of the positional (unruled) column layout
these statements use, and they rely on token *order* within a row rather than
absolute x positions, so the synthetic-PDF test harness (which renders text
left-aligned) exercises the same code path as the real statements.
"""

from __future__ import annotations

import re
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Optional

from ..models import CREDIT, DEBIT, ParsedTransaction

MONTHS = {
    m: i
    for i, m in enumerate(
        ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
        start=1,
    )
}

_MONEY = re.compile(r"^[-(]?\$?-?\(?\$?\d{1,3}(?:,\d{3})*\.\d{2}\)?-?$|^[-(]?\$?-?\d+\.\d{2}\)?-?$")


def is_money(token: str) -> bool:
    """True when the token is a dollar amount (with optional $, commas, sign/parens)."""
    return bool(_MONEY.match(token.strip()))


def to_cents(token: str) -> Optional[int]:
    """Parse a money token to signed integer cents, or None when unparseable.

    Handles ``$``, thousands commas, a leading or trailing ``-`` and
    accounting parentheses as negatives.
    """
    t = token.strip()
    neg = False
    if t.startswith("(") and t.endswith(")"):
        neg = True
        t = t[1:-1]
    t = t.replace("$", "").replace(",", "").replace(" ", "")
    if t.startswith("-"):
        neg = True
        t = t[1:]
    if t.endswith("-"):
        neg = True
        t = t[:-1]
    try:
        cents = int((Decimal(t) * 100).to_integral_value())
    except (InvalidOperation, ValueError):
        return None
    return -cents if neg else cents


def group_rows(
    words: list[tuple],
    *,
    y_tol: float = 3.5,
    x_min: float = -1e9,
    x_max: float = 1e9,
) -> list[list[tuple[float, str]]]:
    """Group PyMuPDF word tuples into visual rows.

    Returns a list of rows, each a list of ``(x0, word)`` sorted left-to-right.
    Words outside ``[x_min, x_max]`` (page margins, marketing columns) are
    dropped. Rows whose baselines are within ``y_tol`` are merged.
    """
    items = [
        (float(w[0]), float(w[1]), str(w[4]))
        for w in words
        if x_min <= float(w[0]) <= x_max and str(w[4]).strip()
    ]
    items.sort(key=lambda t: (round(t[1], 1), t[0]))
    rows: list[list[tuple[float, str]]] = []
    anchor: Optional[float] = None
    current: list[tuple[float, str]] = []
    for x0, y0, word in items:
        if anchor is None or abs(y0 - anchor) <= y_tol:
            current.append((x0, word))
            if anchor is None:
                anchor = y0
        else:
            rows.append(sorted(current, key=lambda t: t[0]))
            current = [(x0, word)]
            anchor = y0
    if current:
        rows.append(sorted(current, key=lambda t: t[0]))
    return rows


def infer_year(month: int, day: int, period_start: date, period_end: date) -> int:
    """Pick the year for a ``Mon DD`` date that fits the statement period.

    Prefers the year that places the date within [period_start, period_end];
    otherwise falls back to the start year for months at/after the start month
    and the end year for earlier months (handles a Dec->Jan rollover).
    """
    for yr in {period_start.year, period_end.year}:
        try:
            candidate = date(yr, month, day)
        except ValueError:
            continue
        if period_start <= candidate <= period_end:
            return yr
    return period_start.year if month >= period_start.month else period_end.year


def parse_long_date(text: str) -> Optional[date]:
    """Parse a ``Month DD, YYYY`` (or ``Mon DD YYYY``) date."""
    m = re.search(r"([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})", text.strip())
    if not m:
        return None
    month = MONTHS.get(m.group(1)[:3].lower())
    if not month:
        return None
    try:
        return date(int(m.group(3)), month, int(m.group(2)))
    except ValueError:
        return None


def _leading_dates(tokens: list[str], limit: int = 2) -> list[tuple[int, int]]:
    """Read up to ``limit`` consecutive ``Mon DD`` pairs from the start of a row."""
    dates: list[tuple[int, int]] = []
    i = 0
    while i + 1 < len(tokens) and len(dates) < limit:
        mon = MONTHS.get(tokens[i].lower())
        if mon and tokens[i + 1].isdigit() and 1 <= int(tokens[i + 1]) <= 31:
            dates.append((mon, int(tokens[i + 1])))
            i += 2
        else:
            break
    return dates


def _find_date(row: list[tuple[float, str]]) -> tuple[Optional[tuple[int, int]], int]:
    """Find the first ``Mon DD`` in a row; return (month, day) and the token index after it."""
    tokens = [w for _, w in row]
    for i in range(len(tokens) - 1):
        mon = MONTHS.get(tokens[i].lower())
        if mon and tokens[i + 1].isdigit() and 1 <= int(tokens[i + 1]) <= 31:
            return (mon, int(tokens[i + 1])), i + 2
    return None, 0


def ledger_transactions(
    pages_words: list[list[tuple]],
    opening_cents: int,
    period_start: date,
    period_end: date,
    *,
    x_min: float = -1e9,
    x_max: float = 1e9,
) -> list[ParsedTransaction]:
    """Parse a running-balance ledger (Scotia debit, CIBC chequing/savings).

    Every ledger line prints the transaction amount and the resulting balance.
    A row is accepted as a transaction only when ``|balance - running| ==
    |amount|`` (balance-consistency), which both distinguishes real lines from
    description continuations that happen to contain numbers and determines the
    direction from the sign of the running-balance delta. No per-column x
    positions are relied on, so the synthetic test harness exercises this path.
    """
    txns: list[ParsedTransaction] = []
    running = opening_cents
    current_date = period_start
    started = False

    for words in pages_words:
        for row in group_rows(words, x_min=x_min, x_max=x_max):
            tokens = [w for _, w in row]
            low = " ".join(tokens).lower()

            if not started:
                if "balance" in low and any(
                    k in low for k in ("withdrawn", "withdrawal", "deposit", "description")
                ):
                    started = True
                continue

            if "opening balance" in low:
                nums = [to_cents(w) for w in tokens if is_money(w)]
                if nums and nums[-1] is not None:
                    running = nums[-1]
                continue
            if "closing balance" in low:
                return txns

            money = [(i, to_cents(w)) for i, w in enumerate(tokens) if is_money(w)]
            money = [(i, c) for i, c in money if c is not None]
            mon_day, after_idx = _find_date(row)

            if len(money) >= 2:
                amount = money[-2][1]
                balance = money[-1][1]
                if abs(balance - running) == abs(amount):
                    if mon_day:
                        current_date = date(
                            infer_year(mon_day[0], mon_day[1], period_start, period_end),
                            mon_day[0],
                            mon_day[1],
                        )
                    direction = CREDIT if balance > running else DEBIT
                    desc = " ".join(
                        w
                        for j, w in enumerate(tokens)
                        if j >= after_idx and not is_money(w)
                    ).strip()
                    txns.append(
                        ParsedTransaction(
                            posted_date=current_date,
                            description=desc,
                            amount_cents=abs(amount),
                            direction=direction,
                            balance_after_cents=balance,
                        )
                    )
                    running = balance
                    continue

            # Short description-continuation line: append to the previous txn.
            if txns and len(tokens) <= 6:
                extra = " ".join(w for w in tokens if not is_money(w)).strip()
                if extra:
                    txns[-1].description = (txns[-1].description + " " + extra).strip()

    return txns


def amount_after(text: str, label: str) -> Optional[int]:
    """First $-amount after ``label``, as signed integer cents.

    Skips any date printed between the label and the amount by anchoring on the
    "$". Recognises a credit balance written either as a leading minus before
    the dollar sign ("-$23.14", Rogers) or a trailing "CR" ("$24.96CR", CIBC)
    and returns it negative.
    """
    m = re.search(
        label + r"[^$]*?(-?)\$\s*(-?[\d,]+\.\d{2})(\s*CR\b)?", text, re.IGNORECASE
    )
    if not m:
        return None
    cents = to_cents(m.group(2))
    if cents is None:
        return None
    if m.group(1) == "-" or m.group(3):
        cents = -abs(cents)
    return cents


def last4(raw: str) -> Optional[str]:
    """Last four digits of an account/card number string."""
    digits = re.sub(r"\D", "", raw or "")
    return digits[-4:] if len(digits) >= 4 else (digits or None)

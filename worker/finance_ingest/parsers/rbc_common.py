"""Shared helpers for the RBC parser family.

RBC statements place amounts in positional columns with no ruled table lines, so
the parsers assign columns from PyMuPDF word bounding boxes. These helpers cover
money/date parsing, grouping words into visual rows, and inferring a
transaction's year from the statement period (RBC transaction lines print only
the day and month). Money is integer cents throughout.

Sign convention (shared by every RBC parser and documented in the feature
write-up): a transaction's ``direction`` reflects its effect on the account's
running balance -- ``CREDIT`` increases it, ``DEBIT`` decreases it -- so that
``opening + sum(signed) == closing`` holds (see reconcile.py). For asset
accounts (chequing/savings) the balance is cash: deposits are credits, with-
drawals are debits. For liability accounts (credit card, line of credit) the
stored balance is the negative outstanding amount owed, so a purchase (which
increases what is owed) is a ``DEBIT`` that makes the balance more negative and a
payment/refund is a ``CREDIT``; this keeps "debit == money spent" for the
spending views and matches the plan's "liabilities count negative" rule.
"""

from __future__ import annotations

import re
from datetime import date
from typing import Optional

_MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
    "january": 1, "february": 2, "march": 3, "april": 4, "june": 6,
    "july": 7, "august": 8, "september": 9, "october": 10,
    "november": 11, "december": 12,
}

# A money token such as 1,234.56 / $1,234.56 / -$1,000.00 / +101.00.
_AMOUNT_RE = re.compile(r"^[-+]?\$?[\d,]+\.\d{2}$")


def month_num(token: str) -> Optional[int]:
    """Month number for a full or abbreviated English month name, else None."""
    return _MONTHS.get(token.strip().lower().rstrip("."))


def is_amount(token: str) -> bool:
    """True when the token looks like a money amount."""
    return bool(_AMOUNT_RE.match(token.strip()))


def parse_cents(token: str) -> Optional[int]:
    """Parse a money token to signed integer cents, or None when not a number."""
    s = token.strip()
    neg = s.startswith("-")
    s = s.lstrip("+-").replace("$", "").replace(",", "").strip()
    if not re.fullmatch(r"\d+\.\d{2}", s):
        return None
    cents = int(round(float(s) * 100))
    return -cents if neg else cents


def parse_full_date(text: str) -> Optional[date]:
    """Parse 'March 15, 2023' (month name, day, year)."""
    m = re.search(r"([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})", text)
    if not m:
        return None
    mon = month_num(m.group(1))
    if mon is None:
        return None
    return date(int(m.group(3)), mon, int(m.group(2)))


def year_for_month(month: int, period_start: Optional[date], period_end: Optional[date]) -> int:
    """Infer a transaction's year from its month and the statement period.

    Handles statements that straddle a year boundary (e.g. Dec -> Jan): a month
    equal to the period start's month takes the start year, one equal to the end
    month takes the end year.
    """
    if period_end is None:
        return (period_start or date.today()).year
    if period_start is None or period_start.year == period_end.year:
        return period_end.year
    if month == period_start.month:
        return period_start.year
    if month == period_end.month:
        return period_end.year
    return period_end.year if month <= period_end.month else period_start.year


def group_lines(words, tol: float = 3.0) -> list[list[tuple]]:
    """Group PyMuPDF word tuples into visual rows, each sorted left to right.

    Words whose top edge (y0) is within ``tol`` points of the row's first word
    share a row. Rows are returned top to bottom.
    """
    if not words:
        return []
    rows: list[list[tuple]] = []
    current: list[tuple] = []
    anchor_y: Optional[float] = None
    for w in sorted(words, key=lambda w: (w[1], w[0])):
        y = w[1]
        if anchor_y is None or abs(y - anchor_y) <= tol:
            current.append(w)
            anchor_y = y if anchor_y is None else anchor_y
        else:
            rows.append(sorted(current, key=lambda w: w[0]))
            current = [w]
            anchor_y = y
    if current:
        rows.append(sorted(current, key=lambda w: w[0]))
    return rows


def line_text(row: list[tuple]) -> str:
    """Join a row's words into a single left-to-right string."""
    return " ".join(w[4] for w in row)


def center_x(word: tuple) -> float:
    """Horizontal centre of a word's bounding box."""
    return (word[0] + word[2]) / 2.0

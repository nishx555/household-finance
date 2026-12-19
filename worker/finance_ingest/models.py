"""Shared data structures for the ingestion worker.

These are the typed values that flow between extraction, detection, parsing,
reconciliation and the database layer. Money is always integer cents plus a
3-letter currency code; dates are ``datetime.date``. The string constants below
mirror the Drizzle Postgres enums (``parse_status``, ``txn_direction``,
``account_type``, ``account_owner``) so the Python worker and the TS side agree.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Optional

# parse_status enum values (packages/db schema).
PENDING = "pending"
PARSED = "parsed"
SKIPPED = "skipped"
NEEDS_PASSWORD = "needs_password"
FAILED = "failed"

# txn_direction enum values. A credit increases the running account balance,
# a debit decreases it; parsers must set direction so that
# opening + sum(signed amounts) == closing (see reconcile.py).
DEBIT = "debit"
CREDIT = "credit"

# account_owner enum values. The two person slots are generic and user-labelled
# (the display name for each is configured at runtime, never hard-coded here).
OWNER_PERSON_A = "person_a"
OWNER_PERSON_B = "person_b"
OWNER_JOINT = "joint"
OWNER_CORP = "corp"
OWNER_UNKNOWN = "unknown"

# txn_type enum values (packages/db schema). Parsed/derived per transaction so
# overview pages can split purchases, payments, payroll/income, fees, etc.
TXN_PURCHASE = "purchase"
TXN_PAYMENT = "payment"
TXN_E_TRANSFER = "e_transfer"
TXN_BILL_PAYMENT = "bill_payment"
TXN_PAYROLL = "payroll"
TXN_DEPOSIT = "deposit"
TXN_FEE = "fee"
TXN_INTEREST = "interest"
TXN_REFUND = "refund"
TXN_CASH_ADVANCE = "cash_advance"
TXN_TRANSFER = "transfer"
TXN_DIVIDEND = "dividend"
TXN_CONTRIBUTION = "contribution"
TXN_WITHDRAWAL = "withdrawal"
TXN_OTHER = "other"


@dataclass
class ExtractedDocument:
    """Raw text/coordinate extraction output for one PDF file.

    ``words`` holds, per page, the list of PyMuPDF ``get_text("words")`` tuples
    ``(x0, y0, x1, y1, word, block_no, line_no, word_no)`` so parsers can assign
    columns by bounding box (statements have no ruled table lines).
    """

    path: str
    name: str
    file_hash: str
    parse_status: str
    text: str = ""
    pages: list[str] = field(default_factory=list)
    words: list[list[tuple]] = field(default_factory=list)
    page_count: int = 0
    error_reason: Optional[str] = None

    @property
    def first_page_text(self) -> str:
        return self.pages[0] if self.pages else self.text


@dataclass
class Detection:
    """Institution and document type identified from first-page markers."""

    institution: Optional[str]
    doc_type: str
    is_usd: bool = False
    is_business: bool = False
    marker: Optional[str] = None


@dataclass
class ParsedAccount:
    """Account attributes a parser pulls off a statement, pre-resolution."""

    product: Optional[str] = None
    account_last4: Optional[str] = None
    owner: Optional[str] = None
    currency: str = "CAD"
    is_business: bool = False
    type: Optional[str] = None
    extra: dict = field(default_factory=dict)


@dataclass
class ParsedTransaction:
    posted_date: date
    description: str
    amount_cents: int
    direction: str
    balance_after_cents: Optional[int] = None
    description_norm: Optional[str] = None
    # --- Rich data capture (populated by the parser where available, otherwise
    #     derived by enrich.py in the pipeline). ---
    transaction_date: Optional[date] = None  # purchase date (vs posting date)
    raw_text: Optional[str] = None  # the source statement line(s)
    page_number: Optional[int] = None
    merchant: Optional[str] = None
    merchant_location: Optional[str] = None
    txn_type: Optional[str] = None
    original_currency: Optional[str] = None
    original_amount_cents: Optional[int] = None
    fx_rate: Optional[float] = None
    occurrence_idx: int = 0
    is_transfer: bool = False
    extra: dict = field(default_factory=dict)


@dataclass
class ParsedHolding:
    """One investment security as printed on a brokerage statement."""

    symbol: Optional[str] = None
    name: Optional[str] = None
    units: Optional[float] = None
    price_cents: Optional[int] = None
    book_value_cents: Optional[int] = None
    market_value_cents: Optional[int] = None
    currency: str = "CAD"
    asset_class: Optional[str] = None
    extra: dict = field(default_factory=dict)


@dataclass
class StatementResult:
    """What a deterministic parser (or the fallback) returns for one document."""

    institution: str
    doc_type: str
    account: ParsedAccount
    period_start: Optional[date] = None
    period_end: Optional[date] = None
    opening_balance_cents: Optional[int] = None
    closing_balance_cents: Optional[int] = None
    amount_due_cents: Optional[int] = None
    transactions: list[ParsedTransaction] = field(default_factory=list)
    # --- Rich statement-level metadata (populated where the PDF prints it). ---
    statement_date: Optional[date] = None
    interest_charged_cents: Optional[int] = None
    fees_cents: Optional[int] = None
    # Credit-card details.
    credit_limit_cents: Optional[int] = None
    available_credit_cents: Optional[int] = None
    minimum_payment_cents: Optional[int] = None
    payment_due_date: Optional[date] = None
    interest_rate: Optional[float] = None
    rewards_earned: Optional[float] = None
    rewards_balance: Optional[float] = None
    # Investment figures.
    market_value_cents: Optional[int] = None
    contributions_cents: Optional[int] = None
    withdrawals_cents: Optional[int] = None
    dividends_cents: Optional[int] = None
    contribution_room_cents: Optional[int] = None
    holdings: list[ParsedHolding] = field(default_factory=list)
    # Mortgage / line-of-credit figures.
    payment_amount_cents: Optional[int] = None
    principal_paid_cents: Optional[int] = None
    interest_paid_cents: Optional[int] = None
    remaining_balance_cents: Optional[int] = None
    # Utility-bill figures.
    usage_quantity: Optional[float] = None
    usage_unit: Optional[str] = None
    delivery_charges_cents: Optional[int] = None
    commodity_charges_cents: Optional[int] = None
    tax_cents: Optional[int] = None
    # Parsed summary tables / any other statement fields without a typed column.
    summary: dict = field(default_factory=dict)
    extra: dict = field(default_factory=dict)

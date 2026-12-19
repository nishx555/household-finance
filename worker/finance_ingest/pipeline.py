"""End-to-end ingestion of one PDF: extract -> detect -> resolve -> parse ->
reconcile -> enrich -> persist, with file- and row-level idempotency.

Used by every entry point (the bulk ``ingest-folder`` CLI, the inbox ``watch``
command and the ``run-worker`` job loop) so the behaviour is identical whichever
way a document arrives.
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from datetime import date
from typing import Optional

import psycopg

from . import db, detect, dedupe, enrich, extract as extract_mod, reconcile, registry, resolve
from .models import (
    FAILED,
    NEEDS_PASSWORD,
    OWNER_UNKNOWN,
    PARSED,
    SKIPPED,
    Detection,
    ExtractedDocument,
    StatementResult,
)

# detect institution slug -> human-readable institutions.name.
INSTITUTION_NAMES = {
    detect.RBC: "RBC Royal Bank",
    detect.RBC_US: "RBC Bank (USA)",
    detect.CIBC: "CIBC",
    detect.SCOTIABANK: "Scotiabank",
    detect.WEALTHSIMPLE: "Wealthsimple",
    detect.ENBRIDGE: "Enbridge Gas",
    detect.MILTON_HYDRO: "Milton Hydro",
    detect.TELUS: "TELUS",
    detect.ROGERS_BANK: "Rogers Bank",
}

# Fallback account type by document type when a parser leaves it unset.
_TYPE_BY_DOC = {
    detect.BANK_STATEMENT: "chequing",
    detect.CREDIT_CARD_STATEMENT: "credit_card",
    detect.LINE_OF_CREDIT_STATEMENT: "loc",
    detect.ANNUAL_MORTGAGE_STATEMENT: "mortgage",
    detect.INVESTMENT_STATEMENT: "investment",
    detect.UTILITY_BILL: "utility",
}


@dataclass
class FileOutcome:
    """Per-file result, aggregated into the import report."""

    name: str
    institution: Optional[str] = None
    account_type: Optional[str] = None
    account_last4: Optional[str] = None
    doc_type: Optional[str] = None
    status: str = SKIPPED  # parsed / skipped / needs_password / failed / duplicate
    reason: Optional[str] = None
    reconciled: Optional[bool] = None
    discrepancy_cents: int = 0
    transactions_inserted: int = 0
    transactions_seen: int = 0
    document_id: Optional[int] = None


def _store_file(src_path: str, store_dir: str, file_hash: str) -> str:
    """Copy the source PDF into the content-addressed PDF store (never modifies
    the source). Returns the stored path."""
    os.makedirs(store_dir, exist_ok=True)
    dest = os.path.join(store_dir, f"{file_hash}.pdf")
    if not os.path.exists(dest):
        shutil.copyfile(src_path, dest)
    return dest


def _resolve_account_id(conn, result: StatementResult) -> tuple[int, int, dict]:
    account = result.account
    institution_name = INSTITUTION_NAMES.get(result.institution, result.institution or "Unknown")
    institution_id = db.get_or_create_institution(conn, institution_name)
    acct_type = account.type or _TYPE_BY_DOC.get(result.doc_type, "chequing")
    owner = account.owner or OWNER_UNKNOWN
    account_id = db.get_or_create_account(
        conn,
        institution_id=institution_id,
        type=acct_type,
        owner=owner,
        product=account.product,
        currency=account.currency,
        is_business=account.is_business,
        account_last4=account.account_last4,
    )
    return account_id, institution_id, {"type": acct_type, "owner": owner}


def _persist_statement(conn, result: StatementResult, account_id: int, document_id: int):
    rec = reconcile.reconcile(
        result.opening_balance_cents, result.transactions, result.closing_balance_cents
    )
    # Date-sanity guard shared by every parser: a row dated after today or well
    # outside the statement period is flagged in ``extra`` (not silently kept).
    date_flag = reconcile.date_discrepancy(
        result.period_start, result.period_end, result.transactions,
        import_date=date.today(),
    )
    extra = dict(result.extra or {})
    if date_flag:
        extra["date_discrepancy"] = date_flag
    statement_id = db.insert_statement(
        conn,
        account_id=account_id,
        document_id=document_id,
        period_start=result.period_start,
        period_end=result.period_end,
        opening_balance_cents=result.opening_balance_cents,
        closing_balance_cents=result.closing_balance_cents,
        amount_due_cents=result.amount_due_cents,
        reconciled=rec.reconciled,
        discrepancy_cents=rec.discrepancy_cents,
        statement_date=result.statement_date or result.period_end,
        interest_charged_cents=result.interest_charged_cents,
        fees_cents=result.fees_cents,
        credit_limit_cents=result.credit_limit_cents,
        available_credit_cents=result.available_credit_cents,
        minimum_payment_cents=result.minimum_payment_cents,
        payment_due_date=result.payment_due_date,
        interest_rate=result.interest_rate,
        rewards_earned=result.rewards_earned,
        rewards_balance=result.rewards_balance,
        market_value_cents=result.market_value_cents,
        contributions_cents=result.contributions_cents,
        withdrawals_cents=result.withdrawals_cents,
        dividends_cents=result.dividends_cents,
        contribution_room_cents=result.contribution_room_cents,
        payment_amount_cents=result.payment_amount_cents,
        principal_paid_cents=result.principal_paid_cents,
        interest_paid_cents=result.interest_paid_cents,
        remaining_balance_cents=result.remaining_balance_cents,
        usage_quantity=result.usage_quantity,
        usage_unit=result.usage_unit,
        delivery_charges_cents=result.delivery_charges_cents,
        commodity_charges_cents=result.commodity_charges_cents,
        tax_cents=result.tax_cents,
        summary=result.summary,
        extra=extra,
    )

    # Row-level idempotency: occurrence index + dedupe key.
    dedupe.assign_occurrence_indices(result.transactions)
    inserted = 0
    for txn in result.transactions:
        norm = txn.description_norm or dedupe.normalize_description(txn.description)
        key = dedupe.transaction_dedupe_key(
            account_id,
            txn.posted_date,
            txn.amount_cents,
            txn.direction,
            norm,
            balance_after_cents=txn.balance_after_cents,
            occurrence_idx=txn.occurrence_idx,
        )
        txn_id = db.insert_transaction(
            conn,
            account_id=account_id,
            statement_id=statement_id,
            posted_date=txn.posted_date,
            description=txn.description,
            description_norm=norm,
            amount_cents=txn.amount_cents,
            direction=txn.direction,
            dedupe_key=key,
            balance_after_cents=txn.balance_after_cents,
            currency=result.account.currency,
            is_transfer=txn.is_transfer,
            transaction_date=txn.transaction_date,
            raw_text=txn.raw_text,
            page_number=txn.page_number,
            merchant=txn.merchant,
            merchant_location=txn.merchant_location,
            txn_type=txn.txn_type,
            original_currency=txn.original_currency,
            original_amount_cents=txn.original_amount_cents,
            fx_rate=txn.fx_rate,
            occurrence_idx=txn.occurrence_idx,
            extra=txn.extra,
        )
        if txn_id is not None:
            inserted += 1

    for holding in result.holdings:
        db.insert_holding(
            conn,
            statement_id=statement_id,
            account_id=account_id,
            symbol=holding.symbol,
            name=holding.name,
            units=holding.units,
            price_cents=holding.price_cents,
            book_value_cents=holding.book_value_cents,
            market_value_cents=holding.market_value_cents,
            currency=holding.currency,
            asset_class=holding.asset_class,
            as_of=result.period_end,
            extra=holding.extra,
        )
    return statement_id, rec, inserted


def process_extracted(
    conn: psycopg.Connection,
    extracted: ExtractedDocument,
    *,
    source_path: str,
    store_dir: Optional[str] = None,
    document_id: Optional[int] = None,
) -> FileOutcome:
    """Process an already-extracted document. If ``document_id`` is given the row
    already exists (upload/worker path) and is updated; otherwise a new document
    row is inserted (bulk ingest path). ``store_dir`` copies the PDF into the
    content-addressed store when set."""
    name = extracted.name
    outcome = FileOutcome(name=name)

    # Extraction-level failures: record and stop.
    if extracted.parse_status in (FAILED, NEEDS_PASSWORD):
        outcome.status = extracted.parse_status
        outcome.reason = extracted.error_reason
        _record_document(
            conn, extracted, source_path, store_dir, document_id,
            parse_status=extracted.parse_status, error_reason=extracted.error_reason,
        )
        return outcome

    detection = detect.detect(extracted.text)
    outcome.institution = detection.institution
    outcome.doc_type = detection.doc_type

    # Owner inference uses user-configured name markers (app_settings), loaded
    # here so the parsers' resolve.infer_owner() calls see the current values.
    resolve.load_owner_markers(conn)
    result = registry.parse_document(extracted, detection)

    if result is None:
        if detection.institution is None:
            reason = f"non-statement document (detected type '{detection.doc_type}')"
        else:
            reason = f"no parser produced a result for {detection.institution}/{detection.doc_type}"
        outcome.status = SKIPPED
        outcome.reason = reason
        _record_document(
            conn, extracted, source_path, store_dir, document_id,
            parse_status=SKIPPED, doc_type=detection.doc_type, error_reason=reason,
        )
        return outcome

    enrich.enrich_result(result)
    account_id, institution_id, resolved = _resolve_account_id(conn, result)
    outcome.account_type = resolved["type"]
    outcome.account_last4 = result.account.account_last4

    doc_id = _record_document(
        conn, extracted, source_path, store_dir, document_id,
        parse_status=PARSED, doc_type=result.doc_type, institution_id=institution_id,
        account_id=account_id, period_start=result.period_start, period_end=result.period_end,
    )
    outcome.document_id = doc_id

    _statement_id, rec, inserted = _persist_statement(conn, result, account_id, doc_id)
    outcome.status = PARSED
    # Reconciliation only applies to statements that print both an opening and a
    # closing balance; utility bills (amount-due only) and balance-only docs are
    # reported as n/a rather than as a reconciliation failure.
    reconcilable = (
        result.opening_balance_cents is not None
        and result.closing_balance_cents is not None
    )
    outcome.reconciled = rec.reconciled if reconcilable else None
    outcome.discrepancy_cents = rec.discrepancy_cents
    outcome.transactions_seen = len(result.transactions)
    outcome.transactions_inserted = inserted
    return outcome


def _record_document(
    conn,
    extracted: ExtractedDocument,
    source_path: str,
    store_dir: Optional[str],
    document_id: Optional[int],
    *,
    parse_status: str,
    doc_type: Optional[str] = None,
    institution_id: Optional[int] = None,
    account_id: Optional[int] = None,
    period_start=None,
    period_end=None,
    error_reason: Optional[str] = None,
) -> Optional[int]:
    """Insert (bulk path) or update (upload path) the document row, copying the
    PDF into the store when a store_dir is configured and the file parsed/stored."""
    stored_path = None
    if store_dir and extracted.file_hash and parse_status != FAILED:
        try:
            stored_path = _store_file(source_path, store_dir, extracted.file_hash)
        except OSError:
            stored_path = None

    if document_id is not None:
        db.update_document_status(
            conn, document_id, parse_status=parse_status, institution_id=institution_id,
            account_id=account_id, doc_type=doc_type, period_start=period_start,
            period_end=period_end, error_reason=error_reason, page_count=extracted.page_count,
        )
        return document_id

    return db.insert_document(
        conn,
        file_hash=extracted.file_hash,
        original_path=source_path,
        original_name=extracted.name,
        parse_status=parse_status,
        institution_id=institution_id,
        account_id=account_id,
        doc_type=doc_type,
        period_start=period_start,
        period_end=period_end,
        error_reason=error_reason,
        stored_path=stored_path,
    )


def ingest_file(
    conn: psycopg.Connection,
    path: str,
    *,
    store_dir: Optional[str] = None,
) -> FileOutcome:
    """Ingest a single PDF file from disk (bulk/watch path), skipping files whose
    bytes were already imported (``documents.file_hash`` idempotency). Each file
    is committed on success and rolled back + recorded failed on error, so one
    bad PDF never aborts a batch."""
    extracted = extract_mod.extract(path)
    outcome = FileOutcome(name=extracted.name)

    if extracted.file_hash and db.document_exists(conn, extracted.file_hash):
        outcome.status = "duplicate"
        outcome.reason = "file already imported (same sha256)"
        return outcome

    try:
        outcome = process_extracted(conn, extracted, source_path=path, store_dir=store_dir)
        conn.commit()
    except Exception as exc:  # noqa: BLE001 - never let one file abort the batch
        conn.rollback()
        outcome = FileOutcome(name=extracted.name, status=FAILED, reason=f"ingest error: {exc}")
        try:
            if extracted.file_hash and not db.document_exists(conn, extracted.file_hash):
                db.insert_document(
                    conn,
                    file_hash=extracted.file_hash,
                    original_path=path,
                    original_name=extracted.name,
                    parse_status=FAILED,
                    error_reason=f"ingest error: {exc}",
                )
                conn.commit()
        except Exception:  # noqa: BLE001
            conn.rollback()
    return outcome

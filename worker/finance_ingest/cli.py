"""Worker entry point and commands.

Commands:
  ingest-folder <path>   Bulk-import every PDF under a (read-only) folder and
                         write the masked import report.
  watch <dir>            Watch an inbox folder and ingest new PDFs as they land.
  run-worker             Long-running loop: process documents.parse_status =
                         'pending' (what the API upload endpoint enqueues) AND
                         watch WATCH_DIR (/data/inbox) for dropped PDFs.
  apply-rules            Apply the category rules to every non-manual
                         transaction (identical to POST /rules/apply).
  reimport <doc_id>      Delete a document's derived rows and re-parse it (lets a
                         corrected parser replace wrong data). See the README.
  delete-data <doc_id>   Delete a document's derived rows (transactions,
                         statements, holdings) without re-parsing.

Running with no command (``python -m finance_ingest``, the compose worker CMD)
starts ``run-worker``.
"""

from __future__ import annotations

import argparse
import os
import sys
import threading
import time

from . import db, enrich, extract as extract_mod, pipeline, registry, report_accuracy, rules, transfers
from .report import render_report

DEFAULT_STORE = os.environ.get("PDF_STORE_PATH", "./data/statements")
DEFAULT_REPORT = os.environ.get("IMPORT_REPORT_PATH", "docs/import-report.md")
DEFAULT_WATCH_DIR = os.environ.get("WATCH_DIR", "/data/inbox")

# Serialises the whole-table post-ingest rewrite (match-transfers + category
# rules) so the inbox-watcher thread and the pending-document poll loop in
# run-worker never run it concurrently.
_post_ingest_lock = threading.Lock()


def _make_observer():
    """A watchdog observer, falling back to polling on filesystems where the
    native backend fails (NAS virtiofs/SMB)."""
    try:
        from watchdog.observers import Observer
        return Observer()
    except Exception:  # noqa: BLE001
        from watchdog.observers.polling import PollingObserver
        return PollingObserver()


def _iter_pdfs(root: str):
    for dirpath, _dirs, files in os.walk(root):
        for name in sorted(files):
            if name.lower().endswith(".pdf"):
                yield os.path.join(dirpath, name)


def cmd_ingest_folder(args: argparse.Namespace) -> int:
    registry.load_parsers()
    store_dir = args.store or DEFAULT_STORE
    paths = list(_iter_pdfs(args.path))
    print(f"Found {len(paths)} PDF(s) under {args.path}")
    outcomes = []
    with db.connect() as conn:
        for i, path in enumerate(paths, 1):
            outcome = pipeline.ingest_file(conn, path, store_dir=store_dir)
            outcomes.append(outcome)
            if i % 25 == 0 or i == len(paths):
                print(f"  processed {i}/{len(paths)}")
        # Auto post-processing (same as the "Re-apply rules" button): pair
        # transfer legs then apply the category rules across the table.
        if any(o.status == "parsed" for o in outcomes):
            rules.run_post_ingest(conn)
    report = render_report(outcomes, args.path)
    report_path = args.report or DEFAULT_REPORT
    os.makedirs(os.path.dirname(os.path.abspath(report_path)), exist_ok=True)
    with open(report_path, "w", encoding="utf-8") as fh:
        fh.write(report)
    parsed = sum(1 for o in outcomes if o.status == "parsed")
    dup = sum(1 for o in outcomes if o.status == "duplicate")
    print(f"Done. parsed={parsed} duplicate={dup}. Report: {report_path}")
    return 0


def _run_post_ingest_locked() -> None:
    """Run the whole-table post-ingest rewrite on its own connection, serialised
    against the inbox watcher so the two never collide."""
    with _post_ingest_lock:
        with db.connect() as conn:
            rules.run_post_ingest(conn)


def _ingest_inbox_file(path: str, store_dir: str) -> None:
    """Ingest one dropped inbox PDF (idempotent on file_hash) and, if it parsed,
    run the post-ingest rewrite. Serialised with the poll loop via the lock."""
    with _post_ingest_lock:
        with db.connect() as conn:
            outcome = pipeline.ingest_file(conn, path, store_dir=store_dir)
        print(f"  inbox: {outcome.name} -> {outcome.status}")
        if outcome.status == "parsed":
            with db.connect() as conn:
                rules.run_post_ingest(conn)


def _sweep_inbox(watch_dir: str, store_dir: str) -> int:
    """Ingest PDFs already present in the inbox at startup (idempotent on
    file_hash). Returns how many parsed."""
    parsed = 0
    with db.connect() as conn:
        for path in _iter_pdfs(watch_dir):
            outcome = pipeline.ingest_file(conn, path, store_dir=store_dir)
            print(f"  inbox: {outcome.name} -> {outcome.status}")
            if outcome.status == "parsed":
                parsed += 1
    return parsed


def _process_pending_once(store_dir: str) -> int:
    """Process documents.parse_status='pending' once. Returns the count
    processed (so the caller knows whether to run the post-ingest rewrite)."""
    processed = 0
    with db.connect() as conn:
        pending = db.fetch_pending_documents(conn)
        for doc in pending:
            path = doc.get("stored_path") or doc.get("original_path")
            if not path or not os.path.exists(path):
                db.update_document_status(
                    conn, doc["id"], parse_status="failed",
                    error_reason="stored file not found",
                )
                conn.commit()
                continue
            extracted = extract_mod.extract(path)
            try:
                pipeline.process_extracted(
                    conn, extracted, source_path=path, store_dir=store_dir,
                    document_id=doc["id"],
                )
                conn.commit()
            except Exception as exc:  # noqa: BLE001
                conn.rollback()
                db.update_document_status(
                    conn, doc["id"], parse_status="failed",
                    error_reason=f"ingest error: {exc}",
                )
                conn.commit()
            processed += 1
            print(f"  processed document #{doc['id']} ({doc['original_name']})")
    return processed


def cmd_run_worker(args: argparse.Namespace) -> int:
    registry.load_parsers()
    store_dir = os.environ.get("PDF_STORE_PATH", DEFAULT_STORE)
    watch_dir = os.environ.get("WATCH_DIR", DEFAULT_WATCH_DIR)
    interval = args.interval
    os.makedirs(watch_dir, exist_ok=True)
    print(
        f"Worker loop started (interval={interval}s). Watching "
        f"documents.parse_status='pending' and the inbox {watch_dir}."
    )

    # Ingest anything already sitting in the inbox, then settle the table.
    try:
        if _sweep_inbox(watch_dir, store_dir) > 0:
            _run_post_ingest_locked()
    except Exception as exc:  # noqa: BLE001 - never abort startup on a bad file
        print(f"inbox sweep error: {exc}", file=sys.stderr)

    observer = None
    if not args.once:
        from watchdog.events import FileSystemEventHandler

        class _Handler(FileSystemEventHandler):
            def on_created(self, event):
                if event.is_directory or not str(event.src_path).lower().endswith(".pdf"):
                    return
                time.sleep(1)  # let the file finish copying
                try:
                    _ingest_inbox_file(event.src_path, store_dir)
                except Exception as exc:  # noqa: BLE001 - keep the watcher alive
                    print(f"inbox watch error: {exc}", file=sys.stderr)

        observer = _make_observer()
        observer.schedule(_Handler(), watch_dir, recursive=False)
        observer.start()

    try:
        while True:
            try:
                if _process_pending_once(store_dir) > 0:
                    _run_post_ingest_locked()
            except Exception as exc:  # noqa: BLE001 - keep the loop alive
                print(f"worker loop error: {exc}", file=sys.stderr)
            if args.once:
                return 0
            time.sleep(interval)
    finally:
        if observer is not None:
            observer.stop()
            observer.join()


def cmd_watch(args: argparse.Namespace) -> int:
    registry.load_parsers()
    store_dir = args.store or DEFAULT_STORE
    watch_dir = args.dir
    os.makedirs(watch_dir, exist_ok=True)

    from watchdog.events import FileSystemEventHandler

    observer = _make_observer()

    class _Handler(FileSystemEventHandler):
        def on_created(self, event):
            if event.is_directory or not str(event.src_path).lower().endswith(".pdf"):
                return
            time.sleep(1)  # let the file finish copying
            # Same auto post-processing as every other ingest path.
            _ingest_inbox_file(event.src_path, store_dir)

    observer.schedule(_Handler(), watch_dir, recursive=False)
    observer.start()
    print(f"Watching {watch_dir} for new PDFs (Ctrl-C to stop).")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        observer.stop()
    observer.join()
    return 0


def cmd_delete_data(args: argparse.Namespace) -> int:
    with db.connect() as conn:
        counts = db.delete_document_data(conn, args.document_id)
        conn.commit()
    print(f"Deleted for document #{args.document_id}: {counts}")
    return 0


def cmd_reimport(args: argparse.Namespace) -> int:
    registry.load_parsers()
    store_dir = args.store or DEFAULT_STORE
    with db.connect() as conn:
        doc = db.get_document(conn, args.document_id)
        if doc is None:
            print(f"No document #{args.document_id}", file=sys.stderr)
            return 1
        path = doc.get("stored_path") or doc.get("original_path")
        if not path or not os.path.exists(path):
            print(f"Stored file not found for document #{args.document_id}: {path}", file=sys.stderr)
            return 1
        counts = db.delete_document_data(conn, args.document_id)
        extracted = extract_mod.extract(path)
        pipeline.process_extracted(
            conn, extracted, source_path=path, store_dir=store_dir,
            document_id=args.document_id,
        )
        conn.commit()
    print(f"Re-imported document #{args.document_id} (removed {counts}, re-parsed).")
    return 0


def cmd_match_transfers(args: argparse.Namespace) -> int:
    with db.connect() as conn:
        summary = transfers.match_transfers(
            conn,
            day_window=args.day_window,
            fx_tolerance=args.fx_tolerance,
            dry_run=args.dry_run,
        )
    mode = "dry-run (no changes written)" if summary["dry_run"] else "applied"
    print(
        f"match-transfers {mode}: {summary['pairs']} pairs "
        f"({summary['legs']} legs), reset {summary['reset']} prior match rows, "
        f"skipped {summary['skipped_manual']} manual rows."
    )
    return 0


def _reclassify(conn, *, dry_run: bool) -> dict:
    """Re-derive txn_type/merchant/fx/is_transfer on existing rows from the
    description, direction and account type, never touching amount/direction/
    balance and never touching rows a user set by hand (transfer_source manual)."""
    updated = 0
    scanned = 0
    with conn.cursor() as read_cur:
        read_cur.execute(
            """
            SELECT t.id, t.description, t.direction, a.type, t.transfer_source,
                   t.is_transfer, t.txn_type, t.merchant, t.merchant_location,
                   t.original_currency, t.original_amount_cents, t.fx_rate
            FROM transactions t
            JOIN accounts a ON a.id = t.account_id
            WHERE t.transfer_source IS NULL OR t.transfer_source = 'match'
            ORDER BY t.id ASC
            """
        )
        rows = read_cur.fetchall()

    with conn.cursor() as write_cur:
        for row in rows:
            (tid, description, direction, acc_type, transfer_source, is_transfer,
             txn_type, merchant, merchant_location, orig_cur, orig_amount, fx_rate) = row
            scanned += 1
            upper = (description or "").upper()
            new_type = enrich.classify_txn_type(upper, direction, acc_type)
            new_merchant, new_location = enrich.extract_merchant(description or "")
            new_cur, new_amount, new_rate = enrich._extract_fx(upper)
            derived_transfer = enrich._is_own_transfer(new_type)
            # Preserve a matcher-set pairing; otherwise follow the derivation.
            new_transfer = True if transfer_source == "match" else derived_transfer

            new_values = (
                new_type, new_merchant, new_location,
                new_cur, new_amount, new_rate, new_transfer,
            )
            old_values = (
                txn_type, merchant, merchant_location,
                orig_cur, orig_amount, fx_rate, is_transfer,
            )
            if new_values == old_values:
                continue
            updated += 1
            if dry_run:
                continue
            write_cur.execute(
                """
                UPDATE transactions
                   SET txn_type = %s, merchant = %s, merchant_location = %s,
                       original_currency = %s, original_amount_cents = %s,
                       fx_rate = %s, is_transfer = %s
                 WHERE id = %s
                """,
                (new_type, new_merchant, new_location, new_cur, new_amount,
                 new_rate, new_transfer, tid),
            )
    if not dry_run:
        conn.commit()
    return {"scanned": scanned, "updated": updated, "dry_run": dry_run}


def cmd_reclassify(args: argparse.Namespace) -> int:
    with db.connect() as conn:
        summary = _reclassify(conn, dry_run=args.dry_run)
    mode = "dry-run (no changes written)" if summary["dry_run"] else "applied"
    print(
        f"reclassify {mode}: scanned {summary['scanned']} rows, "
        f"{summary['updated']} would change / changed."
    )
    return 0


def cmd_apply_rules(args: argparse.Namespace) -> int:
    with db.connect() as conn:
        summary = rules.apply_category_rules(conn, dry_run=args.dry_run)
    mode = "dry-run (no changes written)" if args.dry_run else "applied"
    print(
        f"apply-rules {mode}: {summary['categorized']} categorized, "
        f"{summary['marked_transfer']} marked transfer."
    )
    return 0


def cmd_accuracy_report(args: argparse.Namespace) -> int:
    out_dir = os.path.dirname(os.path.abspath(args.out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with db.connect() as conn:
        path = report_accuracy.write_report(conn, args.baseline, args.out)
    print(f"Accuracy report written to {path}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="finance-ingest", description=__doc__)
    sub = parser.add_subparsers(dest="command")

    p_ingest = sub.add_parser("ingest-folder", help="bulk import a folder of PDFs")
    p_ingest.add_argument("path")
    p_ingest.add_argument("--store", help="PDF store dir (default PDF_STORE_PATH)")
    p_ingest.add_argument("--report", help="import report path (default docs/import-report.md)")
    p_ingest.set_defaults(func=cmd_ingest_folder)

    p_watch = sub.add_parser("watch", help="watch an inbox folder")
    p_watch.add_argument("dir")
    p_watch.add_argument("--store")
    p_watch.set_defaults(func=cmd_watch)

    p_worker = sub.add_parser("run-worker", help="process pending documents in a loop")
    p_worker.add_argument("--interval", type=int, default=10)
    p_worker.add_argument("--once", action="store_true", help="run one pass and exit")
    p_worker.set_defaults(func=cmd_run_worker)

    p_del = sub.add_parser("delete-data", help="delete a document's derived rows")
    p_del.add_argument("document_id", type=int)
    p_del.set_defaults(func=cmd_delete_data)

    p_re = sub.add_parser("reimport", help="delete + re-parse one document")
    p_re.add_argument("document_id", type=int)
    p_re.add_argument("--store")
    p_re.set_defaults(func=cmd_reimport)

    p_match = sub.add_parser(
        "match-transfers",
        help="pair own-account transfer legs (re-runnable, idempotent)",
    )
    p_match.add_argument("--day-window", type=int, default=4,
                         help="max days between the two legs (default 4)")
    p_match.add_argument("--fx-tolerance", type=float, default=0.03,
                         help="CAD tolerance for cross-currency legs (default 0.03 = 3%%)")
    p_match.add_argument("--dry-run", action="store_true",
                         help="compute and print counts without writing")
    p_match.set_defaults(func=cmd_match_transfers)

    p_reclass = sub.add_parser(
        "reclassify",
        help="re-derive txn_type/merchant/fx/is_transfer on existing rows (never touches manual)",
    )
    p_reclass.add_argument("--dry-run", action="store_true",
                           help="count changes without writing")
    p_reclass.set_defaults(func=cmd_reclassify)

    p_apply = sub.add_parser(
        "apply-rules",
        help="apply the category rules to every non-manual transaction "
             "(identical to POST /rules/apply; re-runnable, respects manual rows)",
    )
    p_apply.add_argument("--dry-run", action="store_true",
                         help="compute and print counts without writing")
    p_apply.set_defaults(func=cmd_apply_rules)

    p_report = sub.add_parser(
        "accuracy-report",
        help="write the masked before/after accuracy report",
    )
    p_report.add_argument("--baseline", required=True, help="baseline JSON path")
    p_report.add_argument("--out", required=True, help="output markdown path")
    p_report.set_defaults(func=cmd_accuracy_report)

    return parser


def main(argv=None) -> None:
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "command", None):
        # Default (compose worker CMD): run the job loop.
        args = parser.parse_args(["run-worker"])
    sys.exit(args.func(args))

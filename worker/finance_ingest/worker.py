"""Long-running worker loop consumed by the compose ``worker`` service.

The job loop itself lives in ``cli.cmd_run_worker`` (so it shares the ingestion
pipeline with the bulk/watch entry points); this module is the named handle the
compose service and ``python -m finance_ingest`` resolve to.
"""

from __future__ import annotations

from .cli import build_parser


def run() -> None:
    args = build_parser().parse_args(["run-worker"])
    args.func(args)

"""Per-institution parsers.

Each institution parser lives in its own module in this package and registers
itself at import time with ``finance_ingest.registry.register`` (see base.py for
the ``Parser`` protocol). The registry's ``load_parsers()`` imports every module
here so the parsers become discoverable. This package ships the parser interface
and the no-op fallback only; the deterministic parsers are added separately.
"""

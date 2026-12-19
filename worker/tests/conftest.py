"""Make the worker package and the tests package importable during pytest runs."""

import sys
from pathlib import Path

WORKER_ROOT = Path(__file__).resolve().parent.parent
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

FIXTURES = Path(__file__).resolve().parent / "fixtures"

import pytest

from finance_ingest import resolve


@pytest.fixture(autouse=True)
def _owner_markers():
    """Owner inference reads name markers from settings at runtime; the fixtures
    use generic synthetic names, so point the markers at those for the tests."""
    resolve.set_owner_markers(
        {
            "person_a": ["ALEX TESTER"],
            "person_b": ["JORDAN TESTER"],
            "corp": ["99887766 CANADA INC"],
        }
    )
    yield

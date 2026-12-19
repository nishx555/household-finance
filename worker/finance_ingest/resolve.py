"""Account resolution: owner inference and account lookup/creation.

Accounts are keyed by institution + product + account_last4. Owner is inferred
from the names printed on the statement; currency and the business flag come
from the statement content (USD for RBC Bank USA; the corporate entity marks a
business account).
"""

from __future__ import annotations

from typing import Iterable, Mapping, Optional

import psycopg

from . import db
from .models import OWNER_CORP, OWNER_JOINT, OWNER_PERSON_A, OWNER_PERSON_B, ParsedAccount

# Owner-name markers are user data, loaded from app_settings at runtime -- never
# hard-coded. Shape: {"person_a": [...], "person_b": [...], "corp": [...]} of
# case-insensitive substrings matched against the names printed on a statement.
# Empty by default so a fresh/public checkout infers no owner (returns unknown)
# until the user configures their own names in the settings.
OWNER_MARKERS_SETTING_KEY = "owner.name_markers"
_OWNER_MARKERS: dict[str, list[str]] = {"person_a": [], "person_b": [], "corp": []}


def set_owner_markers(markers: Mapping[str, Iterable[str]]) -> None:
    """Replace the in-process owner-name markers (used by ``infer_owner``)."""
    global _OWNER_MARKERS
    _OWNER_MARKERS = {
        "person_a": [str(s) for s in (markers.get("person_a") or [])],
        "person_b": [str(s) for s in (markers.get("person_b") or [])],
        "corp": [str(s) for s in (markers.get("corp") or [])],
    }


def load_owner_markers(conn: psycopg.Connection) -> None:
    """Load owner-name markers from app_settings. A missing key or any read
    error leaves the current markers unchanged, so ingestion never fails for a
    settings read."""
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT value FROM app_settings WHERE key = %s", (OWNER_MARKERS_SETTING_KEY,)
            )
            row = cur.fetchone()
    except Exception:  # noqa: BLE001 - settings are advisory; ingestion continues
        return
    if row and isinstance(row[0], dict):
        set_owner_markers(row[0])


def infer_owner(
    names: Iterable[str], markers: Optional[Mapping[str, Iterable[str]]] = None
) -> Optional[str]:
    """Infer the account owner from the names on a statement using the
    configured markers (a corp marker -> corp; both person markers -> joint;
    otherwise the single matching person). Returns None when no marker matches.
    """
    active = markers if markers is not None else _OWNER_MARKERS
    joined = " ".join(names).upper()
    if any(str(c).upper() in joined for c in (active.get("corp") or [])):
        return OWNER_CORP
    has_a = any(str(n).upper() in joined for n in (active.get("person_a") or []))
    has_b = any(str(n).upper() in joined for n in (active.get("person_b") or []))
    if has_a and has_b:
        return OWNER_JOINT
    if has_b:
        return OWNER_PERSON_B
    if has_a:
        return OWNER_PERSON_A
    return None


def resolve_account(
    conn: psycopg.Connection,
    institution_name: str,
    account: ParsedAccount,
) -> int:
    """Resolve (or create) the account row for a parsed account, returning its id."""
    institution_id = db.get_or_create_institution(conn, institution_name)
    return db.get_or_create_account(
        conn,
        institution_id=institution_id,
        type=account.type,
        owner=account.owner,
        product=account.product,
        currency=account.currency,
        is_business=account.is_business,
        account_last4=account.account_last4,
    )

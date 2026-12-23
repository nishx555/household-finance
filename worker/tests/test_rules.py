"""Pure-function tests for the category-rule matcher (no database).

Mirror of the matching semantics in ``packages/api/src/rules.ts`` ``matches``.
"""
from __future__ import annotations

from finance_ingest.rules import matches


def test_contains_is_case_insensitive_substring():
    assert matches("contains", "description", "LOBLAWS", "LOBLAWS #123 TORONTO", "loblaws")
    # case-insensitive both ways
    assert matches("contains", "description", "loblaws", "LOBLAWS #123 TORONTO", "loblaws")
    assert not matches("contains", "description", "metro", "LOBLAWS #123 TORONTO", "loblaws")


def test_merchant_field_reads_description_norm():
    # field='merchant' matches against description_norm, not the raw description.
    assert matches("contains", "merchant", "loblaws", "RAW NOISE 123", "loblaws store")
    assert not matches("contains", "merchant", "loblaws", "LOBLAWS #123 TORONTO", "some other norm")


def test_regex_is_case_insensitive():
    assert matches("regex", "description", r"bill payment .*(visa|mastercard)",
                   "BILL PAYMENT TO VISA 123", "bill payment to visa")
    assert not matches("regex", "description", r"bill payment .*(visa|mastercard)",
                       "GROCERY STORE", "grocery store")


def test_malformed_regex_never_matches():
    # An unbalanced group is a compile error; it must yield False, not raise.
    assert not matches("regex", "description", "(unclosed", "(unclosed literal", "x")

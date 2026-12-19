"""Privacy tests for the accuracy report's description masking (no DB)."""
from finance_ingest.report_accuracy import mask_description


def test_keeps_generic_banking_words():
    assert mask_description("TRANSFER SENT 000123") == "TRANSFER SENT"
    assert mask_description("TAX REFUND CANADA") == "TAX REFUND"
    assert mask_description("CREDIT MEMO 55") == "CREDIT MEMO"
    assert mask_description("ONLINE BANKING FOREIGN EXCHANGE") == "ONLINE BANKING FOREIGN"


def test_drops_merchant_and_person_names():
    # A person's name attached to a transfer collapses to the generic word only.
    assert mask_description("TRANSFER ZEESHAN") == "TRANSFER"
    # Pure merchant / place strings carry no generic word -> fully masked.
    assert mask_description("GUCCI MILAN") == "(merchant)"
    assert mask_description("WWW COSTCO 1234") == "(merchant)"
    assert mask_description("AVIVA GENERAL INSURANCE") == "INSURANCE"


def test_blank_and_digits_only():
    assert mask_description("") == "(blank)"
    assert mask_description(None) == "(blank)"
    assert mask_description("12345") == "(merchant)"

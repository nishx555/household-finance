-- =========================================================================
-- Recurring charges & subscriptions. User data for the Recurring page: the
-- detection runs live over transactions (overview_class = 'spending' debits
-- from v_txn_facts) and the utility / Rogers bills already shown on the Bills
-- page, so only the user's decision for each detected item is stored here.
-- recurring_items is keyed by the normalised merchant key the detector derives
-- (runtime-only, never seeded with real names); `decision` records confirm /
-- ignore and `display_name` records a rename. Additive, forward-only; touches
-- no existing table, enum or view, and resets nothing.
-- =========================================================================
CREATE TYPE "recurring_decision" AS ENUM('confirmed', 'ignored');--> statement-breakpoint
CREATE TABLE "recurring_items" (
	"id" serial PRIMARY KEY NOT NULL,
	"merchant_key" text NOT NULL,
	"decision" "recurring_decision",
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_items_merchant_key_unique" UNIQUE("merchant_key")
);

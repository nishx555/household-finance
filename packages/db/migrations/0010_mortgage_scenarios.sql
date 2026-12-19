-- =========================================================================
-- Mortgage calculator saved scenarios (Track 2). A user-named scenario for the
-- Canadian mortgage calculator, storing the whole calculator input as a single
-- JSON blob so its shape can evolve without a migration. Scenarios can be
-- loaded side by side on the /mortgage page and compared. Additive,
-- forward-only; touches no existing table, enum or view and resets nothing. No
-- real balances, rates or payments are ever committed here — scenarios are
-- created at runtime in the user's private database.
-- =========================================================================
CREATE TABLE "mortgage_scenarios" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"input" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

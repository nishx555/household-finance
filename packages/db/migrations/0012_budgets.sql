-- =========================================================================
-- Monthly budgets. User data for the Budgets page: one row per budgeted
-- category plus at most one overall monthly budget (category_id NULL = the
-- whole living-expense total). amount_cents is the monthly limit in integer
-- cents; actual spend is read from v_txn_facts (overview_class = 'spending',
-- net CAD), the same classifier the Overview and Spending pages use. Two
-- partial unique indexes enforce one budget per category and a single overall
-- row (NULLs are distinct in a plain UNIQUE, so a partial index is needed).
-- Additive, forward-only; touches no existing table, enum or view, and resets
-- nothing.
-- =========================================================================
CREATE TABLE "budgets" (
	"id" serial PRIMARY KEY NOT NULL,
	"category_id" integer,
	"amount_cents" bigint NOT NULL,
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_category_key" ON "budgets" USING btree ("category_id") WHERE "category_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "budgets_overall_key" ON "budgets" USING btree ("category_id") WHERE "category_id" IS NULL;

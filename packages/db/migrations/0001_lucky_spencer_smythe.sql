CREATE TYPE "public"."txn_type" AS ENUM('purchase', 'payment', 'e_transfer', 'bill_payment', 'payroll', 'deposit', 'fee', 'interest', 'refund', 'cash_advance', 'transfer', 'dividend', 'contribution', 'withdrawal', 'other');--> statement-breakpoint
CREATE TABLE "holdings" (
	"id" serial PRIMARY KEY NOT NULL,
	"statement_id" integer NOT NULL,
	"account_id" integer NOT NULL,
	"symbol" text,
	"name" text,
	"units" numeric(24, 8),
	"price_cents" bigint,
	"book_value_cents" bigint,
	"market_value_cents" bigint,
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"asset_class" text,
	"as_of" date,
	"extra" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trips" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "page_count" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "statement_date" date;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "interest_charged_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "fees_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "credit_limit_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "available_credit_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "minimum_payment_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "payment_due_date" date;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "interest_rate" numeric(9, 5);--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "rewards_earned" numeric(16, 4);--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "rewards_balance" numeric(16, 4);--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "market_value_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "contributions_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "withdrawals_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "dividends_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "contribution_room_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "payment_amount_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "principal_paid_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "interest_paid_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "remaining_balance_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "usage_quantity" numeric(16, 3);--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "usage_unit" text;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "delivery_charges_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "commodity_charges_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "tax_cents" bigint;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "summary" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "statements" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "transaction_date" date;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "raw_text" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "page_number" integer;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "merchant" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "merchant_location" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "txn_type" "txn_type";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_currency" char(3);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_amount_cents" bigint;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "fx_rate" numeric(18, 8);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "occurrence_idx" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "trip_id" integer;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "is_big_ticket" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_statement_id_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."statements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "holdings" ADD CONSTRAINT "holdings_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "holdings_statement_id_idx" ON "holdings" USING btree ("statement_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "statements_account_id_idx" ON "statements" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "transactions_posted_date_idx" ON "transactions" USING btree ("posted_date");--> statement-breakpoint
CREATE INDEX "transactions_account_id_idx" ON "transactions" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "transactions_category_id_idx" ON "transactions" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "transactions_merchant_idx" ON "transactions" USING btree ("merchant");--> statement-breakpoint
CREATE INDEX "transactions_trip_id_idx" ON "transactions" USING btree ("trip_id");--> statement-breakpoint

-- =========================================================================
-- Rollup views for the Overview/reporting pages. Built once in the migration
-- so new pages are cheap. Money is reported in CAD cents (cad_amount_cents),
-- converting each native amount at the nearest fx_rate with as_of <= the
-- transaction's posted_date (falling back to the earliest known rate, else 1.0
-- for CAD) -- the same rule the API net-worth code uses. OWN-ACCOUNT TRANSFERS
-- AND CREDIT-CARD PAYMENTS (is_transfer = true) ARE EXCLUDED from both income
-- and spending so they are never double counted.
-- =========================================================================
CREATE VIEW "v_txn_facts" AS
SELECT
  t.id,
  t.account_id,
  a.institution_id,
  i.name AS institution,
  a.owner,
  a.is_business,
  a.type AS account_type,
  a.currency AS account_currency,
  t.posted_date,
  to_char(t.posted_date, 'YYYY-MM') AS month,
  (EXTRACT(YEAR FROM t.posted_date))::int AS year,
  t.amount_cents,
  ROUND(
    t.amount_cents * CASE
      WHEN t.currency = 'CAD' THEN 1
      ELSE COALESCE(
        (SELECT r.rate_to_cad FROM fx_rates r
          WHERE r.currency = t.currency AND r.as_of <= t.posted_date
          ORDER BY r.as_of DESC LIMIT 1),
        (SELECT r.rate_to_cad FROM fx_rates r
          WHERE r.currency = t.currency ORDER BY r.as_of ASC LIMIT 1),
        1)
    END
  )::bigint AS cad_amount_cents,
  t.direction,
  t.currency,
  t.original_currency,
  t.is_transfer,
  t.txn_type,
  t.merchant,
  t.description,
  t.trip_id,
  t.category_id,
  c.name AS category_name,
  c.kind AS category_kind,
  (t.direction = 'debit' AND t.is_transfer = false) AS is_spending,
  (t.direction = 'credit' AND t.is_transfer = false
    AND a.type IN ('chequing','savings','investment','tfsa','fhsa','rrsp','crypto')) AS is_income
FROM transactions t
JOIN accounts a ON a.id = t.account_id
JOIN institutions i ON i.id = a.institution_id
LEFT JOIN categories c ON c.id = t.category_id;--> statement-breakpoint

CREATE VIEW "v_monthly_summary" AS
SELECT
  month,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts
GROUP BY month;--> statement-breakpoint

CREATE VIEW "v_yearly_summary" AS
SELECT
  year,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts
GROUP BY year;--> statement-breakpoint

CREATE VIEW "v_alltime_summary" AS
SELECT
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts;--> statement-breakpoint

CREATE VIEW "v_monthly_by_category" AS
SELECT
  month,
  category_id,
  category_name,
  category_kind,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
GROUP BY month, category_id, category_name, category_kind;--> statement-breakpoint

CREATE VIEW "v_yearly_by_category" AS
SELECT
  year,
  category_id,
  category_name,
  category_kind,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
GROUP BY year, category_id, category_name, category_kind;--> statement-breakpoint

CREATE VIEW "v_monthly_by_account" AS
SELECT
  month,
  account_id,
  institution,
  account_type,
  owner,
  is_business,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents
FROM v_txn_facts
GROUP BY month, account_id, institution, account_type, owner, is_business;--> statement-breakpoint

CREATE VIEW "v_monthly_by_merchant" AS
SELECT
  month,
  COALESCE(merchant, description) AS merchant,
  COALESCE(SUM(cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COUNT(*) FILTER (WHERE is_spending) AS txn_count
FROM v_txn_facts
WHERE is_spending
GROUP BY month, COALESCE(merchant, description);--> statement-breakpoint

CREATE VIEW "v_income_by_source" AS
SELECT
  month,
  COALESCE(merchant, description) AS source,
  txn_type,
  COALESCE(SUM(cad_amount_cents), 0) AS income_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
WHERE is_income
GROUP BY month, COALESCE(merchant, description), txn_type;--> statement-breakpoint

CREATE VIEW "v_travel_monthly" AS
SELECT
  month,
  COALESCE(SUM(cad_amount_cents), 0) AS spending_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
WHERE is_spending
  AND (
    category_name = 'Travel'
    OR trip_id IS NOT NULL
    OR (original_currency IS NOT NULL AND original_currency <> account_currency)
  )
GROUP BY month;--> statement-breakpoint

CREATE VIEW "v_shopping_monthly" AS
SELECT
  month,
  category_name,
  COALESCE(SUM(cad_amount_cents), 0) AS spending_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
WHERE is_spending AND category_name IN ('Shopping', 'Electronics')
GROUP BY month, category_name;

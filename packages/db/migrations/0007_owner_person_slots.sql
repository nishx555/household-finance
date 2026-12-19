-- =========================================================================
-- Owner slots become generic. Additive, forward-only migration that preserves
-- meaning: the account_owner enum members 'legacy_a'/'legacy_b' are renamed to the
-- generic, user-labelled slots 'person_a'/'person_b' and every existing row in
-- accounts/account_aliases is remapped (legacy_a -> person_a, legacy_b -> person_b;
-- joint/corp/unknown unchanged). No real name is stored in the schema any more;
-- the human-readable label for each slot is user-configurable at runtime via
-- app_settings "owner.labels".
--
-- PostgreSQL will not let a value added by ALTER TYPE ... ADD VALUE be used in
-- the same transaction, and drizzle runs the whole migration set in one
-- transaction, so the rename is done by creating a fresh enum type and swapping
-- the columns over with a USING map (freshly CREATEd types are usable at once).
-- The owner column is referenced by v_txn_facts (and the views built on it), so
-- that view is dropped CASCADE and the full view set is recreated unchanged,
-- exactly as migration 0006 defined it.
-- =========================================================================
CREATE TYPE "account_owner_new" AS ENUM('person_a', 'person_b', 'joint', 'corp', 'unknown');--> statement-breakpoint
DROP VIEW IF EXISTS "v_txn_facts" CASCADE;--> statement-breakpoint
ALTER TABLE "accounts" ALTER COLUMN "owner" TYPE "account_owner_new" USING (
  CASE "owner"::text
    WHEN 'legacy_a' THEN 'person_a'
    WHEN 'legacy_b' THEN 'person_b'
    ELSE "owner"::text
  END::"account_owner_new"
);--> statement-breakpoint
ALTER TABLE "account_aliases" ALTER COLUMN "owner" TYPE "account_owner_new" USING (
  CASE "owner"::text
    WHEN 'legacy_a' THEN 'person_a'
    WHEN 'legacy_b' THEN 'person_b'
    ELSE "owner"::text
  END::"account_owner_new"
);--> statement-breakpoint
DROP TYPE "account_owner";--> statement-breakpoint
ALTER TYPE "account_owner_new" RENAME TO "account_owner";--> statement-breakpoint
CREATE VIEW "v_txn_facts" AS
SELECT
  f.id,
  f.account_id,
  f.institution_id,
  f.institution,
  f.owner,
  f.is_business,
  f.account_type,
  f.account_currency,
  f.posted_date,
  f.month,
  f.year,
  f.amount_cents,
  f.cad_amount_cents,
  f.direction,
  f.currency,
  f.original_currency,
  f.is_transfer,
  f.txn_type,
  f.merchant,
  f.description,
  f.trip_id,
  f.category_id,
  f.category_name,
  f.category_kind,
  f.overview_class,
  (f.overview_class IN ('salary','other_income')) AS is_income,
  (f.overview_class = 'spending') AS is_spending
FROM (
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
    -- overview_class: single source of truth. First match wins. All kind
    -- comparisons are ::text so no new enum literal is referenced here.
    CASE
      WHEN t.is_transfer = true THEN 'transfer'
      WHEN c.kind::text = 'ignore' THEN 'ignore'
      WHEN c.kind::text = 'transfer' THEN 'transfer'
      WHEN c.kind::text = 'fx' THEN 'fx'
      WHEN c.kind::text = 'debt' THEN 'debt'
      WHEN c.kind::text = 'oneoff' THEN 'oneoff'
      WHEN c.kind::text = 'investment' THEN 'investment'
      WHEN c.kind::text = 'income' THEN
        CASE
          WHEN t.txn_type::text = 'payroll' OR c.name = 'Salary/Payroll' THEN 'salary'
          ELSE 'other_income'
        END
      WHEN c.kind::text = 'spending' THEN 'spending'
      WHEN c.kind IS NULL AND a.type IN ('investment','tfsa','fhsa','rrsp','crypto') THEN 'investment'
      WHEN c.kind IS NULL AND t.direction = 'credit' AND a.type IN ('chequing','savings') THEN 'other_income'
      WHEN c.kind IS NULL AND t.direction = 'debit' THEN 'spending'
      ELSE 'ignore'
    END AS overview_class
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
  JOIN institutions i ON i.id = a.institution_id
  LEFT JOIN categories c ON c.id = t.category_id
) f;--> statement-breakpoint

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
GROUP BY month, category_name;--> statement-breakpoint

-- =========================================================================
-- Overview rollup. Same output columns as before; ov_income / ov_spending are
-- redefined in terms of overview_class so own-account transfers, card payments,
-- investment buys, GICs, FX conversions, debt payments and one-off purchases
-- are all excluded from Income and Spending.
-- =========================================================================
CREATE VIEW "v_overview_monthly" AS
SELECT
  f.month,
  f.year,
  f.is_business,
  f.currency,
  COALESCE(SUM(f.amount_cents) FILTER (WHERE f.ov_income), 0)::bigint AS income_native_cents,
  COALESCE(SUM(f.amount_cents) FILTER (WHERE f.ov_spending), 0)::bigint AS spending_native_cents,
  COALESCE(SUM(f.cad_amount_cents) FILTER (WHERE f.ov_income), 0)::bigint AS income_cad_cents,
  COALESCE(SUM(f.cad_amount_cents) FILTER (WHERE f.ov_spending), 0)::bigint AS spending_cad_cents,
  (COUNT(*) FILTER (WHERE f.ov_income))::int AS income_txn_count,
  (COUNT(*) FILTER (WHERE f.ov_spending))::int AS spending_txn_count
FROM (
  SELECT
    month,
    year,
    is_business,
    currency,
    amount_cents,
    cad_amount_cents,
    (overview_class IN ('salary','other_income')) AS ov_income,
    (overview_class = 'spending') AS ov_spending
  FROM v_txn_facts
) f
GROUP BY f.month, f.year, f.is_business, f.currency;--> statement-breakpoint

-- =========================================================================
-- Per-class monthly rollup: one row per (month, year, is_business, currency,
-- overview_class) so the Overview can show the full breakdown (salary,
-- other_income, spending, investment, debt, fx, oneoff, transfer, ignore).
-- native_cents is in the row's own currency; cad_cents is safe to sum across
-- currencies.
-- =========================================================================
CREATE VIEW "v_overview_class_monthly" AS
SELECT
  month,
  year,
  is_business,
  currency,
  overview_class,
  COALESCE(SUM(amount_cents), 0)::bigint AS native_cents,
  COALESCE(SUM(cad_amount_cents), 0)::bigint AS cad_cents,
  (COUNT(*))::int AS txn_count
FROM v_txn_facts
GROUP BY month, year, is_business, currency, overview_class;--> statement-breakpoint

-- =========================================================================
-- Per-account monthly flows (native cents). money_in / money_out include
-- everything so they reconcile against statement balances; spending / income
-- exclude transfers (via overview_class) so they match the Overview totals.
-- transfer_in / transfer_out expose the excluded movements.
-- =========================================================================
CREATE VIEW "v_account_monthly" AS
SELECT
  account_id,
  month,
  year,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit'), 0)::bigint AS money_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit'), 0)::bigint AS money_out_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE is_spending), 0)::bigint AS spending_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE is_income), 0)::bigint AS income_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit' AND is_transfer = true), 0)::bigint AS transfer_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit' AND is_transfer = true), 0)::bigint AS transfer_out_cents,
  (COUNT(*))::int AS txn_count
FROM v_txn_facts
GROUP BY account_id, month, year;

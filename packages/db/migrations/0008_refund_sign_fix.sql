-- =========================================================================
-- Refund / reversal sign fix. Additive, forward-only migration (no edits to
-- 0000-0007). Living expenses and income were summing EVERY row in a class
-- regardless of direction, so refund credits, installment-plan reversal
-- credits and payroll reversal debits were ADDED to the totals instead of
-- netted out. A Scotia SelectPay / CIBC Pace It enrolment (purchase debit +
-- reversal credit + 'INSTALLMENT ENROLLED' debit) therefore triple-counted.
--
-- The fix nets each row by the natural direction of its overview_class:
--   * spending class  -> debit is positive, credit (refund/reversal) negative
--   * income classes  -> credit is positive, debit (reversal) negative
--   * every other class (transfer, investment, debt, fx, oneoff, ignore) keeps
--     the previous behaviour: raw amount, both directions added, so the
--     transfer / investment / class totals are unchanged.
-- So spending = debits - credits per class and income nets its reversals; the
-- enrolled installment counts exactly once (+X - X + X = X).
--
-- v_txn_facts gains net_amount_cents / net_cad_amount_cents (the class-signed
-- amount). Dropping it CASCADE removes every dependent view; all are recreated
-- below, output columns unchanged, with the spending/income aggregates switched
-- to the net columns. v_account_monthly_balance is built on statements and is
-- never touched.
-- =========================================================================
DROP VIEW IF EXISTS "v_txn_facts" CASCADE;--> statement-breakpoint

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
  -- Class-signed amounts: positive in the natural direction of the class,
  -- negative for the reversal direction, so SUM over a class nets refunds and
  -- reversals. Non-spending/non-income classes keep the raw amount (both
  -- directions added) exactly as before.
  (CASE
    WHEN f.overview_class = 'spending' THEN
      (CASE WHEN f.direction = 'debit' THEN f.amount_cents ELSE -f.amount_cents END)
    WHEN f.overview_class IN ('salary','other_income') THEN
      (CASE WHEN f.direction = 'credit' THEN f.amount_cents ELSE -f.amount_cents END)
    ELSE f.amount_cents
  END)::bigint AS net_amount_cents,
  (CASE
    WHEN f.overview_class = 'spending' THEN
      (CASE WHEN f.direction = 'debit' THEN f.cad_amount_cents ELSE -f.cad_amount_cents END)
    WHEN f.overview_class IN ('salary','other_income') THEN
      (CASE WHEN f.direction = 'credit' THEN f.cad_amount_cents ELSE -f.cad_amount_cents END)
    ELSE f.cad_amount_cents
  END)::bigint AS net_cad_amount_cents,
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
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts
GROUP BY month;--> statement-breakpoint

CREATE VIEW "v_yearly_summary" AS
SELECT
  year,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts
GROUP BY year;--> statement-breakpoint

CREATE VIEW "v_alltime_summary" AS
SELECT
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0)
    - COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS savings_cents
FROM v_txn_facts;--> statement-breakpoint

CREATE VIEW "v_monthly_by_category" AS
SELECT
  month,
  category_id,
  category_name,
  category_kind,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
GROUP BY month, category_id, category_name, category_kind;--> statement-breakpoint

CREATE VIEW "v_yearly_by_category" AS
SELECT
  year,
  category_id,
  category_name,
  category_kind,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents,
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
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_income), 0) AS income_cents
FROM v_txn_facts
GROUP BY month, account_id, institution, account_type, owner, is_business;--> statement-breakpoint

CREATE VIEW "v_monthly_by_merchant" AS
SELECT
  month,
  COALESCE(merchant, description) AS merchant,
  COALESCE(SUM(net_cad_amount_cents) FILTER (WHERE is_spending), 0) AS spending_cents,
  COUNT(*) FILTER (WHERE is_spending) AS txn_count
FROM v_txn_facts
WHERE is_spending
GROUP BY month, COALESCE(merchant, description);--> statement-breakpoint

CREATE VIEW "v_income_by_source" AS
SELECT
  month,
  COALESCE(merchant, description) AS source,
  txn_type,
  COALESCE(SUM(net_cad_amount_cents), 0) AS income_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
WHERE is_income
GROUP BY month, COALESCE(merchant, description), txn_type;--> statement-breakpoint

CREATE VIEW "v_travel_monthly" AS
SELECT
  month,
  COALESCE(SUM(net_cad_amount_cents), 0) AS spending_cents,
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
  COALESCE(SUM(net_cad_amount_cents), 0) AS spending_cents,
  COUNT(*) AS txn_count
FROM v_txn_facts
WHERE is_spending AND category_name IN ('Shopping', 'Electronics')
GROUP BY month, category_name;--> statement-breakpoint

-- =========================================================================
-- Overview rollup. Same output columns as before; the spending/income sums use
-- the class-signed net columns so refunds and reversals are subtracted.
-- =========================================================================
CREATE VIEW "v_overview_monthly" AS
SELECT
  f.month,
  f.year,
  f.is_business,
  f.currency,
  COALESCE(SUM(f.net_amount_cents) FILTER (WHERE f.ov_income), 0)::bigint AS income_native_cents,
  COALESCE(SUM(f.net_amount_cents) FILTER (WHERE f.ov_spending), 0)::bigint AS spending_native_cents,
  COALESCE(SUM(f.net_cad_amount_cents) FILTER (WHERE f.ov_income), 0)::bigint AS income_cad_cents,
  COALESCE(SUM(f.net_cad_amount_cents) FILTER (WHERE f.ov_spending), 0)::bigint AS spending_cad_cents,
  (COUNT(*) FILTER (WHERE f.ov_income))::int AS income_txn_count,
  (COUNT(*) FILTER (WHERE f.ov_spending))::int AS spending_txn_count
FROM (
  SELECT
    month,
    year,
    is_business,
    currency,
    net_amount_cents,
    net_cad_amount_cents,
    (overview_class IN ('salary','other_income')) AS ov_income,
    (overview_class = 'spending') AS ov_spending
  FROM v_txn_facts
) f
GROUP BY f.month, f.year, f.is_business, f.currency;--> statement-breakpoint

-- =========================================================================
-- Per-class monthly rollup. native_cents / cad_cents use the class-signed net
-- amounts, so the spending and income classes net their reversals while the
-- transfer / investment / debt / fx / oneoff / ignore classes keep summing
-- both directions exactly as before.
-- =========================================================================
CREATE VIEW "v_overview_class_monthly" AS
SELECT
  month,
  year,
  is_business,
  currency,
  overview_class,
  COALESCE(SUM(net_amount_cents), 0)::bigint AS native_cents,
  COALESCE(SUM(net_cad_amount_cents), 0)::bigint AS cad_cents,
  (COUNT(*))::int AS txn_count
FROM v_txn_facts
GROUP BY month, year, is_business, currency, overview_class;--> statement-breakpoint

-- =========================================================================
-- Per-account monthly flows (native cents). money_in / money_out stay raw by
-- direction so they reconcile against statement balances; spending / income
-- use the class-signed net amounts so they match the Overview totals.
-- =========================================================================
CREATE VIEW "v_account_monthly" AS
SELECT
  account_id,
  month,
  year,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit'), 0)::bigint AS money_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit'), 0)::bigint AS money_out_cents,
  COALESCE(SUM(net_amount_cents) FILTER (WHERE is_spending), 0)::bigint AS spending_cents,
  COALESCE(SUM(net_amount_cents) FILTER (WHERE is_income), 0)::bigint AS income_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit' AND is_transfer = true), 0)::bigint AS transfer_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit' AND is_transfer = true), 0)::bigint AS transfer_out_cents,
  (COUNT(*))::int AS txn_count
FROM v_txn_facts
GROUP BY account_id, month, year;

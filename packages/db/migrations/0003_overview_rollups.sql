-- =========================================================================
-- Overview rollup view for the month-by-month / year-by-year Overview page.
-- Reports income, spending and savings (net) per month, split personal vs
-- business (accounts.is_business) and by currency, in BOTH native cents and
-- CAD cents. Builds on v_txn_facts (from the integration step), so own-account
-- transfers and credit-card payments -- which already carry is_transfer = true
-- -- are excluded from both income and spending and never double counted.
--
-- INCOME is a non-transfer credit landing in a depository account
-- (chequing/savings/investment/registered/crypto): salary/payroll deposits land
-- here and are additionally tagged by the Salary/Payroll category rules and
-- txn_type = 'payroll'. Anything a rule marks with a transfer- or ignore-kind
-- category is left out. SPENDING is a non-transfer debit whose category is not
-- an income/transfer/ignore kind.
--
-- The *_cad_cents columns use v_txn_facts.cad_amount_cents (each native amount
-- converted at the nearest fx_rate with as_of <= posted_date, CAD = 1.0), so
-- they are safe to sum across currencies. The *_native_cents columns are only
-- meaningful per currency.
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
    (is_transfer = false
      AND direction = 'credit'
      AND account_type IN ('chequing','savings','investment','tfsa','fhsa','rrsp','crypto')
      AND COALESCE(category_kind::text, 'income') NOT IN ('transfer','ignore')) AS ov_income,
    (is_transfer = false
      AND direction = 'debit'
      AND COALESCE(category_kind::text, 'spending') NOT IN ('income','transfer','ignore')) AS ov_spending
  FROM v_txn_facts
) f
GROUP BY f.month, f.year, f.is_business, f.currency;--> statement-breakpoint

-- =========================================================================
-- Per-account monthly flows (native cents, i.e. each account's own currency)
-- for the account charts view. money_in / money_out include EVERYTHING (own-
-- account transfers and credit-card payments included) so the figures reconcile
-- against statement balances; spending / income exclude transfers so they match
-- the Overview totals. transfer_in / transfer_out expose the excluded movements
-- (e.g. a credit-card payment lands in transfer_in on the card).
-- =========================================================================
CREATE VIEW "v_account_monthly" AS
SELECT
  account_id,
  month,
  year,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit'), 0)::bigint AS money_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit'), 0)::bigint AS money_out_cents,
  COALESCE(SUM(amount_cents) FILTER (
    WHERE direction = 'debit' AND is_transfer = false
      AND COALESCE(category_kind::text, 'spending') NOT IN ('income','transfer','ignore')
  ), 0)::bigint AS spending_cents,
  COALESCE(SUM(amount_cents) FILTER (
    WHERE direction = 'credit' AND is_transfer = false
      AND COALESCE(category_kind::text, 'income') NOT IN ('transfer','ignore')
  ), 0)::bigint AS income_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'credit' AND is_transfer = true), 0)::bigint AS transfer_in_cents,
  COALESCE(SUM(amount_cents) FILTER (WHERE direction = 'debit' AND is_transfer = true), 0)::bigint AS transfer_out_cents,
  (COUNT(*))::int AS txn_count
FROM v_txn_facts
GROUP BY account_id, month, year;--> statement-breakpoint

-- =========================================================================
-- Per-account end-of-month statement figures: the closing balance of the latest
-- statement whose period ends in that month, plus the investment figures where
-- the statement provides them (market value, contributions, withdrawals). Drives
-- the balance line / investment bars on the account charts.
-- =========================================================================
CREATE VIEW "v_account_monthly_balance" AS
SELECT DISTINCT ON (account_id, to_char(period_end, 'YYYY-MM'))
  account_id,
  to_char(period_end, 'YYYY-MM') AS month,
  closing_balance_cents AS balance_cents,
  market_value_cents,
  contributions_cents,
  withdrawals_cents
FROM statements
WHERE period_end IS NOT NULL
ORDER BY account_id, to_char(period_end, 'YYYY-MM'), period_end DESC, id DESC;

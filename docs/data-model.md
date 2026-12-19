# Data model: rich capture and reporting views

The ingestion worker stores as much as each statement provides, so new overview
pages can be built later without re-parsing or new migrations. Money is always
integer cents plus a 3-letter currency code.

## Rich-data columns (migration 0001)

Every parsed field that does not yet have a dedicated column goes into a
flexible `extra` **jsonb** bag so no data is dropped. `documents`, `statements`
and `transactions` each have one.

### transactions
- `transaction_date` — the purchase date, where the statement prints it
  separately from `posted_date` (the posting date).
- `raw_text`, `page_number` — the source statement line(s) and PDF page.
- `merchant`, `merchant_location` — parsed out of the description.
- `txn_type` (enum) — `purchase, payment, e_transfer, bill_payment, payroll,
  deposit, fee, interest, refund, cash_advance, transfer, dividend,
  contribution, withdrawal, other`.
- `original_currency`, `original_amount_cents`, `fx_rate` — for foreign-currency
  transactions (also flags travel candidates).
- `occurrence_idx` — disambiguates two otherwise-identical same-day
  transactions so both persist (part of the dedupe key).
- `trip_id` → `trips` — optional travel trip tag; `note`, `is_big_ticket` — for
  flagging/annotating large purchases.
- `extra` jsonb.

### statements
- Metadata: `statement_date`, `interest_charged_cents`, `fees_cents`.
- Credit card: `credit_limit_cents`, `available_credit_cents`,
  `minimum_payment_cents`, `payment_due_date`, `interest_rate`,
  `rewards_earned`, `rewards_balance`.
- Investment: `market_value_cents`, `contributions_cents`, `withdrawals_cents`,
  `dividends_cents`, `contribution_room_cents` (plus the `holdings` table).
- Mortgage/LOC: `payment_amount_cents`, `principal_paid_cents`,
  `interest_paid_cents`, `remaining_balance_cents`.
- Utility: `usage_quantity`, `usage_unit`, `delivery_charges_cents`,
  `commodity_charges_cents`, `tax_cents`.
- `summary` jsonb (parsed summary tables), `extra` jsonb.

### new tables
- `holdings` — one row per security per investment statement (symbol, name,
  units, price/book/market value cents, currency, asset class, `extra`).
- `trips` — named trips for tagging travel transactions.

### accounts / owner
- `account_owner` gained `unknown` (migration 0002) for statements with no
  recognizable owner name, so no document is dropped for lack of an owner.

## Idempotency and same-day duplicates

- File level: `documents.file_hash` (sha256) is UNIQUE — re-importing a file is
  a no-op.
- Row level: `transactions.dedupe_key` = sha256 of
  `account_id | posted_date | amount_cents | direction | description_norm |
  balance_after_cents | occurrence_idx`, inserted with
  `ON CONFLICT (dedupe_key) DO NOTHING`.
- Two genuinely identical same-day transactions get distinct `occurrence_idx`
  (0, 1, …) assigned deterministically in document order, so both persist **and**
  re-import stays idempotent.

See the README for the delete-and-re-import command used when a corrected parser
must replace a document's rows.

## Reporting views (migration 0001)

Built once in the migration so new pages are cheap. All money is reported in CAD
cents (`cad_amount_cents`), converting each native amount at the nearest
`fx_rates` row with `as_of <= posted_date` (the same rule the API net-worth code
uses). **Own-account transfers and credit-card payments (`is_transfer = true`)
are excluded from both income and spending**, so they are never double counted.
Income is counted only on asset accounts (chequing/savings/investment/tfsa/
fhsa/rrsp/crypto); spending is any non-transfer debit (so a card purchase counts,
while the chequing→card payment that settles it does not).

| View | Grain | Measures |
| --- | --- | --- |
| `v_txn_facts` | one row per transaction | enriched base (month, year, CAD cents, is_income, is_spending, merchant, category, …) |
| `v_monthly_summary` | month | income, spending, savings |
| `v_yearly_summary` | year | income, spending, savings |
| `v_alltime_summary` | all time | income, spending, savings |
| `v_monthly_by_category` | month × category | spending, income, txn count |
| `v_yearly_by_category` | year × category | spending, income, txn count |
| `v_monthly_by_account` | month × account | spending, income |
| `v_monthly_by_merchant` | month × merchant | spending, txn count |
| `v_income_by_source` | month × payer | income, txn count |
| `v_travel_monthly` | month | travel spending (Travel category, tagged trips, or foreign-currency) |
| `v_shopping_monthly` | month × (Shopping/Electronics) | spending, txn count |

## Categories and rules

`npm run db:seed` loads the category tree (leading with the user priorities:
Travel, Salary/Payroll, Other Income, Shopping, Electronics as a child of
Shopping, Subscriptions, Dividends) and editable starter `category_rules`
(airlines/hotels/car rental → Travel; electronics merchants → Electronics;
payroll/salary → Salary/Payroll; credit-card payments and own-account transfers
→ transfer, `sets_transfer`). Rules are applied (and re-applied) via the API
`POST /rules/apply`; a manual recategorization is never overwritten.

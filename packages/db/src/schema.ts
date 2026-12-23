// Drizzle schema for the finance app. This is the shared contract the Python
// ingestion worker and the TS API both build on.
//
// Money is ALWAYS stored as integer cents (bigint) plus a currency code; never
// floats. Idempotency rests on two unique columns: documents.file_hash (skips a
// re-imported file) and transactions.dedupe_key (INSERT ... ON CONFLICT DO
// NOTHING across overlapping statements).
import {
  bigint,
  boolean,
  char,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  pgView,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// A flexible, forward-compatible bag for any parsed field that does not yet have
// its own typed column. Lets the parsers keep *all* data they can extract
// without a new migration (see the rich-data capture design in README/docs).
type Extra = Record<string, unknown>;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------
export const accountType = pgEnum("account_type", [
  "chequing",
  "savings",
  "credit_card",
  "loc",
  "mortgage",
  "investment",
  "tfsa",
  "fhsa",
  "rrsp",
  "crypto",
  "utility",
]);

// Account owners are generic, user-labelled slots (person_a / person_b) plus the
// shared, corporate and unknown buckets. The human-readable label for each slot
// is user-configurable at runtime (app_settings "owner.labels"), so no real
// name is ever hard-coded. Migration 0007 renamed the original person slots.
export const accountOwner = pgEnum("account_owner", [
  "person_a",
  "person_b",
  "joint",
  "corp",
  "unknown",
]);

export const parseStatus = pgEnum("parse_status", [
  "pending",
  "parsed",
  "skipped",
  "needs_password",
  "failed",
]);

export const txnDirection = pgEnum("txn_direction", ["debit", "credit"]);

// What kind of movement a transaction represents, parsed from the statement
// where possible (purchase, the chequing->card payment, an e-transfer, a bill
// payment, payroll/deposit income, bank fees, interest, a refund, a cash
// advance, an own-account transfer, and the investment flows). "other" is the
// safe default when the type cannot be determined.
export const txnType = pgEnum("txn_type", [
  "purchase",
  "payment",
  "e_transfer",
  "bill_payment",
  "payroll",
  "deposit",
  "fee",
  "interest",
  "refund",
  "cash_advance",
  "transfer",
  "dividend",
  "contribution",
  "withdrawal",
  "other",
]);

export const categoryKind = pgEnum("category_kind", [
  "spending",
  "income",
  "transfer",
  "ignore",
  "investment",
  "debt",
  "fx",
  "oneoff",
]);

export const categorySource = pgEnum("category_source", ["rule", "manual"]);

// Who set transactions.is_transfer. NULL means nobody / ingest-derived and is
// overridable by automation; 'rule' and 'match' are automation-set and still
// overridable; 'manual' is user-set and never touched by automation.
export const transferSource = pgEnum("transfer_source", ["rule", "match", "manual"]);

export const ruleMatchType = pgEnum("rule_match_type", ["contains", "regex"]);

export const ruleField = pgEnum("rule_field", ["description", "merchant"]);

// A savings goal is solved one of two ways: the user fixes a target date and the
// app solves the required monthly contribution ("target_date"), or the user
// fixes a monthly contribution and the app solves the months/years to the goal
// ("contribution").
export const savingsGoalMode = pgEnum("savings_goal_mode", ["target_date", "contribution"]);

// A user's decision on a detected recurring charge / subscription (Recurring
// page). 'confirmed' keeps it, 'ignored' hides it; a row may also carry only a
// rename (display_name) with no decision.
export const recurringDecision = pgEnum("recurring_decision", ["confirmed", "ignored"]);

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------
export const institutions = pgTable("institutions", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// A user-named grouping of one or more raw accounts (e.g. a reissued credit
// card keeps one alias across several card numbers). User data; never reset by
// re-imports.
export const accountAliases = pgTable("account_aliases", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  owner: accountOwner("owner"),
  type: accountType("type"),
  isBusiness: boolean("is_business").notNull().default(false),
  color: text("color"),
  icon: text("icon"),
  sortOrder: integer("sort_order").notNull().default(0),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const accounts = pgTable("accounts", {
  id: serial("id").primaryKey(),
  institutionId: integer("institution_id")
    .notNull()
    .references(() => institutions.id),
  product: text("product"),
  type: accountType("type").notNull(),
  owner: accountOwner("owner").notNull(),
  currency: char("currency", { length: 3 }).notNull().default("CAD"),
  isBusiness: boolean("is_business").notNull().default(false),
  accountLast4: varchar("account_last4", { length: 4 }),
  externalId: text("external_id"),
  // User-given name for this single account (one-to-one naming). User data;
  // never reset by re-imports. When the account is linked to an alias the alias
  // name wins; otherwise this name is used, else the masked default label.
  displayName: text("display_name"),
  // Optional grouping: several accounts under one alias aggregate as one history.
  aliasId: integer("alias_id").references(() => accountAliases.id),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const documents = pgTable("documents", {
  id: serial("id").primaryKey(),
  fileHash: text("file_hash").notNull().unique(),
  originalPath: text("original_path").notNull(),
  originalName: text("original_name").notNull(),
  institutionId: integer("institution_id").references(() => institutions.id),
  accountId: integer("account_id").references(() => accounts.id),
  docType: text("doc_type"),
  periodStart: date("period_start"),
  periodEnd: date("period_end"),
  parseStatus: parseStatus("parse_status").notNull().default("pending"),
  errorReason: text("error_reason"),
  storedPath: text("stored_path"),
  pageCount: integer("page_count"),
  // Any other document-level fields the parser captured (raw summary blocks,
  // detection markers, etc.) without needing a new column.
  extra: jsonb("extra").$type<Extra>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const statements = pgTable(
  "statements",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => accounts.id),
    documentId: integer("document_id")
      .notNull()
      .references(() => documents.id),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    openingBalanceCents: bigint("opening_balance_cents", { mode: "number" }),
    closingBalanceCents: bigint("closing_balance_cents", { mode: "number" }),
    amountDueCents: bigint("amount_due_cents", { mode: "number" }),
    reconciled: boolean("reconciled").notNull().default(false),
    discrepancyCents: bigint("discrepancy_cents", { mode: "number" }).notNull().default(0),
    // Statement-level metadata (where the PDF prints it).
    statementDate: date("statement_date"),
    interestChargedCents: bigint("interest_charged_cents", { mode: "number" }),
    feesCents: bigint("fees_cents", { mode: "number" }),
    // Credit-card details.
    creditLimitCents: bigint("credit_limit_cents", { mode: "number" }),
    availableCreditCents: bigint("available_credit_cents", { mode: "number" }),
    minimumPaymentCents: bigint("minimum_payment_cents", { mode: "number" }),
    paymentDueDate: date("payment_due_date"),
    // Annual interest rate as printed (percent, e.g. 19.99).
    interestRate: numeric("interest_rate", { precision: 9, scale: 5 }),
    rewardsEarned: numeric("rewards_earned", { precision: 16, scale: 4 }),
    rewardsBalance: numeric("rewards_balance", { precision: 16, scale: 4 }),
    // Investment-statement figures.
    marketValueCents: bigint("market_value_cents", { mode: "number" }),
    contributionsCents: bigint("contributions_cents", { mode: "number" }),
    withdrawalsCents: bigint("withdrawals_cents", { mode: "number" }),
    dividendsCents: bigint("dividends_cents", { mode: "number" }),
    contributionRoomCents: bigint("contribution_room_cents", { mode: "number" }),
    // Mortgage / line-of-credit figures.
    paymentAmountCents: bigint("payment_amount_cents", { mode: "number" }),
    principalPaidCents: bigint("principal_paid_cents", { mode: "number" }),
    interestPaidCents: bigint("interest_paid_cents", { mode: "number" }),
    remainingBalanceCents: bigint("remaining_balance_cents", { mode: "number" }),
    // Utility-bill figures (usage + charge breakdown).
    usageQuantity: numeric("usage_quantity", { precision: 16, scale: 3 }),
    usageUnit: text("usage_unit"),
    deliveryChargesCents: bigint("delivery_charges_cents", { mode: "number" }),
    commodityChargesCents: bigint("commodity_charges_cents", { mode: "number" }),
    taxCents: bigint("tax_cents", { mode: "number" }),
    // Any parsed summary tables / other statement fields with no typed column.
    summary: jsonb("summary").$type<Extra>().notNull().default({}),
    extra: jsonb("extra").$type<Extra>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("statements_account_id_idx").on(table.accountId)],
);

// Investment holdings captured from Wealthsimple (and future brokerage)
// statements: one row per security per statement so a portfolio page can be
// built later without re-parsing.
export const holdings = pgTable(
  "holdings",
  {
    id: serial("id").primaryKey(),
    statementId: integer("statement_id")
      .notNull()
      .references(() => statements.id),
    accountId: integer("account_id")
      .notNull()
      .references(() => accounts.id),
    symbol: text("symbol"),
    name: text("name"),
    units: numeric("units", { precision: 24, scale: 8 }),
    priceCents: bigint("price_cents", { mode: "number" }),
    bookValueCents: bigint("book_value_cents", { mode: "number" }),
    marketValueCents: bigint("market_value_cents", { mode: "number" }),
    currency: char("currency", { length: 3 }).notNull().default("CAD"),
    assetClass: text("asset_class"),
    asOf: date("as_of"),
    extra: jsonb("extra").$type<Extra>().notNull().default({}),
  },
  (table) => [index("holdings_statement_id_idx").on(table.statementId)],
);

// Named trips for tagging travel transactions (user priority: travel). A
// transaction links to at most one trip via transactions.trip_id.
export const trips = pgTable("trips", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  startDate: date("start_date"),
  endDate: date("end_date"),
  note: text("note"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const categories = pgTable("categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  kind: categoryKind("kind").notNull(),
  parentId: integer("parent_id").references((): AnyPgColumn => categories.id),
});

export const transactions = pgTable(
  "transactions",
  {
    id: serial("id").primaryKey(),
    accountId: integer("account_id")
      .notNull()
      .references(() => accounts.id),
    statementId: integer("statement_id").references(() => statements.id),
    postedDate: date("posted_date").notNull(),
    description: text("description").notNull(),
    descriptionNorm: text("description_norm").notNull(),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    direction: txnDirection("direction").notNull(),
    balanceAfterCents: bigint("balance_after_cents", { mode: "number" }),
    currency: char("currency", { length: 3 }).notNull().default("CAD"),
    categoryId: integer("category_id").references(() => categories.id),
    categorySource: categorySource("category_source"),
    isTransfer: boolean("is_transfer").notNull().default(false),
    transferGroupId: text("transfer_group_id"),
    // Who set is_transfer (see transferSource enum). NULL = ingest-derived.
    transferSource: transferSource("transfer_source"),
    // --- Rich data capture: populated where the source statement provides it. ---
    // The posting date is posted_date (required). transaction_date is the date the
    // purchase/transaction actually occurred, where the statement prints both.
    transactionDate: date("transaction_date"),
    // The exact source line(s) this transaction was parsed from, and the PDF page.
    rawText: text("raw_text"),
    pageNumber: integer("page_number"),
    // Merchant name and location parsed out of the description, when identifiable.
    merchant: text("merchant"),
    merchantLocation: text("merchant_location"),
    txnType: txnType("txn_type"),
    // Foreign-currency transactions: the original amount/currency and the FX rate.
    originalCurrency: char("original_currency", { length: 3 }),
    originalAmountCents: bigint("original_amount_cents", { mode: "number" }),
    fxRate: numeric("fx_rate", { precision: 18, scale: 8 }),
    // Disambiguates two otherwise-identical same-day transactions so both persist
    // and re-import stays idempotent (part of the dedupe key).
    occurrenceIdx: integer("occurrence_idx").notNull().default(0),
    // Travel: optional trip tag; user notes / product name; big-ticket flag.
    tripId: integer("trip_id").references(() => trips.id),
    note: text("note"),
    isBigTicket: boolean("is_big_ticket").notNull().default(false),
    // Any other parsed per-transaction fields without a typed column.
    extra: jsonb("extra").$type<Extra>().notNull().default({}),
    dedupeKey: text("dedupe_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("transactions_posted_date_idx").on(table.postedDate),
    index("transactions_account_id_idx").on(table.accountId),
    index("transactions_category_id_idx").on(table.categoryId),
    index("transactions_merchant_idx").on(table.merchant),
    index("transactions_trip_id_idx").on(table.tripId),
  ],
);

// A user-named canonical payer that merges several raw payer strings seen on
// incoming credits into one named payer on the Income page (e.g. a company that
// deposits under several descriptions, or several numbered companies the user
// treats as one payer). User data; never reset by re-imports.
export const payerAliases = pgTable("payer_aliases", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// The raw/normalised payer strings merged into a payer alias. Each distinct
// payer string maps to at most one alias (UNIQUE), so the Income grouping can
// resolve a transaction's payer to its named alias.
export const payerAliasStrings = pgTable(
  "payer_alias_strings",
  {
    id: serial("id").primaryKey(),
    aliasId: integer("alias_id")
      .notNull()
      .references(() => payerAliases.id, { onDelete: "cascade" }),
    payerString: text("payer_string").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("payer_alias_strings_alias_id_idx").on(table.aliasId)],
);

// Saved Canadian mortgage calculator scenarios (Track 2). The whole calculator
// input (principal, rate, amortization, frequency, rate schedule, prepayments,
// privilege limits) is stored as a single JSON blob so the scenario shape can
// evolve without a migration; two scenarios can be loaded side by side and
// compared on the /mortgage page. User data; never reset by re-imports and
// never seeded with real figures.
export const mortgageScenarios = pgTable("mortgage_scenarios", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  input: jsonb("input").$type<Extra>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// A user-defined savings goal (Savings page). Money is integer cents; the
// expected annual return is stored as integer basis points (e.g. 525 = 5.25%)
// so no float is persisted. start_month is "YYYY-MM"; when null the API defaults
// it to the current month. One of target_date / monthly_contribution_cents is
// set depending on `mode`. User data; never reset by re-imports.
export const savingsGoals = pgTable("savings_goals", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  targetAmountCents: bigint("target_amount_cents", { mode: "number" }).notNull(),
  // Manually-entered current amount saved. When the goal is linked to accounts
  // the API resolves the current amount from their balances instead.
  currentAmountCents: bigint("current_amount_cents", { mode: "number" }).notNull().default(0),
  mode: savingsGoalMode("mode").notNull(),
  // Set when mode = 'target_date': the date the user wants to reach the goal.
  targetDate: date("target_date"),
  // Set when mode = 'contribution': the fixed monthly contribution.
  monthlyContributionCents: bigint("monthly_contribution_cents", { mode: "number" }),
  // Expected annual return in basis points (integer); 0 = no growth.
  expectedReturnBps: integer("expected_return_bps").notNull().default(0),
  startMonth: char("start_month", { length: 7 }),
  currency: char("currency", { length: 3 }).notNull().default("CAD"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// Links a savings goal to one or more of the user's accounts, so the goal's
// current amount and progress can be read from actual balances (e.g. a TFSA /
// FHSA / savings account). Each (goal, account) pair is unique.
export const savingsGoalAccounts = pgTable(
  "savings_goal_accounts",
  {
    id: serial("id").primaryKey(),
    goalId: integer("goal_id")
      .notNull()
      .references(() => savingsGoals.id, { onDelete: "cascade" }),
    accountId: integer("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    unique("savings_goal_accounts_goal_account_key").on(table.goalId, table.accountId),
    index("savings_goal_accounts_goal_id_idx").on(table.goalId),
  ],
);

// Monthly budgets (Budgets page). One row per budgeted category plus at most one
// overall monthly budget (category_id NULL = the whole living-expense total).
// amount_cents is the monthly limit in integer cents; spend is measured against
// v_txn_facts living expenses (overview_class = 'spending', net CAD). The two
// partial unique indexes enforce one budget per category and a single overall
// row. User data; never reset by re-imports and never seeded with real figures.
export const budgets = pgTable(
  "budgets",
  {
    id: serial("id").primaryKey(),
    categoryId: integer("category_id").references(() => categories.id, { onDelete: "cascade" }),
    amountCents: bigint("amount_cents", { mode: "number" }).notNull(),
    currency: char("currency", { length: 3 }).notNull().default("CAD"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("budgets_category_key")
      .on(table.categoryId)
      .where(sql`${table.categoryId} IS NOT NULL`),
    uniqueIndex("budgets_overall_key")
      .on(table.categoryId)
      .where(sql`${table.categoryId} IS NULL`),
  ],
);

// The user's confirm / ignore / rename decision for one detected recurring
// charge, keyed by its normalised merchant key (the detection runs live over
// transactions and bills; only the decisions are stored). merchant_key is
// runtime-derived from the user's own data — never seeded. User data; never
// reset by re-imports.
export const recurringItems = pgTable("recurring_items", {
  id: serial("id").primaryKey(),
  merchantKey: text("merchant_key").notNull().unique(),
  // null = detected but neither confirmed nor ignored (a rename-only row).
  decision: recurringDecision("decision"),
  displayName: text("display_name"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const categoryRules = pgTable("category_rules", {
  id: serial("id").primaryKey(),
  matchType: ruleMatchType("match_type").notNull(),
  field: ruleField("field").notNull(),
  pattern: text("pattern").notNull(),
  accountId: integer("account_id").references(() => accounts.id),
  priority: integer("priority").notNull().default(0),
  categoryId: integer("category_id")
    .notNull()
    .references(() => categories.id),
  setsTransfer: boolean("sets_transfer").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const fxRates = pgTable(
  "fx_rates",
  {
    id: serial("id").primaryKey(),
    currency: char("currency", { length: 3 }).notNull(),
    asOf: date("as_of").notNull(),
    rateToCad: numeric("rate_to_cad", { precision: 18, scale: 8 }).notNull(),
  },
  (table) => [unique("fx_rates_currency_as_of_key").on(table.currency, table.asOf)],
);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  totpSecret: text("totp_secret"),
  totpEnabled: boolean("totp_enabled").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => users.id),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Generic key/value app settings. Fixed key `household.name_patterns` holds
// `{ "patterns": ["<substr>", ...] }` — case-insensitive substrings matched
// against a transaction description to recognise the household's own names on
// e-transfers / funds transfers. Seeded empty; populated at runtime via the API
// so no real names are ever committed.
export const appSettings = pgTable("app_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Extra>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ---------------------------------------------------------------------------
// Reporting views (defined in SQL migrations; declared here with .existing() so
// the API can select from them with the typed query builder). v_txn_facts and
// the summary/category/account/merchant views land in migration 0001; the
// Overview and account-chart rollups below land in migration 0003.
// ---------------------------------------------------------------------------

// Income / spending / savings per month, split personal vs business and by
// currency, in native and CAD cents. Own-account transfers are excluded.
export const vOverviewMonthly = pgView("v_overview_monthly", {
  month: text("month").notNull(),
  year: integer("year").notNull(),
  isBusiness: boolean("is_business").notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  incomeNativeCents: bigint("income_native_cents", { mode: "number" }).notNull(),
  spendingNativeCents: bigint("spending_native_cents", { mode: "number" }).notNull(),
  incomeCadCents: bigint("income_cad_cents", { mode: "number" }).notNull(),
  spendingCadCents: bigint("spending_cad_cents", { mode: "number" }).notNull(),
  incomeTxnCount: integer("income_txn_count").notNull(),
  spendingTxnCount: integer("spending_txn_count").notNull(),
}).existing();

// Per-class monthly rollup: one row per (month, year, is_business, currency,
// overview_class) in native and CAD cents, for the full Overview breakdown.
export const vOverviewClassMonthly = pgView("v_overview_class_monthly", {
  month: text("month").notNull(),
  year: integer("year").notNull(),
  isBusiness: boolean("is_business").notNull(),
  currency: char("currency", { length: 3 }).notNull(),
  overviewClass: text("overview_class").notNull(),
  nativeCents: bigint("native_cents", { mode: "number" }).notNull(),
  cadCents: bigint("cad_cents", { mode: "number" }).notNull(),
  txnCount: integer("txn_count").notNull(),
}).existing();

// Per-account monthly flows in the account's native currency.
export const vAccountMonthly = pgView("v_account_monthly", {
  accountId: integer("account_id").notNull(),
  month: text("month").notNull(),
  year: integer("year").notNull(),
  moneyInCents: bigint("money_in_cents", { mode: "number" }).notNull(),
  moneyOutCents: bigint("money_out_cents", { mode: "number" }).notNull(),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  incomeCents: bigint("income_cents", { mode: "number" }).notNull(),
  transferInCents: bigint("transfer_in_cents", { mode: "number" }).notNull(),
  transferOutCents: bigint("transfer_out_cents", { mode: "number" }).notNull(),
  txnCount: integer("txn_count").notNull(),
}).existing();

// Per-account end-of-month statement figures (balance + investment figures).
export const vAccountMonthlyBalance = pgView("v_account_monthly_balance", {
  accountId: integer("account_id").notNull(),
  month: text("month").notNull(),
  balanceCents: bigint("balance_cents", { mode: "number" }),
  marketValueCents: bigint("market_value_cents", { mode: "number" }),
  contributionsCents: bigint("contributions_cents", { mode: "number" }),
  withdrawalsCents: bigint("withdrawals_cents", { mode: "number" }),
}).existing();

// --- Views from migration 0001 (Bills / reporting page) -------------------
// Income per month grouped by source (merchant/payer) and txn type.
export const vIncomeBySource = pgView("v_income_by_source", {
  month: text("month").notNull(),
  source: text("source"),
  txnType: text("txn_type"),
  incomeCents: bigint("income_cents", { mode: "number" }).notNull(),
  txnCount: bigint("txn_count", { mode: "number" }).notNull(),
}).existing();

// Spending + income per month grouped by category (own-account transfers out).
export const vMonthlyByCategory = pgView("v_monthly_by_category", {
  month: text("month").notNull(),
  categoryId: integer("category_id"),
  categoryName: text("category_name"),
  categoryKind: text("category_kind"),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  incomeCents: bigint("income_cents", { mode: "number" }).notNull(),
  txnCount: bigint("txn_count", { mode: "number" }).notNull(),
}).existing();

// Travel spending per month (category Travel, trips, or foreign-currency spend).
export const vTravelMonthly = pgView("v_travel_monthly", {
  month: text("month").notNull(),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  txnCount: bigint("txn_count", { mode: "number" }).notNull(),
}).existing();

// Shopping / Electronics spending per month.
export const vShoppingMonthly = pgView("v_shopping_monthly", {
  month: text("month").notNull(),
  categoryName: text("category_name"),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  txnCount: bigint("txn_count", { mode: "number" }).notNull(),
}).existing();

// Spending per month grouped by merchant (for recurring-bill detection).
export const vMonthlyByMerchant = pgView("v_monthly_by_merchant", {
  month: text("month").notNull(),
  merchant: text("merchant"),
  spendingCents: bigint("spending_cents", { mode: "number" }).notNull(),
  txnCount: bigint("txn_count", { mode: "number" }).notNull(),
}).existing();

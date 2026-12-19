// Shared API response types. These mirror the Drizzle schema in packages/db and
// the read endpoints described in FEAT-004. The API is built concurrently; the
// typed client in lib/api.ts is the single place these shapes are consumed, so
// if the published contract differs only that file and this one need to change.

export type AccountType =
  | "chequing"
  | "savings"
  | "credit_card"
  | "loc"
  | "mortgage"
  | "investment"
  | "tfsa"
  | "fhsa"
  | "rrsp"
  | "crypto"
  | "utility";

export type AccountOwner = "person_a" | "person_b" | "joint" | "corp" | "unknown";

/** Human-readable label per owner slot; user-configurable (app_settings). */
export type OwnerLabels = Record<AccountOwner, string>;

export type ParseStatus = "pending" | "parsed" | "skipped" | "needs_password" | "failed";

export type TxnDirection = "debit" | "credit";

export type CategoryKind =
  "spending" | "income" | "transfer" | "ignore" | "investment" | "debt" | "fx" | "oneoff";

export type CategorySource = "rule" | "manual";

/** Who set `isTransfer`: a DB rule, the transfer matcher, or a manual edit. */
export type TransferSource = "rule" | "match" | "manual";

export interface SessionUser {
  id: number;
  email: string;
}

export interface Account {
  id: number;
  institution: string;
  product: string | null;
  type: AccountType;
  owner: AccountOwner;
  currency: string;
  isBusiness: boolean;
  /** Masked to the last 4 digits; never a full account number. */
  accountLast4: string | null;
  /** Latest statement closing balance in the account's native currency (cents). */
  balanceCents: number | null;
  /** Same balance converted to CAD via the fx table (cents). */
  balanceCadCents: number | null;
  /** ISO date of the balance above. */
  asOf: string | null;
  /** The account's own user-given name (one-to-one naming); null when unnamed. */
  displayName: string | null;
  aliasId: number | null;
  aliasName: string | null;
}

export interface NetWorthPoint {
  /** ISO date (statement period end). */
  date: string;
  netWorthCents: number;
  assetsCents: number;
  liabilitiesCents: number;
}

export interface Category {
  id: number;
  name: string;
  kind: CategoryKind;
}

export interface Transaction {
  id: number;
  accountId: number;
  accountLabel: string;
  institution: string;
  accountType: AccountType;
  owner: AccountOwner;
  isBusiness: boolean;
  accountProduct: string | null;
  accountLast4: string | null;
  accountDisplayName: string | null;
  postedDate: string;
  /** The date the purchase occurred, where the statement prints it (else null). */
  transactionDate: string | null;
  description: string;
  merchant: string | null;
  merchantLocation: string | null;
  amountCents: number;
  direction: TxnDirection;
  currency: string;
  originalCurrency: string | null;
  originalAmountCents: number | null;
  balanceAfterCents: number | null;
  txnType: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categorySource: CategorySource | null;
  isTransfer: boolean;
  transferSource: TransferSource | null;
  tripId: number | null;
  note: string | null;
  isBigTicket: boolean;
  statementId: number | null;
  documentId: number | null;
  aliasId: number | null;
  aliasName: string | null;
}

export interface TransactionPage {
  items: Transaction[];
  total: number;
  page: number;
  pageSize: number;
}

export interface TransactionQuery {
  search?: string;
  categoryId?: number | "uncategorized";
  accountId?: number;
  /** YYYY-MM-DD inclusive. */
  from?: string;
  /** YYYY-MM-DD inclusive. */
  to?: string;
  /** Personal vs business segment. */
  isBusiness?: boolean;
  currency?: string;
  txnType?: string;
  aliasId?: number;
  /** Include own-account transfers in the list. Defaults to false (hidden). */
  includeTransfers?: boolean;
  page?: number;
  pageSize?: number;
}

// ---------------------------------------------------------------------------
// Overview (month-by-month / year-by-year income, spending, savings)
// ---------------------------------------------------------------------------
export interface OverviewFigures {
  incomeCents: number;
  spendingCents: number;
  savingsCents: number;
  /** savings / income; null when there is no income. */
  savingsRate: number | null;
}

export interface OverviewCurrencyFigures {
  currency: string;
  native: OverviewFigures;
  cad: OverviewFigures;
}

/** CAD figures for one overview class within a period. */
export interface OverviewClassFigure {
  allCents: number;
  personalCents: number;
  businessCents: number;
  txnCount: number;
}

/** The eight overview classes, keyed exactly as the API publishes them. */
export type OverviewClassKey =
  | "salary"
  | "otherIncome"
  | "livingExpenses"
  | "investment"
  | "debt"
  | "fx"
  | "oneoff"
  | "transfer";

export type OverviewByClass = Record<OverviewClassKey, OverviewClassFigure>;

export interface OverviewPeriod {
  /** "YYYY-MM" for months, "YYYY" for years, "all" for all-time. */
  period: string;
  all: OverviewFigures;
  personal: OverviewFigures;
  business: OverviewFigures;
  byCurrency: OverviewCurrencyFigures[];
  /** CAD totals split across the eight classes. */
  byClass: OverviewByClass;
}

export interface Overview {
  range: { start: string | null; end: string | null };
  currencies: string[];
  months: OverviewPeriod[];
  years: OverviewPeriod[];
  allTime: OverviewPeriod;
}

export type OverviewSegment = "all" | "personal" | "business";

// ---------------------------------------------------------------------------
// Per-account charts (money in/out, spending, balance, investment figures)
// ---------------------------------------------------------------------------
export interface AccountSeriesMonth {
  /** YYYY-MM. */
  month: string;
  moneyInCents: number;
  moneyOutCents: number;
  spendingCents: number;
  incomeCents: number;
  transferInCents: number;
  transferOutCents: number;
  balanceCents: number | null;
  marketValueCents: number | null;
  contributionsCents: number | null;
  withdrawalsCents: number | null;
}

export interface AccountSeries {
  id: number;
  institution: string;
  product: string | null;
  type: AccountType;
  owner: AccountOwner;
  currency: string;
  isBusiness: boolean;
  last4: string | null;
  isLiability: boolean;
  /** The account's own user-given name (one-to-one naming); null when unnamed. */
  displayName: string | null;
  aliasId: number | null;
  aliasName: string | null;
  accountIds: number[];
  months: AccountSeriesMonth[];
}

// ---------------------------------------------------------------------------
// Account aliases (account groups)
// ---------------------------------------------------------------------------
export interface AccountAlias {
  id: number;
  name: string;
  owner: AccountOwner | null;
  type: AccountType | null;
  isBusiness: boolean;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  notes: string | null;
  accountIds: number[];
}

export interface RawAccount {
  id: number;
  institution: string;
  product: string | null;
  type: AccountType;
  owner: AccountOwner;
  currency: string;
  isBusiness: boolean;
  last4: string | null;
  /** The account's own user-given name (one-to-one naming); null when unnamed. */
  displayName: string | null;
  aliasId: number | null;
  firstDate: string | null;
  lastDate: string | null;
  txnCount: number;
}

export interface AliasSuggestion {
  key: string;
  label: string;
  reason: string;
  accountIds: number[];
}

export interface AliasInput {
  name: string;
  owner?: AccountOwner | null;
  type?: AccountType | null;
  isBusiness?: boolean;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  notes?: string | null;
}

// ---------------------------------------------------------------------------
// Category rules (editable in the Rules UI)
// ---------------------------------------------------------------------------
export type RuleMatchType = "contains" | "regex";
export type RuleField = "description" | "merchant";

export interface CategoryRule {
  id: number;
  matchType: RuleMatchType;
  field: RuleField;
  pattern: string;
  accountId: number | null;
  priority: number;
  categoryId: number;
  setsTransfer: boolean;
}

export interface RuleInput {
  matchType: RuleMatchType;
  field: RuleField;
  pattern: string;
  accountId?: number | null;
  priority?: number;
  categoryId: number;
  setsTransfer?: boolean;
}

// ---------------------------------------------------------------------------
// Report sections for the Bills page
// ---------------------------------------------------------------------------
export interface ReportSeries {
  key: string;
  label: string;
  categoryId: number | null;
  search: string | null;
  totalCents: number;
  points: { month: string; amountCents: number }[];
}

export interface ReportsSections {
  incomeBySource: ReportSeries[];
  expensesByCategory: ReportSeries[];
  travel: ReportSeries[];
  shopping: ReportSeries[];
  recurring: ReportSeries[];
}

export interface MonthlySpendingCategory {
  categoryId: number;
  categoryName: string;
  amountCents: number;
}

export interface MonthlySpendingBucket {
  /** YYYY-MM. */
  month: string;
  totalCents: number;
  categories: MonthlySpendingCategory[];
}

export interface DocumentRecord {
  id: number;
  originalName: string;
  institution: string | null;
  docType: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  parseStatus: ParseStatus;
  errorReason: string | null;
  createdAt: string;
}

export interface BillPoint {
  /** YYYY-MM. */
  month: string;
  amountCents: number;
}

export interface BillSeries {
  provider: string;
  accountLast4: string | null;
  currency: string;
  points: BillPoint[];
}

// ---------------------------------------------------------------------------
// Household settings (own-name patterns used to recognise own-account transfers)
// ---------------------------------------------------------------------------
export interface HouseholdSettings {
  patterns: string[];
}

export type UploadStatus = "accepted" | "duplicate" | "error";

export interface UploadResult {
  fileName: string;
  status: UploadStatus;
  reason?: string;
}

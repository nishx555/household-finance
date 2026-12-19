// Zod schemas for request validation and for validating every response body
// before it leaves the API (the "all responses Zod-validated" requirement).
// These shapes are the published API contract the web (FEAT-005) builds on.
import { z } from "zod";

// ---------------------------------------------------------------------------
// Enums mirrored from the Drizzle schema (packages/db).
// ---------------------------------------------------------------------------
export const accountTypeEnum = z.enum([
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
export const accountOwnerEnum = z.enum(["person_a", "person_b", "joint", "corp", "unknown"]);
export const parseStatusEnum = z.enum(["pending", "parsed", "skipped", "needs_password", "failed"]);
export const txnDirectionEnum = z.enum(["debit", "credit"]);
export const categoryKindEnum = z.enum([
  "spending",
  "income",
  "transfer",
  "ignore",
  "investment",
  "debt",
  "fx",
  "oneoff",
]);
export const categorySourceEnum = z.enum(["rule", "manual"]);
// Who set transactions.is_transfer: a rule, the transfer matcher, or a human.
// NULL means nobody / ingest-derived (overridable by automation).
export const transferSourceEnum = z.enum(["rule", "match", "manual"]);
export const ruleMatchTypeEnum = z.enum(["contains", "regex"]);
export const ruleFieldEnum = z.enum(["description", "merchant"]);
export const txnTypeEnum = z.enum([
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

// Account types that count as liabilities (negative toward net worth).
export const LIABILITY_TYPES = ["credit_card", "loc", "mortgage"] as const;

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export const loginRequest = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  token: z.string().optional(), // TOTP code, required when the user has TOTP enabled
});

export const meResponse = z.object({
  user: z.object({
    id: z.number().int(),
    email: z.string().email(),
    totpEnabled: z.boolean(),
  }),
});

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------
export const uploadResponse = z.object({
  results: z.array(
    z.object({
      name: z.string(),
      status: z.enum(["accepted", "duplicate", "rejected"]),
      documentId: z.number().int().nullable(),
      reason: z.string().nullable(),
    }),
  ),
});

// ---------------------------------------------------------------------------
// Category rules + recategorize
// ---------------------------------------------------------------------------
export const ruleResponse = z.object({
  id: z.number().int(),
  matchType: ruleMatchTypeEnum,
  field: ruleFieldEnum,
  pattern: z.string(),
  accountId: z.number().int().nullable(),
  priority: z.number().int(),
  categoryId: z.number().int(),
  setsTransfer: z.boolean(),
});
export const rulesResponse = z.object({ rules: z.array(ruleResponse) });

export const createRuleRequest = z.object({
  matchType: ruleMatchTypeEnum,
  field: ruleFieldEnum,
  pattern: z.string().min(1),
  accountId: z.number().int().nullable().optional(),
  priority: z.number().int().optional(),
  categoryId: z.number().int(),
  setsTransfer: z.boolean().optional(),
});
export const updateRuleRequest = createRuleRequest.partial();

export const applyRulesResponse = z.object({
  categorized: z.number().int(),
  markedTransfer: z.number().int(),
});

export const patchTransactionRequest = z
  .object({
    categoryId: z.number().int().nullable().optional(),
    isTransfer: z.boolean().optional(),
  })
  .refine((v) => v.categoryId !== undefined || v.isTransfer !== undefined, {
    message: "provide categoryId and/or isTransfer",
  });

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
export const accountBalance = z.object({
  id: z.number().int(),
  institution: z.string(),
  product: z.string().nullable(),
  type: accountTypeEnum,
  owner: accountOwnerEnum,
  currency: z.string(),
  isBusiness: z.boolean(),
  last4: z.string().nullable(),
  isLiability: z.boolean(),
  latestStatementDate: z.string().nullable(),
  balanceCents: z.number().int().nullable(),
  balanceCadCents: z.number().int().nullable(),
  // The account's own user-given name (one-to-one naming); null when unnamed.
  displayName: z.string().nullable(),
  aliasId: z.number().int().nullable(),
  aliasName: z.string().nullable(),
});
export const accountsResponse = z.object({ accounts: z.array(accountBalance) });

// ---------------------------------------------------------------------------
// Account aliases (account groups)
// ---------------------------------------------------------------------------
export const aliasItem = z.object({
  id: z.number().int(),
  name: z.string(),
  owner: accountOwnerEnum.nullable(),
  type: accountTypeEnum.nullable(),
  isBusiness: z.boolean(),
  color: z.string().nullable(),
  icon: z.string().nullable(),
  sortOrder: z.number().int(),
  notes: z.string().nullable(),
  accountIds: z.array(z.number().int()),
});
export const aliasesResponse = z.object({ aliases: z.array(aliasItem) });

export const createAliasRequest = z.object({
  name: z.string().min(1),
  owner: accountOwnerEnum.nullable().optional(),
  type: accountTypeEnum.nullable().optional(),
  isBusiness: z.boolean().optional(),
  color: z.string().nullable().optional(),
  icon: z.string().nullable().optional(),
  sortOrder: z.number().int().optional(),
  notes: z.string().nullable().optional(),
});
export const updateAliasRequest = createAliasRequest.partial();

// PATCH /accounts/:id. Two independent, optional edits:
//   name   -- the account's own one-to-one name ("" / null clears it)
//   aliasId -- link the account into (or detach it from) an alias group
export const patchAccountRequest = z
  .object({
    name: z.string().nullable().optional(),
    aliasId: z.number().int().nullable().optional(),
  })
  .refine((v) => v.name !== undefined || v.aliasId !== undefined, {
    message: "provide name and/or aliasId",
  });

export const rawAccountItem = z.object({
  id: z.number().int(),
  institution: z.string(),
  product: z.string().nullable(),
  type: accountTypeEnum,
  owner: accountOwnerEnum,
  currency: z.string(),
  isBusiness: z.boolean(),
  last4: z.string().nullable(),
  displayName: z.string().nullable(),
  aliasId: z.number().int().nullable(),
  firstDate: z.string().nullable(),
  lastDate: z.string().nullable(),
  txnCount: z.number().int(),
});
export const rawAccountsResponse = z.object({ accounts: z.array(rawAccountItem) });

export const aliasSuggestion = z.object({
  key: z.string(),
  label: z.string(),
  reason: z.string(),
  accountIds: z.array(z.number().int()),
});
export const aliasSuggestionsResponse = z.object({ suggestions: z.array(aliasSuggestion) });

export const transactionItem = z.object({
  id: z.number().int(),
  accountId: z.number().int(),
  postedDate: z.string(),
  transactionDate: z.string().nullable(),
  description: z.string(),
  merchant: z.string().nullable(),
  merchantLocation: z.string().nullable(),
  amountCents: z.number().int(),
  direction: txnDirectionEnum,
  currency: z.string(),
  originalCurrency: z.string().nullable(),
  originalAmountCents: z.number().int().nullable(),
  balanceAfterCents: z.number().int().nullable(),
  txnType: z.string().nullable(),
  categoryId: z.number().int().nullable(),
  categoryName: z.string().nullable(),
  categorySource: categorySourceEnum.nullable(),
  isTransfer: z.boolean(),
  transferSource: transferSourceEnum.nullable(),
  tripId: z.number().int().nullable(),
  note: z.string().nullable(),
  isBigTicket: z.boolean(),
  statementId: z.number().int().nullable(),
  documentId: z.number().int().nullable(),
  // Owning account, resolved for display + filtering.
  institution: z.string(),
  accountType: accountTypeEnum,
  owner: accountOwnerEnum,
  isBusiness: z.boolean(),
  accountProduct: z.string().nullable(),
  accountLast4: z.string().nullable(),
  accountDisplayName: z.string().nullable(),
  accountLabel: z.string(),
  aliasId: z.number().int().nullable(),
  aliasName: z.string().nullable(),
});
export const transactionsResponse = z.object({
  items: z.array(transactionItem),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});

export const monthlySpendingRow = z.object({
  month: z.string(), // YYYY-MM
  categoryId: z.number().int().nullable(),
  categoryName: z.string().nullable(),
  totalCents: z.number().int(),
});
export const monthlySpendingResponse = z.object({ rows: z.array(monthlySpendingRow) });

export const documentItem = z.object({
  id: z.number().int(),
  originalName: z.string(),
  docType: z.string().nullable(),
  institutionId: z.number().int().nullable(),
  institution: z.string().nullable(),
  accountId: z.number().int().nullable(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  parseStatus: parseStatusEnum,
  errorReason: z.string().nullable(),
  createdAt: z.string(),
});
export const documentsResponse = z.object({
  items: z.array(documentItem),
  counts: z.record(parseStatusEnum, z.number().int()),
  total: z.number().int(),
});

export const networthAccount = z.object({
  accountId: z.number().int(),
  institution: z.string(),
  type: accountTypeEnum,
  currency: z.string(),
  isLiability: z.boolean(),
  nativeCents: z.number().int(),
  rateToCad: z.number(),
  cadCents: z.number().int(),
  asOf: z.string().nullable(),
});
export const networthResponse = z.object({
  totalCadCents: z.number().int(),
  assetsCadCents: z.number().int(),
  liabilitiesCadCents: z.number().int(),
  accounts: z.array(networthAccount),
});

export const networthHistoryResponse = z.object({
  points: z.array(
    z.object({
      month: z.string(), // YYYY-MM
      totalCadCents: z.number().int(),
    }),
  ),
});

export const billRow = z.object({
  institution: z.string(),
  accountType: accountTypeEnum,
  month: z.string(), // YYYY-MM
  amountCents: z.number().int(),
  currency: z.string(),
});
export const billsResponse = z.object({ bills: z.array(billRow) });

export const categoryItem = z.object({
  id: z.number().int(),
  name: z.string(),
  kind: categoryKindEnum,
  parentId: z.number().int().nullable(),
});
export const categoriesResponse = z.object({ categories: z.array(categoryItem) });

// ---------------------------------------------------------------------------
// Overview: month-by-month and year-by-year income / spending / savings, split
// personal vs business and by currency / CAD. Own-account transfers excluded.
// ---------------------------------------------------------------------------
export const overviewFigures = z.object({
  incomeCents: z.number().int(),
  spendingCents: z.number().int(),
  savingsCents: z.number().int(),
  // savings / income, in [-inf, 1]; null when there is no income to divide by.
  savingsRate: z.number().nullable(),
});
export const overviewCurrencyFigures = z.object({
  currency: z.string(),
  native: overviewFigures, // in the currency's own units
  cad: overviewFigures, // converted to CAD (safe to compare across currencies)
});
// One class line (CAD cents), split all / personal / business, with a count.
export const overviewClassFigures = z.object({
  allCents: z.number().int(),
  personalCents: z.number().int(),
  businessCents: z.number().int(),
  txnCount: z.number().int(),
});
// The eight overview classes. income = salary + otherIncome, spending =
// livingExpenses (kept as the flat income/spending fields for compatibility).
export const overviewByClass = z.object({
  salary: overviewClassFigures,
  otherIncome: overviewClassFigures,
  livingExpenses: overviewClassFigures,
  investment: overviewClassFigures,
  debt: overviewClassFigures,
  fx: overviewClassFigures,
  oneoff: overviewClassFigures,
  transfer: overviewClassFigures,
});
export const overviewPeriod = z.object({
  period: z.string(), // "YYYY-MM" (months), "YYYY" (years) or "all" (all-time)
  all: overviewFigures, // CAD, personal + business
  personal: overviewFigures, // CAD
  business: overviewFigures, // CAD
  byCurrency: z.array(overviewCurrencyFigures),
  byClass: overviewByClass, // CAD, per overview class
});
export const overviewResponse = z.object({
  range: z.object({ start: z.string().nullable(), end: z.string().nullable() }),
  currencies: z.array(z.string()),
  months: z.array(overviewPeriod),
  years: z.array(overviewPeriod),
  allTime: overviewPeriod,
});

// ---------------------------------------------------------------------------
// Per-account monthly series for the account charts view (native currency).
// ---------------------------------------------------------------------------
export const accountSeriesMonth = z.object({
  month: z.string(), // YYYY-MM
  moneyInCents: z.number().int(),
  moneyOutCents: z.number().int(),
  spendingCents: z.number().int(),
  incomeCents: z.number().int(),
  transferInCents: z.number().int(),
  transferOutCents: z.number().int(),
  balanceCents: z.number().int().nullable(),
  marketValueCents: z.number().int().nullable(),
  contributionsCents: z.number().int().nullable(),
  withdrawalsCents: z.number().int().nullable(),
});
export const accountSeries = z.object({
  id: z.number().int(),
  institution: z.string(),
  product: z.string().nullable(),
  type: accountTypeEnum,
  owner: accountOwnerEnum,
  currency: z.string(),
  isBusiness: z.boolean(),
  last4: z.string().nullable(),
  isLiability: z.boolean(),
  displayName: z.string().nullable(),
  aliasId: z.number().int().nullable(),
  aliasName: z.string().nullable(),
  accountIds: z.array(z.number().int()),
  months: z.array(accountSeriesMonth),
});
export const accountSeriesResponse = z.object({ accounts: z.array(accountSeries) });

// ---------------------------------------------------------------------------
// Reports sections for the Bills page (income by source, expenses by category,
// travel, shopping/electronics, recurring bills). Each is a named monthly
// series with a drilldown hint (categoryId and/or a description search).
// ---------------------------------------------------------------------------
export const reportPoint = z.object({
  month: z.string(), // YYYY-MM
  amountCents: z.number().int(),
});
export const reportSeries = z.object({
  key: z.string(),
  label: z.string(),
  categoryId: z.number().int().nullable(),
  search: z.string().nullable(),
  totalCents: z.number().int(),
  points: z.array(reportPoint),
});
export const reportsResponse = z.object({
  incomeBySource: z.array(reportSeries),
  expensesByCategory: z.array(reportSeries),
  travel: z.array(reportSeries),
  shopping: z.array(reportSeries),
  recurring: z.array(reportSeries),
});

// ---------------------------------------------------------------------------
// Household settings: case-insensitive name substrings used to recognise the
// household's own names on e-transfers / funds transfers. Stored in
// app_settings under key "household.name_patterns"; seeded empty (no real names).
// ---------------------------------------------------------------------------
export const householdSettingsResponse = z.object({ patterns: z.array(z.string()) });
export const householdSettingsRequest = z.object({ patterns: z.array(z.string()) });

// ---------------------------------------------------------------------------
// Owner display labels: the human-readable name for each owner slot, stored in
// app_settings under key "owner.labels". Seeded with generic defaults; the user
// renames them to their own labels at runtime (kept out of the committed repo).
// ---------------------------------------------------------------------------
export const ownerLabels = z.object({
  person_a: z.string(),
  person_b: z.string(),
  joint: z.string(),
  corp: z.string(),
  unknown: z.string(),
});
export const ownerLabelsResponse = z.object({ labels: ownerLabels });
export const ownerLabelsRequest = z.object({ labels: ownerLabels });

export type AccountBalance = z.infer<typeof accountBalance>;
export type TransactionItem = z.infer<typeof transactionItem>;
export type NetworthResponse = z.infer<typeof networthResponse>;

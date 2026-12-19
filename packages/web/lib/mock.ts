// Synthetic, fully fake demo household. Used when NEXT_PUBLIC_USE_MOCK=1 so the
// UI, the Playwright phone-width checks and the docs screenshots can run without
// a database or the real imported corpus.
//
// The demo household is invented from scratch: two people (Person A, salaried at
// a fictional employer "Acme Robotics"; Person B, a contractor paid by "Beacon
// Media") plus a small corporation ("Northwind Studio Inc") that invoices
// fictional clients. Every institution/last-4 is a made-up mask, every balance
// and amount is invented, every merchant is a public brand or an invented name.
// None of this is real financial or personal data. Covers a rolling 3-year
// window (36 months) so the charts show multi-year trends.

import type {
  Account,
  AccountSeries,
  AccountSeriesMonth,
  BillSeries,
  CategoryRule,
  Category,
  DocumentRecord,
  MonthlySpendingBucket,
  NetWorthPoint,
  Overview,
  OverviewByClass,
  OverviewClassFigure,
  OverviewClassKey,
  OverviewCurrencyFigures,
  OverviewFigures,
  OverviewPeriod,
  ReportSeries,
  ReportsSections,
  Transaction,
  AccountAlias,
  AliasSuggestion,
  RawAccount,
} from "./types";

// ---------------------------------------------------------------------------
// Time window: a rolling 36-month (3-year) demo, 2024-01 .. 2026-12.
// ---------------------------------------------------------------------------
function buildMonths(start: string, count: number): string[] {
  const [y, m] = start.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  });
}

function monthEnd(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const day = new Date(y, m, 0).getDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}

const MONTHS = buildMonths("2024-01", 36);
const YEAR_KEYS = [...new Set(MONTHS.map((m) => m.slice(0, 4)))];
const INVESTMENT_TYPES = ["investment", "tfsa", "fhsa", "rrsp", "crypto"];

export const mockCategories: Category[] = [
  { id: 1, name: "Groceries", kind: "spending" },
  { id: 2, name: "Dining", kind: "spending" },
  { id: 3, name: "Utilities", kind: "spending" },
  { id: 4, name: "Transport", kind: "spending" },
  { id: 5, name: "Fuel", kind: "spending" },
  { id: 6, name: "Shopping", kind: "spending" },
  { id: 7, name: "Health", kind: "spending" },
  { id: 8, name: "Housing", kind: "spending" },
  { id: 9, name: "Travel", kind: "spending" },
  { id: 10, name: "Electronics", kind: "spending" },
  { id: 11, name: "Subscriptions", kind: "spending" },
  { id: 12, name: "Insurance", kind: "spending" },
  { id: 13, name: "Uncategorized", kind: "spending" },
  { id: 14, name: "Income", kind: "income" },
  { id: 17, name: "Transfer", kind: "transfer" },
  { id: 18, name: "Credit Card Payment", kind: "transfer" },
  { id: 19, name: "Investments", kind: "investment" },
  { id: 20, name: "FX Conversion", kind: "fx" },
  { id: 21, name: "Debt Payment", kind: "debt" },
  { id: 22, name: "Property Purchase", kind: "oneoff" },
];

// ---------------------------------------------------------------------------
// Accounts: a fictional household + corporation. Accounts 12/13 are prior
// (reissued) cards kept for the alias/merge demo; they carry no recent activity.
// ---------------------------------------------------------------------------
const baseAccounts = [
  {
    id: 1,
    institution: "RBC",
    product: "Personal Chequing",
    type: "chequing",
    owner: "person_a",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "4821",
    balanceCents: 624018,
    balanceCadCents: 624018,
    asOf: "2026-12-31",
    displayName: "Everyday Chequing",
  },
  {
    id: 2,
    institution: "RBC",
    product: "High Interest Savings",
    type: "savings",
    owner: "person_a",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "4822",
    balanceCents: 4850000,
    balanceCadCents: 4850000,
    asOf: "2026-12-31",
    displayName: null,
  },
  {
    id: 3,
    institution: "RBC",
    product: "Mastercard",
    type: "credit_card",
    owner: "person_a",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "4823",
    balanceCents: -214577,
    balanceCadCents: -214577,
    asOf: "2026-12-28",
    displayName: null,
  },
  {
    id: 4,
    institution: "Tangerine",
    product: "Chequing",
    type: "chequing",
    owner: "person_b",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "7310",
    balanceCents: 931042,
    balanceCadCents: 931042,
    asOf: "2026-12-31",
    displayName: null,
  },
  {
    id: 5,
    institution: "CIBC",
    product: "Joint Chequing",
    type: "chequing",
    owner: "joint",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "1904",
    balanceCents: 1288005,
    balanceCadCents: 1288005,
    asOf: "2026-12-30",
    displayName: null,
  },
  {
    id: 6,
    institution: "Scotiabank",
    product: "Visa",
    type: "credit_card",
    owner: "joint",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "8842",
    balanceCents: -189030,
    balanceCadCents: -189030,
    asOf: "2026-12-27",
    displayName: null,
  },
  {
    id: 7,
    institution: "RBC",
    product: "Mortgage",
    type: "mortgage",
    owner: "joint",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "5567",
    balanceCents: -41230000,
    balanceCadCents: -41230000,
    asOf: "2026-12-01",
    displayName: null,
  },
  {
    id: 8,
    institution: "RBC Bank",
    product: "US Direct Checking",
    type: "chequing",
    owner: "person_a",
    currency: "USD",
    isBusiness: false,
    accountLast4: "6005",
    balanceCents: 325000,
    balanceCadCents: 445250,
    asOf: "2026-12-20",
    displayName: null,
  },
  {
    id: 9,
    institution: "Wealthsimple",
    product: "TFSA",
    type: "tfsa",
    owner: "person_b",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "TF21",
    balanceCents: 6240000,
    balanceCadCents: 6240000,
    asOf: "2026-12-31",
    displayName: null,
  },
  {
    id: 10,
    institution: "Questrade",
    product: "RRSP",
    type: "rrsp",
    owner: "person_a",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "RR40",
    balanceCents: 8815000,
    balanceCadCents: 8815000,
    asOf: "2026-12-31",
    displayName: null,
  },
  {
    id: 11,
    institution: "RBC",
    product: "Business Chequing",
    type: "chequing",
    owner: "corp",
    currency: "CAD",
    isBusiness: true,
    accountLast4: "3120",
    balanceCents: 7492060,
    balanceCadCents: 7492060,
    asOf: "2026-12-31",
    displayName: "Northwind Studio Inc",
  },
  {
    id: 12,
    institution: "RBC",
    product: "Mastercard",
    type: "credit_card",
    owner: "person_a",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "4790",
    balanceCents: 0,
    balanceCadCents: 0,
    asOf: "2025-08-31",
    displayName: null,
  },
  {
    id: 13,
    institution: "Scotiabank",
    product: "Visa",
    type: "credit_card",
    owner: "joint",
    currency: "CAD",
    isBusiness: false,
    accountLast4: "8810",
    balanceCents: 0,
    balanceCadCents: 0,
    asOf: "2026-03-31",
    displayName: null,
  },
] satisfies (Omit<Account, "aliasId" | "aliasName" | "displayName"> & {
  displayName: string | null;
})[];

export const mockAccounts: Account[] = baseAccounts.map((a) => ({
  ...a,
  aliasId: a.id === 3 || a.id === 12 ? 1 : null,
  aliasName: a.id === 3 || a.id === 12 ? "RBC Mastercard" : null,
}));

// ---------------------------------------------------------------------------
// Net worth: assets climbing, mortgage/card liabilities shrinking, monthly.
// ---------------------------------------------------------------------------
export const mockNetWorth: NetWorthPoint[] = MONTHS.map((m, i) => {
  const assetsCents = 7_000_000 + i * 320_000;
  const liabilitiesCents = -(42_900_000 - i * 150_000);
  return {
    date: monthEnd(m),
    assetsCents,
    liabilitiesCents,
    netWorthCents: assetsCents + liabilitiesCents,
  };
});

// ---------------------------------------------------------------------------
// Transactions: a realistic recent slice (Oct–Dec 2026). Non-transfer rows come
// first (one full page); own-account transfers are hidden by default.
// ---------------------------------------------------------------------------
type MockTxnSeed = {
  id: number;
  accountId: number;
  postedDate: string;
  description: string;
  merchant: string;
  amountCents: number;
  direction: Transaction["direction"];
  balanceAfterCents: number | null;
  txnType: string | null;
  categoryId: number | null;
  isTransfer?: boolean;
  transferSource?: Transaction["transferSource"];
};

const txnSeeds: MockTxnSeed[] = [
  // --- Income + spending (shown by default) ---
  {
    id: 1,
    accountId: 1,
    postedDate: "2026-12-30",
    description: "PAYROLL DEPOSIT ACME ROBOTICS",
    merchant: "Acme Robotics Payroll",
    amountCents: 585000,
    direction: "credit",
    balanceAfterCents: 624018,
    txnType: "payroll",
    categoryId: 14,
  },
  {
    id: 2,
    accountId: 3,
    postedDate: "2026-12-29",
    description: "LOBLAWS #1032 ANYTOWN ON",
    merchant: "Loblaws",
    amountCents: 18744,
    direction: "debit",
    balanceAfterCents: -214577,
    txnType: "purchase",
    categoryId: 1,
  },
  {
    id: 3,
    accountId: 5,
    postedDate: "2026-12-28",
    description: "INTERAC E-TRANSFER RENT - MAPLE GROVE RENTALS",
    merchant: "Maple Grove Rentals",
    amountCents: 245000,
    direction: "debit",
    balanceAfterCents: 1288005,
    txnType: "e_transfer",
    categoryId: 8,
  },
  {
    id: 4,
    accountId: 3,
    postedDate: "2026-12-27",
    description: "STARBUCKS #2241",
    merchant: "Starbucks",
    amountCents: 1215,
    direction: "debit",
    balanceAfterCents: -195833,
    txnType: "purchase",
    categoryId: 2,
  },
  {
    id: 5,
    accountId: 6,
    postedDate: "2026-12-24",
    description: "BEST BUY #617",
    merchant: "Best Buy",
    amountCents: 109900,
    direction: "debit",
    balanceAfterCents: -189030,
    txnType: "purchase",
    categoryId: 10,
  },
  {
    id: 6,
    accountId: 6,
    postedDate: "2026-12-23",
    description: "AIR CANADA 0142314778",
    merchant: "Air Canada",
    amountCents: 142680,
    direction: "debit",
    balanceAfterCents: -79130,
    txnType: "purchase",
    categoryId: 9,
  },
  {
    id: 7,
    accountId: 3,
    postedDate: "2026-12-22",
    description: "PETRO-CANADA ANYTOWN ON",
    merchant: "Petro-Canada",
    amountCents: 7340,
    direction: "debit",
    balanceAfterCents: -194618,
    txnType: "purchase",
    categoryId: 5,
  },
  {
    id: 8,
    accountId: 4,
    postedDate: "2026-12-20",
    description: "INTERAC E-TRANSFER FROM BEACON MEDIA",
    merchant: "Beacon Media",
    amountCents: 312000,
    direction: "credit",
    balanceAfterCents: 931042,
    txnType: "deposit",
    categoryId: 14,
  },
  {
    id: 9,
    accountId: 5,
    postedDate: "2026-12-19",
    description: "ENBRIDGE GAS PREAUTH",
    merchant: "Enbridge",
    amountCents: 13420,
    direction: "debit",
    balanceAfterCents: 1533005,
    txnType: "bill_payment",
    categoryId: 3,
  },
  {
    id: 10,
    accountId: 3,
    postedDate: "2026-12-18",
    description: "NETFLIX.COM",
    merchant: "Netflix",
    amountCents: 2099,
    direction: "debit",
    balanceAfterCents: -201958,
    txnType: "purchase",
    categoryId: 11,
  },
  {
    id: 11,
    accountId: 6,
    postedDate: "2026-12-17",
    description: "APPLE STORE ONLINE",
    merchant: "Apple",
    amountCents: 42940,
    direction: "debit",
    balanceAfterCents: 63550,
    txnType: "purchase",
    categoryId: 10,
  },
  {
    id: 12,
    accountId: 11,
    postedDate: "2026-12-15",
    description: "CLIENT INVOICE - ORCHARD LABS",
    merchant: "Orchard Labs",
    amountCents: 1450000,
    direction: "credit",
    balanceAfterCents: 7492060,
    txnType: "deposit",
    categoryId: 14,
  },
  {
    id: 13,
    accountId: 3,
    postedDate: "2026-12-14",
    description: "COSTCO WHOLESALE #442",
    merchant: "Costco",
    amountCents: 28755,
    direction: "debit",
    balanceAfterCents: -204057,
    txnType: "purchase",
    categoryId: 1,
  },
  {
    id: 14,
    accountId: 5,
    postedDate: "2026-12-12",
    description: "CITY HYDRO PREAUTH",
    merchant: "City Hydro",
    amountCents: 13880,
    direction: "debit",
    balanceAfterCents: 1546885,
    txnType: "bill_payment",
    categoryId: 3,
  },
  {
    id: 15,
    accountId: 3,
    postedDate: "2026-12-11",
    description: "SHELL C-STORE",
    merchant: "Shell",
    amountCents: 6890,
    direction: "debit",
    balanceAfterCents: -175302,
    txnType: "purchase",
    categoryId: 5,
  },
  {
    id: 16,
    accountId: 6,
    postedDate: "2026-12-10",
    description: "MARRIOTT HOTELS 8841",
    merchant: "Marriott",
    amountCents: 38900,
    direction: "debit",
    balanceAfterCents: 106490,
    txnType: "purchase",
    categoryId: 9,
  },
  {
    id: 17,
    accountId: 3,
    postedDate: "2026-12-08",
    description: "THE COPPER KETTLE",
    merchant: "The Copper Kettle",
    amountCents: 9450,
    direction: "debit",
    balanceAfterCents: -168412,
    txnType: "purchase",
    categoryId: 2,
  },
  {
    id: 18,
    accountId: 8,
    postedDate: "2026-12-05",
    description: "WALGREENS #224",
    merchant: "Walgreens",
    amountCents: 4210,
    direction: "debit",
    balanceAfterCents: 325000,
    txnType: "purchase",
    categoryId: 7,
  },
  {
    id: 19,
    accountId: 3,
    postedDate: "2026-12-04",
    description: "SPOTIFY P2B4C9",
    merchant: "Spotify",
    amountCents: 1199,
    direction: "debit",
    balanceAfterCents: -158962,
    txnType: "purchase",
    categoryId: 11,
  },
  {
    id: 20,
    accountId: 5,
    postedDate: "2026-12-03",
    description: "TELUS MOBILITY PREAUTH",
    merchant: "Telus",
    amountCents: 10200,
    direction: "debit",
    balanceAfterCents: 1560765,
    txnType: "bill_payment",
    categoryId: 3,
  },
  {
    id: 21,
    accountId: 3,
    postedDate: "2026-12-02",
    description: "AMAZON.CA #701-55",
    merchant: "Amazon",
    amountCents: 5399,
    direction: "debit",
    balanceAfterCents: -157763,
    txnType: "purchase",
    categoryId: 6,
  },
  {
    id: 22,
    accountId: 1,
    postedDate: "2026-12-01",
    description: "INTACT INSURANCE PREAUTH",
    merchant: "Intact Insurance",
    amountCents: 18500,
    direction: "debit",
    balanceAfterCents: 39018,
    txnType: "bill_payment",
    categoryId: 12,
  },
  {
    id: 23,
    accountId: 3,
    postedDate: "2026-11-28",
    description: "METRO #233",
    merchant: "Metro",
    amountCents: 11230,
    direction: "debit",
    balanceAfterCents: -152364,
    txnType: "purchase",
    categoryId: 1,
  },
  {
    id: 24,
    accountId: 1,
    postedDate: "2026-11-27",
    description: "CRA GST/HST REFUND",
    merchant: "CRA",
    amountCents: 14200,
    direction: "credit",
    balanceAfterCents: 57518,
    txnType: "deposit",
    categoryId: 14,
  },
  {
    id: 25,
    accountId: 1,
    postedDate: "2026-11-25",
    description: "PAYROLL DEPOSIT ACME ROBOTICS",
    merchant: "Acme Robotics Payroll",
    amountCents: 585000,
    direction: "credit",
    balanceAfterCents: 43318,
    txnType: "payroll",
    categoryId: 14,
  },
  // --- Own-account transfers (hidden by default) ---
  {
    id: 26,
    accountId: 2,
    postedDate: "2026-12-26",
    description: "ONLINE BANKING TRANSFER TO CHEQUING",
    merchant: "Internal transfer",
    amountCents: 200000,
    direction: "debit",
    balanceAfterCents: 4850000,
    txnType: "transfer",
    categoryId: 17,
    isTransfer: true,
    transferSource: "match",
  },
  {
    id: 27,
    accountId: 1,
    postedDate: "2026-12-21",
    description: "PAYMENT - THANK YOU / MASTERCARD",
    merchant: "Mastercard",
    amountCents: 150000,
    direction: "debit",
    balanceAfterCents: 231018,
    txnType: "payment",
    categoryId: 18,
    isTransfer: true,
    transferSource: "match",
  },
  {
    id: 28,
    accountId: 11,
    postedDate: "2026-12-16",
    description: "FUNDS TRANSFER TO PERSONAL - OWNER DRAW",
    merchant: "Northwind Studio Inc",
    amountCents: 500000,
    direction: "debit",
    balanceAfterCents: 6042060,
    txnType: "transfer",
    categoryId: 17,
    isTransfer: true,
    transferSource: "match",
  },
  {
    id: 29,
    accountId: 1,
    postedDate: "2026-12-09",
    description: "WEALTHSIMPLE CONTRIBUTION",
    merchant: "Wealthsimple",
    amountCents: 100000,
    direction: "debit",
    balanceAfterCents: 139018,
    txnType: "contribution",
    categoryId: 19,
    isTransfer: true,
    transferSource: "match",
  },
  {
    id: 30,
    accountId: 10,
    postedDate: "2026-11-26",
    description: "RRSP CONTRIBUTION",
    merchant: "Questrade",
    amountCents: 150000,
    direction: "credit",
    balanceAfterCents: 8815000,
    txnType: "contribution",
    categoryId: 19,
    isTransfer: true,
    transferSource: "match",
  },
];

// Most recent first (and transfers interleaved by date, not appended) so the
// first page reflects the latest activity across both lists.
const orderedTxnSeeds = [...txnSeeds].sort((a, b) => b.postedDate.localeCompare(a.postedDate));

export const mockTransactions: Transaction[] = orderedTxnSeeds.map((t) => {
  const acct = mockAccounts.find((a) => a.id === t.accountId);
  const institution = acct?.institution ?? "RBC";
  const product = acct?.product ?? "Chequing";
  return {
    id: t.id,
    accountId: t.accountId,
    accountLabel: `${institution} ${product} ····${acct?.accountLast4 ?? "0000"} · ${acct?.owner ?? "person_a"}`,
    institution,
    accountType: acct?.type ?? "chequing",
    owner: acct?.owner ?? "person_a",
    isBusiness: acct?.isBusiness ?? false,
    accountProduct: product,
    accountLast4: acct?.accountLast4 ?? null,
    accountDisplayName: acct?.displayName ?? null,
    postedDate: t.postedDate,
    transactionDate: null,
    description: t.description,
    merchant: t.merchant,
    merchantLocation: null,
    amountCents: t.amountCents,
    direction: t.direction,
    currency: acct?.currency ?? "CAD",
    originalCurrency: null,
    originalAmountCents: null,
    balanceAfterCents: t.balanceAfterCents,
    txnType: t.txnType,
    categoryId: t.categoryId,
    categoryName: mockCategories.find((c) => c.id === t.categoryId)?.name ?? null,
    categorySource: "rule",
    isTransfer: t.isTransfer ?? false,
    transferSource: t.transferSource ?? null,
    tripId: null,
    note: null,
    isBigTicket: t.amountCents >= 100000,
    statementId: null,
    documentId: null,
    aliasId: acct?.aliasId ?? null,
    aliasName: acct?.aliasName ?? null,
  };
});

// --- Account aliases (synthetic) ------------------------------------------
// One existing alias (a reissued Mastercard merged into one history) plus a
// pending suggestion for a reissued Visa, so the Rules/aliases screen shows both.
export const mockAliases: AccountAlias[] = [
  {
    id: 1,
    name: "RBC Mastercard",
    owner: "person_a",
    type: "credit_card",
    isBusiness: false,
    color: null,
    icon: null,
    sortOrder: 0,
    notes: "Reissued card — old ····4790 merged into current ····4823.",
    accountIds: [3, 12],
  },
];

const rawAccountMeta: Record<number, { firstDate: string; lastDate: string; txnCount: number }> = {
  1: { firstDate: "2024-01-05", lastDate: "2026-12-31", txnCount: 742 },
  2: { firstDate: "2024-01-05", lastDate: "2026-12-31", txnCount: 96 },
  3: { firstDate: "2025-09-01", lastDate: "2026-12-28", txnCount: 611 },
  4: { firstDate: "2024-01-09", lastDate: "2026-12-31", txnCount: 388 },
  5: { firstDate: "2024-01-03", lastDate: "2026-12-30", txnCount: 524 },
  6: { firstDate: "2026-04-01", lastDate: "2026-12-27", txnCount: 203 },
  7: { firstDate: "2024-01-01", lastDate: "2026-12-01", txnCount: 36 },
  8: { firstDate: "2024-02-14", lastDate: "2026-12-20", txnCount: 158 },
  9: { firstDate: "2024-01-20", lastDate: "2026-12-31", txnCount: 74 },
  10: { firstDate: "2024-01-15", lastDate: "2026-12-31", txnCount: 61 },
  11: { firstDate: "2024-01-02", lastDate: "2026-12-31", txnCount: 297 },
  12: { firstDate: "2024-01-10", lastDate: "2025-08-31", txnCount: 418 },
  13: { firstDate: "2024-01-04", lastDate: "2026-03-31", txnCount: 286 },
};

export const mockRawAccounts: RawAccount[] = mockAccounts.map((a) => ({
  id: a.id,
  institution: a.institution,
  product: a.product,
  type: a.type,
  owner: a.owner,
  currency: a.currency,
  isBusiness: a.isBusiness,
  last4: a.accountLast4,
  displayName: a.displayName,
  aliasId: a.aliasId,
  firstDate: rawAccountMeta[a.id]?.firstDate ?? "2024-01-01",
  lastDate: rawAccountMeta[a.id]?.lastDate ?? a.asOf,
  txnCount: rawAccountMeta[a.id]?.txnCount ?? 100,
}));

export const mockAliasSuggestions: AliasSuggestion[] = [
  {
    key: "scotia-visa",
    label: "Scotiabank Visa · Joint",
    reason:
      "2 accounts, same institution/type/owner, non-overlapping statement periods (likely a reissued card).",
    accountIds: [6, 13],
  },
];

// ---------------------------------------------------------------------------
// Monthly spending buckets (last 12 months), used by the Spending page.
// ---------------------------------------------------------------------------
export const mockSpending: MonthlySpendingBucket[] = MONTHS.slice(-12).map((month, i) => {
  const seasonal = Number(month.slice(5)) >= 11 ? 60000 : 0;
  const categories = [
    { categoryId: 1, categoryName: "Groceries", amountCents: 182000 + i * 1500 + seasonal },
    { categoryId: 8, categoryName: "Housing", amountCents: 245000 },
    { categoryId: 3, categoryName: "Utilities", amountCents: 48000 + (seasonal ? 18000 : 0) },
    { categoryId: 2, categoryName: "Dining", amountCents: 61000 + i * 900 },
    { categoryId: 5, categoryName: "Fuel", amountCents: 54000 },
    { categoryId: 6, categoryName: "Shopping", amountCents: 38000 + seasonal },
  ];
  return {
    month,
    totalCents: categories.reduce((s, c) => s + c.amountCents, 0),
    categories,
  };
});

export const mockDocuments: DocumentRecord[] = [
  {
    id: 1,
    originalName: "rbc-chequing-2026-12.pdf",
    institution: "RBC",
    docType: "statement",
    periodStart: "2026-12-01",
    periodEnd: "2026-12-31",
    parseStatus: "parsed",
    errorReason: null,
    createdAt: "2027-01-02T09:00:00Z",
  },
  {
    id: 2,
    originalName: "cibc-joint-2026-12.pdf",
    institution: "CIBC",
    docType: "statement",
    periodStart: "2026-12-01",
    periodEnd: "2026-12-30",
    parseStatus: "parsed",
    errorReason: null,
    createdAt: "2027-01-02T09:01:00Z",
  },
  {
    id: 3,
    originalName: "locked-statement.pdf",
    institution: null,
    docType: null,
    periodStart: null,
    periodEnd: null,
    parseStatus: "needs_password",
    errorReason: "File is password protected; empty password did not open it.",
    createdAt: "2027-01-02T09:02:00Z",
  },
  {
    id: 4,
    originalName: "flight-itinerary.pdf",
    institution: null,
    docType: "other",
    periodStart: null,
    periodEnd: null,
    parseStatus: "skipped",
    errorReason: "Not a recognised statement (travel document).",
    createdAt: "2027-01-02T09:03:00Z",
  },
  {
    id: 5,
    originalName: "scotia-visa-2026-11.pdf",
    institution: "Scotiabank",
    docType: "statement",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    parseStatus: "failed",
    errorReason: "Could not locate the transaction table columns.",
    createdAt: "2027-01-02T09:04:00Z",
  },
];

// ---------------------------------------------------------------------------
// Bills (utilities) — one series per provider across the full window.
// ---------------------------------------------------------------------------
function billPoints(base: number, winterBump: number, drift: number) {
  return MONTHS.map((month, i) => {
    const mm = Number(month.slice(5));
    const winter = mm <= 3 || mm >= 11 ? winterBump : 0;
    const noise = ((i * 29) % 7) * 180;
    return { month, amountCents: base + Math.round(drift * i) + winter + noise };
  });
}

export const mockBills: BillSeries[] = [
  {
    provider: "Enbridge",
    accountLast4: "1108",
    currency: "CAD",
    points: billPoints(6800, 6200, 40),
  },
  {
    provider: "City Hydro",
    accountLast4: "1109",
    currency: "CAD",
    points: billPoints(12900, 2400, 30),
  },
  { provider: "Telus", accountLast4: "1110", currency: "CAD", points: billPoints(9500, 0, 20) },
  { provider: "Rogers", accountLast4: "1111", currency: "CAD", points: billPoints(18700, 0, 70) },
];

// ---------------------------------------------------------------------------
// Overview (synthetic figures over the full window).
// ---------------------------------------------------------------------------
const CLASS_KEYS: OverviewClassKey[] = [
  "salary",
  "otherIncome",
  "livingExpenses",
  "investment",
  "debt",
  "fx",
  "oneoff",
  "transfer",
];

const ZERO_FIG: OverviewFigures = {
  incomeCents: 0,
  spendingCents: 0,
  savingsCents: 0,
  savingsRate: null,
};

function fig(incomeCents: number, spendingCents: number): OverviewFigures {
  const savingsCents = incomeCents - spendingCents;
  return {
    incomeCents,
    spendingCents,
    savingsCents,
    savingsRate: incomeCents > 0 ? savingsCents / incomeCents : null,
  };
}

// Build one class figure; `business` is the portion sitting in business accounts
// (for transfers this is the owner-draw / owner-contribution amount).
function classFig(allCents: number, business = 0, txnCount = 1): OverviewClassFigure {
  return { allCents, personalCents: allCents - business, businessCents: business, txnCount };
}

function mockByClass(income: number, spending: number, oneoff: number): OverviewByClass {
  const salary = Math.round(income * 0.6);
  const otherIncome = Math.round(income * 0.1);
  const investment = Math.round(income * 0.14);
  return {
    salary: classFig(salary, Math.round(salary * 0.4), 3),
    otherIncome: classFig(otherIncome, 0, 2),
    livingExpenses: classFig(spending, Math.round(spending * 0.12), 28),
    investment: classFig(investment, 0, 2),
    debt: classFig(215000, 0, 1),
    fx: classFig(Math.round(income * 0.03), 0, 1),
    oneoff: classFig(oneoff, 0, oneoff > 0 ? 1 : 0),
    transfer: classFig(Math.round(income * 0.5), Math.round(income * 0.18), 6),
  };
}

function mockPeriod(period: string, income: number, spending: number, oneoff = 0): OverviewPeriod {
  const personal = fig(Math.round(income * 0.68), Math.round(spending * 0.82));
  const business = fig(income - personal.incomeCents, spending - personal.spendingCents);
  const usdIncome = Math.round(income * 0.16);
  const usdSpending = Math.round(spending * 0.18);
  return {
    period,
    all: fig(income, spending),
    personal,
    business,
    byClass: mockByClass(income, spending, oneoff),
    byCurrency: [
      {
        currency: "CAD",
        native: fig(income - usdIncome, spending - usdSpending),
        cad: fig(income - usdIncome, spending - usdSpending),
      },
      {
        currency: "USD",
        native: fig(Math.round(usdIncome / 1.37), Math.round(usdSpending / 1.37)),
        cad: fig(usdIncome, usdSpending),
      },
    ],
  };
}

const monthPeriods: OverviewPeriod[] = MONTHS.map((m, i) => {
  const t = MONTHS.length === 1 ? 0 : i / (MONTHS.length - 1);
  const mm = Number(m.slice(5));
  const holiday = mm === 11 || mm === 12 ? 90000 : 0;
  const summer = mm === 7 || mm === 8 ? 60000 : 0;
  const bonus = mm === 12 ? 180000 : 0;
  const income = 1_250_000 + Math.round(360_000 * t) + bonus;
  const spending = 690_000 + Math.round(170_000 * t) + holiday + summer;
  const oneoff = m === "2025-06" ? 3_850_000 : 0;
  return mockPeriod(m, income, spending, oneoff);
});

function sumFig(a: OverviewFigures, b: OverviewFigures): OverviewFigures {
  return fig(a.incomeCents + b.incomeCents, a.spendingCents + b.spendingCents);
}

function sumClass(a: OverviewClassFigure, b: OverviewClassFigure): OverviewClassFigure {
  return {
    allCents: a.allCents + b.allCents,
    personalCents: a.personalCents + b.personalCents,
    businessCents: a.businessCents + b.businessCents,
    txnCount: a.txnCount + b.txnCount,
  };
}

function aggregatePeriods(period: string, periods: OverviewPeriod[]): OverviewPeriod {
  const byClass = Object.fromEntries(
    CLASS_KEYS.map((key) => [
      key,
      periods.reduce((acc, p) => sumClass(acc, p.byClass[key]), classFig(0, 0, 0)),
    ]),
  ) as OverviewByClass;

  const curMap = new Map<string, { native: OverviewFigures; cad: OverviewFigures }>();
  for (const p of periods) {
    for (const c of p.byCurrency) {
      const cur = curMap.get(c.currency) ?? { native: ZERO_FIG, cad: ZERO_FIG };
      curMap.set(c.currency, {
        native: sumFig(cur.native, c.native),
        cad: sumFig(cur.cad, c.cad),
      });
    }
  }
  const byCurrency: OverviewCurrencyFigures[] = [...curMap.entries()].map(([currency, v]) => ({
    currency,
    native: v.native,
    cad: v.cad,
  }));

  return {
    period,
    all: periods.reduce((acc, p) => sumFig(acc, p.all), ZERO_FIG),
    personal: periods.reduce((acc, p) => sumFig(acc, p.personal), ZERO_FIG),
    business: periods.reduce((acc, p) => sumFig(acc, p.business), ZERO_FIG),
    byClass,
    byCurrency,
  };
}

export const mockOverview: Overview = {
  range: { start: `${MONTHS[0]}-01`, end: monthEnd(MONTHS[MONTHS.length - 1]) },
  currencies: ["CAD", "USD"],
  months: monthPeriods,
  years: YEAR_KEYS.map((yk) =>
    aggregatePeriods(
      yk,
      monthPeriods.filter((p) => p.period.startsWith(yk)),
    ),
  ),
  allTime: aggregatePeriods("all", monthPeriods),
};

// ---------------------------------------------------------------------------
// Per-account series (synthetic) — anchored so the latest month matches the
// account's current balance. Only active accounts (prior reissued cards omit).
// ---------------------------------------------------------------------------
type SeriesKind = "bank" | "card" | "investment" | "mortgage";

function genSeriesMonths(
  kind: SeriesKind,
  finalBalanceCents: number,
  seed: number,
): AccountSeriesMonth[] {
  const n = MONTHS.length;
  return MONTHS.map((month, i) => {
    const back = n - 1 - i;
    const wobble = ((seed * 37 + i * 13) % 11) * 1500;
    const mm = Number(month.slice(5));
    if (kind === "card") {
      const spending = 90000 + wobble + (mm === 12 ? 120000 : 0);
      return {
        month,
        moneyInCents: spending,
        moneyOutCents: spending,
        spendingCents: spending,
        incomeCents: 0,
        transferInCents: spending,
        transferOutCents: 0,
        balanceCents: finalBalanceCents - back * 4000,
        marketValueCents: null,
        contributionsCents: null,
        withdrawalsCents: null,
      };
    }
    if (kind === "investment") {
      const contributions = 60000;
      const step = contributions + 24000;
      return {
        month,
        moneyInCents: contributions,
        moneyOutCents: 0,
        spendingCents: 0,
        incomeCents: 0,
        transferInCents: contributions,
        transferOutCents: 0,
        balanceCents: finalBalanceCents - back * step,
        marketValueCents: finalBalanceCents - back * step,
        contributionsCents: contributions,
        withdrawalsCents: 0,
      };
    }
    if (kind === "mortgage") {
      const principal = 55000;
      return {
        month,
        moneyInCents: 0,
        moneyOutCents: principal + 160000,
        spendingCents: 0,
        incomeCents: 0,
        transferInCents: 0,
        transferOutCents: 0,
        balanceCents: finalBalanceCents - back * principal,
        marketValueCents: null,
        contributionsCents: null,
        withdrawalsCents: null,
      };
    }
    const income = 420000 + wobble + (mm === 12 ? 180000 : 0);
    const moneyOut = 360000 + wobble;
    return {
      month,
      moneyInCents: income,
      moneyOutCents: moneyOut,
      spendingCents: 300000 + wobble,
      incomeCents: income,
      transferInCents: 0,
      transferOutCents: 60000,
      balanceCents: finalBalanceCents - back * 8000,
      marketValueCents: null,
      contributionsCents: null,
      withdrawalsCents: null,
    };
  });
}

const ACTIVE_SERIES_IDS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

export const mockAccountSeries: AccountSeries[] = mockAccounts
  .filter((a) => ACTIVE_SERIES_IDS.has(a.id))
  .map((a) => {
    const kind: SeriesKind =
      a.type === "mortgage"
        ? "mortgage"
        : a.type === "credit_card" || a.type === "loc"
          ? "card"
          : INVESTMENT_TYPES.includes(a.type)
            ? "investment"
            : "bank";
    const aliasHead = a.id === 3;
    return {
      id: a.id,
      institution: a.institution,
      product: a.product,
      type: a.type,
      owner: a.owner,
      currency: a.currency,
      isBusiness: a.isBusiness,
      last4: a.accountLast4,
      isLiability: a.type === "credit_card" || a.type === "loc" || a.type === "mortgage",
      displayName: a.displayName,
      aliasId: aliasHead ? 1 : null,
      aliasName: aliasHead ? "RBC Mastercard" : null,
      accountIds: aliasHead ? [3, 12] : [a.id],
      months: genSeriesMonths(kind, a.balanceCents ?? 0, a.id),
    };
  });

// ---------------------------------------------------------------------------
// Report sections (synthetic) — labels driven by the demo data, not real names.
// ---------------------------------------------------------------------------
function reportSeries(
  key: string,
  label: string,
  base: number,
  opts: { categoryId?: number | null; search?: string | null } = {},
): ReportSeries {
  const points = MONTHS.map((month, i) => ({
    month,
    amountCents: base + i * Math.round(base * 0.015),
  }));
  return {
    key,
    label,
    categoryId: opts.categoryId ?? null,
    search: opts.search ?? null,
    totalCents: points.reduce((s, p) => s + p.amountCents, 0),
    points,
  };
}

export const mockReports: ReportsSections = {
  incomeBySource: [
    reportSeries("inc:acme", "Acme Robotics (salary)", 585000, { search: "acme robotics" }),
    reportSeries("inc:beacon", "Beacon Media (contract)", 312000, { search: "beacon media" }),
    reportSeries("inc:northwind", "Northwind Studio (client invoices)", 1450000, {
      search: "client invoice",
    }),
    reportSeries("inc:cra", "CRA / GST refunds", 14200, { search: "cra" }),
    reportSeries("inc:interest", "Interest & dividends", 9800, { search: "interest" }),
  ],
  expensesByCategory: [
    reportSeries("cat:Housing", "Housing", 245000, { categoryId: 8 }),
    reportSeries("cat:Groceries", "Groceries", 58000, { categoryId: 1 }),
    reportSeries("cat:Utilities", "Utilities", 37000, { categoryId: 3 }),
    reportSeries("cat:Dining", "Dining", 24000, { categoryId: 2 }),
    reportSeries("cat:Fuel", "Fuel", 16000, { categoryId: 5 }),
    reportSeries("cat:Transport", "Transport", 11000, { categoryId: 4 }),
  ],
  travel: [
    reportSeries("travel:flights", "Air Canada (flights)", 48000, {
      categoryId: 9,
      search: "air canada",
    }),
    reportSeries("travel:hotels", "Hotels", 32000, { categoryId: 9, search: "hotel" }),
  ],
  shopping: [
    reportSeries("shop:Shopping", "Shopping", 42000, { categoryId: 6 }),
    reportSeries("shop:Electronics", "Electronics", 36000, { categoryId: 10 }),
  ],
  recurring: [
    reportSeries("merch:netflix", "Netflix", 2099, { search: "netflix" }),
    reportSeries("merch:spotify", "Spotify", 1199, { search: "spotify" }),
    reportSeries("merch:insurance", "Intact Insurance", 18500, { search: "insurance" }),
    reportSeries("merch:housetax", "Town Property Tax", 42000, { search: "property tax" }),
    reportSeries("merch:gym", "Gym membership", 5500, { search: "gym" }),
  ],
};

// ---------------------------------------------------------------------------
// Category rules (synthetic).
// ---------------------------------------------------------------------------
export const mockRules: CategoryRule[] = [
  {
    id: 1,
    matchType: "contains",
    field: "description",
    pattern: "payroll",
    accountId: null,
    priority: 300,
    categoryId: 14,
    setsTransfer: false,
  },
  {
    id: 2,
    matchType: "contains",
    field: "description",
    pattern: "payment - thank you",
    accountId: null,
    priority: 300,
    categoryId: 18,
    setsTransfer: true,
  },
  {
    id: 3,
    matchType: "contains",
    field: "description",
    pattern: "client invoice",
    accountId: null,
    priority: 250,
    categoryId: 14,
    setsTransfer: false,
  },
  {
    id: 4,
    matchType: "contains",
    field: "description",
    pattern: "maple grove rentals",
    accountId: null,
    priority: 200,
    categoryId: 8,
    setsTransfer: false,
  },
  {
    id: 5,
    matchType: "contains",
    field: "merchant",
    pattern: "loblaws",
    accountId: null,
    priority: 100,
    categoryId: 1,
    setsTransfer: false,
  },
  {
    id: 6,
    matchType: "contains",
    field: "merchant",
    pattern: "petro-canada",
    accountId: null,
    priority: 100,
    categoryId: 5,
    setsTransfer: false,
  },
  {
    id: 7,
    matchType: "contains",
    field: "merchant",
    pattern: "enbridge",
    accountId: null,
    priority: 100,
    categoryId: 3,
    setsTransfer: false,
  },
  {
    id: 8,
    matchType: "regex",
    field: "description",
    pattern: "netflix|spotify",
    accountId: null,
    priority: 100,
    categoryId: 11,
    setsTransfer: false,
  },
  {
    id: 9,
    matchType: "contains",
    field: "merchant",
    pattern: "air canada",
    accountId: null,
    priority: 100,
    categoryId: 9,
    setsTransfer: false,
  },
];

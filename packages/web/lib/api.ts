// Typed API client. Every network call goes through here so the published
// FEAT-004 contract has exactly one consumer. The client always sends the
// session cookie (credentials: "include").
//
// When NEXT_PUBLIC_USE_MOCK=1 the client serves the synthetic data in lib/mock.ts
// instead of hitting the network, so the UI and the Playwright phone-width checks
// run without a database or the real imported corpus. Real-data verification
// runs with mock mode off against the FEAT-004 API.

import {
  mockAccountSeries,
  mockAccounts,
  mockAliases,
  mockAliasSuggestions,
  mockBills,
  mockCategories,
  mockDocuments,
  mockNetWorth,
  mockOverview,
  mockRawAccounts,
  mockReports,
  mockRules,
  mockSpending,
  mockTransactions,
} from "./mock";
import type {
  Account,
  AccountAlias,
  AccountSeries,
  AliasInput,
  AliasSuggestion,
  BillSeries,
  Category,
  CategoryRule,
  DocumentRecord,
  HouseholdSettings,
  MonthlySpendingBucket,
  NetWorthPoint,
  Overview,
  OwnerLabels,
  RawAccount,
  ReportsSections,
  RuleInput,
  SessionUser,
  Transaction,
  TransactionPage,
  TransactionQuery,
  UploadResult,
} from "./types";

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === "1";
// API base. Default assumes the API is reverse-proxied under /api (same origin,
// so the httpOnly session cookie flows). Override with NEXT_PUBLIC_API_URL.
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      message = body.error ?? body.message ?? message;
    } catch {
      // non-JSON error body; keep statusText
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

// ---------------------------------------------------------------------------
// Mock state (mutable so PATCH / upload behave realistically in mock mode).
// ---------------------------------------------------------------------------
const mockTxnState: Transaction[] = mockTransactions.map((t) => ({ ...t }));
const mockUploadedHashes = new Set<string>();
const mockRuleState: CategoryRule[] = mockRules.map((r) => ({ ...r }));
let mockRuleSeq = mockRuleState.reduce((m, r) => Math.max(m, r.id), 0);
const mockAliasState: AccountAlias[] = mockAliases.map((a) => ({ ...a }));
let mockAliasSeq = mockAliasState.reduce((m, a) => Math.max(m, a.id), 0);

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 60));
}

function filterTransactions(query: TransactionQuery): TransactionPage {
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 25;
  let items = mockTxnState;
  if (query.search) {
    const q = query.search.toLowerCase();
    items = items.filter((t) => t.description.toLowerCase().includes(q));
  }
  if (query.categoryId === "uncategorized") {
    items = items.filter((t) => t.categoryId === null);
  } else if (typeof query.categoryId === "number") {
    items = items.filter((t) => t.categoryId === query.categoryId);
  }
  if (typeof query.accountId === "number") {
    items = items.filter((t) => t.accountId === query.accountId);
  }
  if (typeof query.aliasId === "number") {
    items = items.filter((t) => t.aliasId === query.aliasId);
  }
  if (query.from) items = items.filter((t) => t.postedDate >= query.from!);
  if (query.to) items = items.filter((t) => t.postedDate <= query.to!);
  if (query.currency) items = items.filter((t) => t.currency === query.currency);
  if (query.txnType) items = items.filter((t) => t.txnType === query.txnType);
  // Own-account transfers are hidden unless the caller opts in.
  if (!query.includeTransfers) items = items.filter((t) => !t.isTransfer);
  if (query.isBusiness !== undefined) {
    const businessIds = new Set(mockAccounts.filter((a) => a.isBusiness).map((a) => a.id));
    items = items.filter((t) => businessIds.has(t.accountId) === query.isBusiness);
  }
  const total = items.length;
  const start = (page - 1) * pageSize;
  return { items: items.slice(start, start + pageSize), total, page, pageSize };
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
type RawUser = { user: { id: number; email: string } };

export async function login(input: {
  email: string;
  password: string;
  totp: string;
}): Promise<SessionUser> {
  if (USE_MOCK) {
    if (typeof window !== "undefined") window.localStorage.setItem("mock-auth", "1");
    return delay({ id: 1, email: input.email });
  }
  // API expects {email, password, token?}; the TOTP field maps to `token`.
  const { user } = await request<RawUser>("/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      token: input.totp || undefined,
    }),
  });
  return { id: user.id, email: user.email };
}

export async function logout(): Promise<void> {
  if (USE_MOCK) {
    if (typeof window !== "undefined") window.localStorage.removeItem("mock-auth");
    return;
  }
  await request<void>("/auth/logout", { method: "POST" });
}

export async function getSession(): Promise<SessionUser> {
  if (USE_MOCK) {
    return delay({ id: 1, email: "demo@finance.local" });
  }
  const { user } = await request<RawUser>("/auth/me");
  return { id: user.id, email: user.email };
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------
type RawAccountBalance = {
  id: number;
  institution: string;
  product: string | null;
  type: Account["type"];
  owner: Account["owner"];
  currency: string;
  isBusiness: boolean;
  last4: string | null;
  balanceCents: number | null;
  balanceCadCents: number | null;
  latestStatementDate: string | null;
  displayName: string | null;
  aliasId: number | null;
  aliasName: string | null;
};

export async function getAccounts(): Promise<Account[]> {
  if (USE_MOCK) return delay(mockAccounts);
  const { accounts } = await request<{ accounts: RawAccountBalance[] }>("/accounts");
  return accounts.map((a) => ({
    id: a.id,
    institution: a.institution,
    product: a.product,
    type: a.type,
    owner: a.owner,
    currency: a.currency,
    isBusiness: a.isBusiness,
    accountLast4: a.last4,
    balanceCents: a.balanceCents,
    balanceCadCents: a.balanceCadCents,
    asOf: a.latestStatementDate,
    displayName: a.displayName,
    aliasId: a.aliasId,
    aliasName: a.aliasName,
  }));
}

export async function getNetWorth(): Promise<NetWorthPoint[]> {
  if (USE_MOCK) return delay(mockNetWorth);
  // Combine the per-month history (trend) with the current totals (assets /
  // liabilities breakdown on the latest point).
  const [totals, history] = await Promise.all([
    request<{ totalCadCents: number; assetsCadCents: number; liabilitiesCadCents: number }>(
      "/networth",
    ),
    request<{ points: { month: string; totalCadCents: number }[] }>("/networth/history"),
  ]);
  const points: NetWorthPoint[] = history.points.map((p) => ({
    date: `${p.month}-01`,
    netWorthCents: p.totalCadCents,
    assetsCents: 0,
    liabilitiesCents: 0,
  }));
  const last = points[points.length - 1];
  if (last) {
    last.netWorthCents = totals.totalCadCents;
    last.assetsCents = totals.assetsCadCents;
    last.liabilitiesCents = totals.liabilitiesCadCents;
  }
  return points;
}

export async function getCategories(): Promise<Category[]> {
  if (USE_MOCK) return delay(mockCategories);
  const { categories } = await request<{ categories: Category[] }>("/categories");
  return categories;
}

export async function getTransactions(query: TransactionQuery = {}): Promise<TransactionPage> {
  if (USE_MOCK) return delay(filterTransactions(query));
  const page = query.page ?? 1;
  const pageSize = query.pageSize ?? 25;
  const params = new URLSearchParams();
  if (query.search) params.set("q", query.search);
  // The API filters by a numeric categoryId; "uncategorized" has no server
  // filter yet, so it is left unfiltered.
  if (typeof query.categoryId === "number") params.set("categoryId", String(query.categoryId));
  if (query.accountId !== undefined) params.set("accountId", String(query.accountId));
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  if (query.isBusiness !== undefined) params.set("isBusiness", String(query.isBusiness));
  if (query.currency) params.set("currency", query.currency);
  if (query.txnType) params.set("txnType", query.txnType);
  if (query.aliasId !== undefined) params.set("aliasId", String(query.aliasId));
  // Default false: the API adds `is_transfer=false` unless we ask to include them.
  params.set("includeTransfers", String(query.includeTransfers ?? false));
  params.set("limit", String(pageSize));
  params.set("offset", String((page - 1) * pageSize));
  const raw = await request<{ items: RawTransaction[]; total: number }>(
    `/transactions?${params.toString()}`,
  );
  return {
    items: raw.items.map(toTransaction),
    total: raw.total,
    page,
    pageSize,
  };
}

type RawTransaction = Omit<Transaction, "accountLabel"> & { accountLabel?: string };

function toTransaction(t: RawTransaction): Transaction {
  const base = t.accountProduct ? `${t.institution} ${t.accountProduct}` : t.institution;
  const fallback = t.accountLast4 ? `${base} ····${t.accountLast4}` : base;
  return { ...t, accountLabel: t.accountLabel ?? fallback };
}

export async function patchTransaction(
  id: number,
  patch: { categoryId?: number | null; isTransfer?: boolean },
): Promise<Transaction> {
  if (USE_MOCK) {
    const txn = mockTxnState.find((t) => t.id === id);
    if (!txn) throw new ApiError(404, "Transaction not found");
    if (patch.categoryId !== undefined) {
      txn.categoryId = patch.categoryId;
      txn.categoryName = mockCategories.find((c) => c.id === patch.categoryId)?.name ?? null;
      txn.categorySource = "manual";
    }
    if (patch.isTransfer !== undefined) {
      txn.isTransfer = patch.isTransfer;
      txn.transferSource = "manual";
    }
    return delay({ ...txn });
  }
  const updated = await request<RawTransaction>(`/transactions/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return toTransaction(updated);
}

export async function getMonthlySpending(): Promise<MonthlySpendingBucket[]> {
  if (USE_MOCK) return delay(mockSpending);
  // API returns flat {month, categoryId, categoryName, totalCents} rows; group
  // them into one bucket per month with a categories breakdown.
  const { rows } = await request<{
    rows: {
      month: string;
      categoryId: number | null;
      categoryName: string | null;
      totalCents: number;
    }[];
  }>("/spending/monthly");
  const byMonth = new Map<string, MonthlySpendingBucket>();
  for (const r of rows) {
    let bucket = byMonth.get(r.month);
    if (!bucket) {
      bucket = { month: r.month, totalCents: 0, categories: [] };
      byMonth.set(r.month, bucket);
    }
    bucket.totalCents += r.totalCents;
    bucket.categories.push({
      categoryId: r.categoryId ?? 0,
      categoryName: r.categoryName ?? "Uncategorized",
      amountCents: r.totalCents,
    });
  }
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export async function getDocuments(): Promise<DocumentRecord[]> {
  if (USE_MOCK) return delay(mockDocuments);
  const { items } = await request<{
    items: {
      id: number;
      originalName: string;
      institution: string | null;
      docType: string | null;
      periodStart: string | null;
      periodEnd: string | null;
      parseStatus: DocumentRecord["parseStatus"];
      errorReason: string | null;
      createdAt: string;
    }[];
  }>("/documents?limit=500");
  return items.map((d) => ({
    id: d.id,
    originalName: d.originalName,
    institution: d.institution,
    docType: d.docType,
    periodStart: d.periodStart,
    periodEnd: d.periodEnd,
    parseStatus: d.parseStatus,
    errorReason: d.errorReason,
    createdAt: d.createdAt,
  }));
}

export async function getBills(): Promise<BillSeries[]> {
  if (USE_MOCK) return delay(mockBills);
  // API returns flat {institution, accountType, month, amountCents, currency}
  // rows; group into one series per provider with month-over-month points.
  const { bills } = await request<{
    bills: { institution: string; month: string; amountCents: number; currency: string }[];
  }>("/bills");
  const byProvider = new Map<string, BillSeries>();
  for (const b of bills) {
    let series = byProvider.get(b.institution);
    if (!series) {
      series = { provider: b.institution, accountLast4: null, currency: b.currency, points: [] };
      byProvider.set(b.institution, series);
    }
    series.points.push({ month: b.month, amountCents: b.amountCents });
  }
  for (const series of byProvider.values()) {
    series.points.sort((a, b) => a.month.localeCompare(b.month));
  }
  return [...byProvider.values()].sort((a, b) => a.provider.localeCompare(b.provider));
}

export async function uploadDocuments(files: File[]): Promise<UploadResult[]> {
  if (USE_MOCK) {
    const results: UploadResult[] = [];
    for (const file of files) {
      const key = `${file.name}:${file.size}`;
      if (mockUploadedHashes.has(key)) {
        results.push({ fileName: file.name, status: "duplicate" });
      } else {
        mockUploadedHashes.add(key);
        results.push({ fileName: file.name, status: "accepted" });
      }
    }
    return delay(results);
  }
  const form = new FormData();
  for (const file of files) form.append("files", file);
  const res = await fetch(`${BASE}/upload`, {
    method: "POST",
    credentials: "include",
    body: form,
  });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  const body = (await res.json()) as {
    results: {
      name: string;
      status: "accepted" | "duplicate" | "rejected";
      reason: string | null;
    }[];
  };
  return body.results.map((r) => ({
    fileName: r.name,
    status: r.status === "rejected" ? "error" : r.status,
    reason: r.reason ?? undefined,
  }));
}

// ---------------------------------------------------------------------------
// Overview + account series
// ---------------------------------------------------------------------------
export async function getOverview(): Promise<Overview> {
  if (USE_MOCK) return delay(mockOverview);
  return request<Overview>("/overview");
}

// ---------------------------------------------------------------------------
// Household settings (own-name patterns, used to recognise own-account transfers)
// ---------------------------------------------------------------------------
const mockHousehold: HouseholdSettings = { patterns: [] };

export async function getHouseholdSettings(): Promise<HouseholdSettings> {
  if (USE_MOCK) return delay({ patterns: [...mockHousehold.patterns] });
  return request<HouseholdSettings>("/settings/household");
}

export async function putHouseholdSettings(
  settings: HouseholdSettings,
): Promise<HouseholdSettings> {
  if (USE_MOCK) {
    mockHousehold.patterns = [...settings.patterns];
    return delay({ patterns: [...mockHousehold.patterns] });
  }
  return request<HouseholdSettings>("/settings/household", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

// ---------------------------------------------------------------------------
// Owner display labels (per owner slot; user-configurable via settings).
// ---------------------------------------------------------------------------
const MOCK_OWNER_LABELS: OwnerLabels = {
  person_a: "Person A",
  person_b: "Person B",
  joint: "Joint",
  corp: "Business",
  unknown: "Other",
};

export async function getOwnerLabels(): Promise<OwnerLabels> {
  if (USE_MOCK) return delay({ ...MOCK_OWNER_LABELS });
  const { labels } = await request<{ labels: OwnerLabels }>("/settings/owner-labels");
  return labels;
}

export async function putOwnerLabels(labels: OwnerLabels): Promise<OwnerLabels> {
  if (USE_MOCK) return delay({ ...labels });
  const { labels: saved } = await request<{ labels: OwnerLabels }>("/settings/owner-labels", {
    method: "PUT",
    body: JSON.stringify({ labels }),
  });
  return saved;
}

export async function getAccountSeries(): Promise<AccountSeries[]> {
  if (USE_MOCK) return delay(mockAccountSeries);
  const { accounts } = await request<{ accounts: AccountSeries[] }>("/accounts/series");
  return accounts;
}

export async function getReports(): Promise<ReportsSections> {
  if (USE_MOCK) return delay(mockReports);
  return request<ReportsSections>("/reports/sections");
}

// ---------------------------------------------------------------------------
// Account aliases (account groups)
// ---------------------------------------------------------------------------
export async function getAliases(): Promise<AccountAlias[]> {
  if (USE_MOCK) return delay(mockAliasState.map((a) => ({ ...a })));
  const { aliases } = await request<{ aliases: AccountAlias[] }>("/aliases");
  return aliases;
}

export async function getRawAccounts(): Promise<RawAccount[]> {
  if (USE_MOCK) return delay(mockRawAccounts.map((a) => ({ ...a })));
  const { accounts } = await request<{ accounts: RawAccount[] }>("/aliases/raw-accounts");
  return accounts;
}

export async function getAliasSuggestions(): Promise<AliasSuggestion[]> {
  if (USE_MOCK) return delay(mockAliasSuggestions);
  const { suggestions } = await request<{ suggestions: AliasSuggestion[] }>("/aliases/suggestions");
  return suggestions;
}

export async function createAlias(input: AliasInput): Promise<AccountAlias> {
  if (USE_MOCK) {
    const alias: AccountAlias = {
      id: ++mockAliasSeq,
      name: input.name,
      owner: input.owner ?? null,
      type: input.type ?? null,
      isBusiness: input.isBusiness ?? false,
      color: input.color ?? null,
      icon: input.icon ?? null,
      sortOrder: input.sortOrder ?? 0,
      notes: input.notes ?? null,
      accountIds: [],
    };
    mockAliasState.push(alias);
    return delay({ ...alias });
  }
  return request<AccountAlias>("/aliases", { method: "POST", body: JSON.stringify(input) });
}

export async function updateAlias(id: number, patch: Partial<AliasInput>): Promise<AccountAlias> {
  if (USE_MOCK) {
    const alias = mockAliasState.find((a) => a.id === id);
    if (!alias) throw new ApiError(404, "Alias not found");
    Object.assign(alias, patch);
    return delay({ ...alias });
  }
  return request<AccountAlias>(`/aliases/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteAlias(id: number): Promise<void> {
  if (USE_MOCK) {
    const i = mockAliasState.findIndex((a) => a.id === id);
    if (i >= 0) mockAliasState.splice(i, 1);
    for (const ra of mockRawAccounts) if (ra.aliasId === id) ra.aliasId = null;
    return delay(undefined);
  }
  await request<{ ok: true }>(`/aliases/${id}`, { method: "DELETE" });
}

export async function setAccountAlias(accountId: number, aliasId: number | null): Promise<void> {
  if (USE_MOCK) {
    const ra = mockRawAccounts.find((a) => a.id === accountId);
    if (ra) ra.aliasId = aliasId;
    for (const alias of mockAliasState) {
      alias.accountIds = alias.accountIds.filter((x) => x !== accountId);
      if (alias.id === aliasId) alias.accountIds.push(accountId);
    }
    return delay(undefined);
  }
  await request<{ ok: true }>(`/accounts/${accountId}`, {
    method: "PATCH",
    body: JSON.stringify({ aliasId }),
  });
}

// Set (or clear) an account's own one-to-one name. Empty string clears it back
// to the masked default label.
export async function setAccountName(accountId: number, name: string): Promise<void> {
  const value = name.trim();
  if (USE_MOCK) {
    const ra = mockRawAccounts.find((a) => a.id === accountId);
    if (ra) ra.displayName = value === "" ? null : value;
    return delay(undefined);
  }
  await request<{ ok: true }>(`/accounts/${accountId}`, {
    method: "PATCH",
    body: JSON.stringify({ name: value }),
  });
}

// ---------------------------------------------------------------------------
// Category rules (editable in the Rules UI)
// ---------------------------------------------------------------------------
export async function getRules(): Promise<CategoryRule[]> {
  if (USE_MOCK) return delay(mockRuleState.map((r) => ({ ...r })));
  const { rules } = await request<{ rules: CategoryRule[] }>("/rules");
  return rules;
}

export async function createRule(input: RuleInput): Promise<CategoryRule> {
  if (USE_MOCK) {
    const rule: CategoryRule = {
      id: ++mockRuleSeq,
      matchType: input.matchType,
      field: input.field,
      pattern: input.pattern,
      accountId: input.accountId ?? null,
      priority: input.priority ?? 0,
      categoryId: input.categoryId,
      setsTransfer: input.setsTransfer ?? false,
    };
    mockRuleState.push(rule);
    return delay({ ...rule });
  }
  return request<CategoryRule>("/rules", { method: "POST", body: JSON.stringify(input) });
}

export async function updateRule(id: number, patch: Partial<RuleInput>): Promise<CategoryRule> {
  if (USE_MOCK) {
    const rule = mockRuleState.find((r) => r.id === id);
    if (!rule) throw new ApiError(404, "Rule not found");
    Object.assign(rule, patch);
    return delay({ ...rule });
  }
  return request<CategoryRule>(`/rules/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteRule(id: number): Promise<void> {
  if (USE_MOCK) {
    const i = mockRuleState.findIndex((r) => r.id === id);
    if (i >= 0) mockRuleState.splice(i, 1);
    return delay(undefined);
  }
  await request<{ ok: true }>(`/rules/${id}`, { method: "DELETE" });
}

export async function applyRules(): Promise<{ categorized: number; markedTransfer: number }> {
  if (USE_MOCK) return delay({ categorized: 42, markedTransfer: 7 });
  return request<{ categorized: number; markedTransfer: number }>("/rules/apply", {
    method: "POST",
  });
}

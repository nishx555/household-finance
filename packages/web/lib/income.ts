// Typed client for the Income breakdown endpoints (GET /income and its
// payer-level actions). Mirrors the pattern in lib/api.ts: one place per
// endpoint, session cookie always sent, and a mock-mode branch
// (NEXT_PUBLIC_USE_MOCK=1) that serves the synthetic lib/income-mock.ts data so
// the UI and the desktop-first Playwright run work without a database.
import { ApiError } from "./api";
import { mockIncome, mockPayerAliases } from "./income-mock";
import type {
  ClassifyPayerInput,
  ClassifyPayerResult,
  IncomeFilters,
  IncomePayer,
  IncomeResponse,
  PayerAlias,
} from "./income-types";

const USE_MOCK = process.env.NEXT_PUBLIC_USE_MOCK === "1";
const BASE = process.env.NEXT_PUBLIC_API_URL ?? "/api";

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
      // keep statusText
    }
    throw new ApiError(res.status, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 60));
}

// Mutable mock state so classify/merge behave realistically in mock mode.
const mockState: IncomeResponse = structuredClone(mockIncome);
const mockAliasState: PayerAlias[] = structuredClone(mockPayerAliases);

function applyMockFilters(data: IncomeResponse, filters: IncomeFilters): IncomeResponse {
  let payers: IncomePayer[] = data.payers;
  if (filters.owner) payers = payers.filter((p) => p.byAccount.some((a) => a.owner === filters.owner));
  if (filters.class) payers = payers.filter((p) => p.interpretation.class === filters.class);
  if (filters.needsReview) payers = payers.filter((p) => p.needsReview);
  if (filters.uncategorised) payers = payers.filter((p) => p.uncategorised);
  return { ...data, payers };
}

export async function getIncome(filters: IncomeFilters = {}): Promise<IncomeResponse> {
  if (USE_MOCK) return delay(applyMockFilters(mockState, filters));
  const params = new URLSearchParams();
  if (filters.year !== undefined) params.set("year", String(filters.year));
  if (filters.owner) params.set("owner", filters.owner);
  if (filters.class) params.set("class", filters.class);
  if (filters.needsReview) params.set("needsReview", "true");
  if (filters.uncategorised) params.set("uncategorised", "true");
  const qs = params.toString();
  return request<IncomeResponse>(`/income${qs ? `?${qs}` : ""}`);
}

export async function getPayerAliases(): Promise<PayerAlias[]> {
  if (USE_MOCK) return delay(mockAliasState.map((a) => ({ ...a })));
  const { aliases } = await request<{ aliases: PayerAlias[] }>("/income/aliases");
  return aliases;
}

export async function classifyPayer(input: ClassifyPayerInput): Promise<ClassifyPayerResult> {
  if (USE_MOCK) {
    const keys = new Set(input.strings.map((s) => s.toUpperCase()));
    keys.add(input.payerKey.toUpperCase());
    let updated = 0;
    for (const p of mockState.payers) {
      if (!keys.has(p.key.toUpperCase())) continue;
      if (input.categoryId !== undefined) {
        p.categoryId = input.categoryId;
        p.uncategorised = input.categoryId === null;
      }
      if (input.markTransfer) {
        p.interpretation = {
          class: "own_transfer",
          label: "Own-account transfer",
          reason: "Marked as a transfer",
          confidence: "high",
        };
      }
      p.needsReview = false;
      updated += p.txnCount;
    }
    return delay({ updated, markedTransfer: input.markTransfer ? updated : 0, skippedManual: 0, ruleId: 1 });
  }
  return request<ClassifyPayerResult>("/income/classify", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function mergePayers(
  name: string,
  strings: string[],
  notes?: string | null,
): Promise<PayerAlias> {
  if (USE_MOCK) {
    const normalised = [...new Set(strings.map((s) => s.toUpperCase().trim()).filter(Boolean))];
    const existing = mockAliasState.find((a) => a.name === name);
    if (existing) {
      existing.strings = [...new Set([...existing.strings, ...normalised])];
      return delay({ ...existing });
    }
    const alias: PayerAlias = {
      id: (mockAliasState.reduce((m, a) => Math.max(m, a.id), 0) || 0) + 1,
      name,
      notes: notes ?? null,
      strings: normalised,
    };
    mockAliasState.push(alias);
    return delay({ ...alias });
  }
  return request<PayerAlias>("/income/merge", {
    method: "POST",
    body: JSON.stringify({ name, strings, notes: notes ?? null }),
  });
}

export async function deletePayerAlias(id: number): Promise<void> {
  if (USE_MOCK) {
    const i = mockAliasState.findIndex((a) => a.id === id);
    if (i >= 0) mockAliasState.splice(i, 1);
    return delay(undefined);
  }
  await request<{ ok: true }>(`/income/aliases/${id}`, { method: "DELETE" });
}

// Typed client for the Budgets endpoints (GET /budgets and PUT /budgets).
// Mirrors the pattern in lib/api.ts: one place per endpoint, session cookie
// always sent, and a mock-mode branch (NEXT_PUBLIC_USE_MOCK=1) that serves the
// synthetic lib/budgets-mock.ts data (computed with lib/budgets-math.ts), so the
// UI and the desktop-first Playwright run work without a database.
import { ApiError } from "./api";
import { buildMockBudgets, DEFAULT_BUDGETS } from "./budgets-mock";
import type { BudgetInput, BudgetsResponse } from "./budgets-types";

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

// Mutable mock budget amounts so set / clear behave realistically in mock mode.
const mockAmounts: Record<string, number> = { ...DEFAULT_BUDGETS };

export async function getBudgets(): Promise<BudgetsResponse> {
  if (USE_MOCK) return delay(buildMockBudgets(mockAmounts));
  return request<BudgetsResponse>("/budgets");
}

export async function setBudget(input: BudgetInput): Promise<void> {
  if (USE_MOCK) {
    const key = input.categoryId == null ? "overall" : String(input.categoryId);
    if (input.amountCents <= 0) delete mockAmounts[key];
    else mockAmounts[key] = input.amountCents;
    return delay(undefined);
  }
  await request<{ ok: true }>("/budgets", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

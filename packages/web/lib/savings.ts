// Typed client for the Savings goals endpoints (GET/POST/PATCH/DELETE
// /savings/goals and POST /savings/solve). Mirrors the pattern in lib/api.ts:
// one place per endpoint, session cookie always sent, and a mock-mode branch
// (NEXT_PUBLIC_USE_MOCK=1) that serves the synthetic lib/savings-mock.ts data
// and projects with lib/savings-math.ts, so the UI and the desktop-first
// Playwright run work without a database.
import { ApiError } from "./api";
import { mockSavings } from "./savings-mock";
import { computeProjection, type GoalMathInput, type Projection } from "./savings-math";
import type { GoalInput, SavingsGoal, SavingsGoalsResponse } from "./savings-types";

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

// Mutable mock state so create / edit / delete behave realistically in mock mode.
const mockState: SavingsGoalsResponse = structuredClone(mockSavings);
let mockSeq = mockState.goals.reduce((m, g) => Math.max(m, g.id), 0);

function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

/** Resolve the current amount and linked-account rows for a mock goal input. */
function resolveMockLink(accountIds: number[], manualCurrentCents: number) {
  const linkedAccounts = accountIds
    .map((id) => mockState.accounts.find((a) => a.id === id))
    .filter((a): a is (typeof mockState.accounts)[number] => a !== undefined);
  const linkedFromAccounts = linkedAccounts.length > 0;
  const resolvedCurrentCents = linkedFromAccounts
    ? linkedAccounts.reduce((s, a) => s + (a.balanceCadCents ?? 0), 0)
    : manualCurrentCents;
  return { linkedAccounts, linkedFromAccounts, resolvedCurrentCents };
}

function mockGoal(id: number, input: GoalInput): SavingsGoal {
  const { linkedAccounts, linkedFromAccounts, resolvedCurrentCents } = resolveMockLink(
    input.accountIds,
    input.currentAmountCents,
  );
  const startMonth = input.startMonth ?? currentMonth();
  const projection = computeProjection({
    targetAmountCents: input.targetAmountCents,
    currentAmountCents: resolvedCurrentCents,
    expectedReturnBps: input.expectedReturnBps,
    startMonth,
    mode: input.mode,
    targetDate: input.targetDate,
    monthlyContributionCents: input.monthlyContributionCents,
  });
  return {
    id,
    name: input.name,
    targetAmountCents: input.targetAmountCents,
    currentAmountCents: input.currentAmountCents,
    resolvedCurrentCents,
    linkedFromAccounts,
    mode: input.mode,
    targetDate: input.targetDate ?? null,
    monthlyContributionCents: input.monthlyContributionCents ?? null,
    expectedReturnBps: input.expectedReturnBps,
    startMonth,
    currency: input.currency,
    accountIds: input.accountIds,
    linkedAccounts,
    projection,
    trackingStatus: null,
  };
}

export async function getSavingsGoals(): Promise<SavingsGoalsResponse> {
  if (USE_MOCK) return delay(structuredClone(mockState));
  return request<SavingsGoalsResponse>("/savings/goals");
}

export async function createSavingsGoal(input: GoalInput): Promise<SavingsGoal> {
  if (USE_MOCK) {
    const goal = mockGoal(++mockSeq, input);
    mockState.goals.push(goal);
    return delay(structuredClone(goal));
  }
  return request<SavingsGoal>("/savings/goals", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function updateSavingsGoal(id: number, input: GoalInput): Promise<SavingsGoal> {
  if (USE_MOCK) {
    const i = mockState.goals.findIndex((g) => g.id === id);
    if (i < 0) throw new ApiError(404, "Goal not found");
    const goal = mockGoal(id, input);
    mockState.goals[i] = goal;
    return delay(structuredClone(goal));
  }
  return request<SavingsGoal>(`/savings/goals/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function deleteSavingsGoal(id: number): Promise<void> {
  if (USE_MOCK) {
    const i = mockState.goals.findIndex((g) => g.id === id);
    if (i >= 0) mockState.goals.splice(i, 1);
    return delay(undefined);
  }
  await request<{ ok: true }>(`/savings/goals/${id}`, { method: "DELETE" });
}

/**
 * Project arbitrary inputs for the live calculator. Computed locally everywhere
 * (so the two modes update instantly as the user types); the API's POST
 * /savings/solve applies the identical maths for saved goals.
 */
export function solveSavings(input: GoalMathInput): Projection {
  return computeProjection(input);
}

// Typed client for the mortgage calculator endpoints (POST /mortgage/calculate,
// the 'use my mortgage' prefill and saved-scenario CRUD). Mirrors lib/api.ts:
// one place per endpoint, session cookie always sent, and a mock-mode branch
// (NEXT_PUBLIC_USE_MOCK=1) that serves synthetic lib/mortgage-mock.ts data so
// the UI and the Playwright run work without a database.
import { ApiError } from "./api";
import { mockCalculate, mockPrefill } from "./mortgage-mock";
import type {
  MortgageInput,
  MortgagePrefill,
  MortgageResult,
  MortgageScenario,
} from "./mortgage-types";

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
  return new Promise((resolve) => setTimeout(() => resolve(value), 30));
}

// Mutable mock scenario store so save/delete behave in mock mode.
const mockScenarios: MortgageScenario[] = [];
let mockScenarioSeq = 0;

export async function calculateMortgage(input: MortgageInput): Promise<MortgageResult> {
  if (USE_MOCK) return delay(mockCalculate(input));
  return request<MortgageResult>("/mortgage/calculate", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function getMortgagePrefill(): Promise<MortgagePrefill> {
  if (USE_MOCK) return delay({ ...mockPrefill });
  return request<MortgagePrefill>("/mortgage/prefill");
}

export async function getScenarios(): Promise<MortgageScenario[]> {
  if (USE_MOCK) return delay(mockScenarios.map((s) => ({ ...s })));
  const { scenarios } = await request<{ scenarios: MortgageScenario[] }>("/mortgage/scenarios");
  return scenarios;
}

export async function saveScenario(name: string, input: MortgageInput): Promise<MortgageScenario> {
  if (USE_MOCK) {
    const now = new Date().toISOString();
    const scenario: MortgageScenario = { id: ++mockScenarioSeq, name, input, createdAt: now, updatedAt: now };
    mockScenarios.unshift(scenario);
    return delay({ ...scenario });
  }
  return request<MortgageScenario>("/mortgage/scenarios", {
    method: "POST",
    body: JSON.stringify({ name, input }),
  });
}

export async function deleteScenario(id: number): Promise<void> {
  if (USE_MOCK) {
    const idx = mockScenarios.findIndex((s) => s.id === id);
    if (idx >= 0) mockScenarios.splice(idx, 1);
    return delay(undefined);
  }
  await request<{ ok: true }>(`/mortgage/scenarios/${id}`, { method: "DELETE" });
}

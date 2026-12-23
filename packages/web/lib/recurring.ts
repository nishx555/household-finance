// Typed client for the Recurring endpoints (GET /recurring and POST
// /recurring/override). Mirrors the pattern in lib/api.ts: one place per
// endpoint, session cookie always sent, and a mock-mode branch
// (NEXT_PUBLIC_USE_MOCK=1) that serves the synthetic lib/recurring-mock.ts data
// and derives the upcoming list / summary locally, so the UI and the
// desktop-first Playwright run work without a database.
import { ApiError } from "./api";
import { mockRecurringItems } from "./recurring-mock";
import type {
  Cadence,
  OverrideInput,
  RecurringItem,
  RecurringResponse,
  RecurringSummary,
  UpcomingCharge,
} from "./recurring-types";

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

// Mutable mock state so confirm / ignore / rename behave realistically.
const mockItems: RecurringItem[] = mockRecurringItems.map((i) => ({ ...i }));

// Staleness cutoff per cadence (one full period + grace, in days), mirroring the
// API's recurring-math drop rule: an item whose next expected charge is further
// in the past than this has effectively been cancelled and ages out.
const STALE_CUTOFF_DAYS: Record<Cadence, number> = {
  weekly: 11,
  monthly: 37,
  quarterly: 111,
  yearly: 410,
};

function isStale(item: RecurringItem): boolean {
  return item.daysUntilNext < -STALE_CUTOFF_DAYS[item.cadence];
}

/** Derive the next-30-days upcoming list (ignored items excluded), soonest first. */
function deriveUpcoming(items: RecurringItem[]): UpcomingCharge[] {
  return items
    .filter((i) => i.decision !== "ignored" && i.daysUntilNext <= 30)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate))
    .map((i) => ({
      key: i.key,
      name: i.name,
      nextDate: i.nextDate,
      amountCents: i.typicalAmountCents,
      currency: i.currency,
      cadence: i.cadence,
      status: i.status,
    }));
}

function deriveSummary(items: RecurringItem[]): RecurringSummary {
  const visible = items.filter((i) => i.decision !== "ignored");
  const cad = visible.filter((i) => i.currency === "CAD");
  return {
    monthlyTotalCents: cad.reduce((s, i) => s + Math.round(i.yearlyCostCents / 12), 0),
    yearlyTotalCents: cad.reduce((s, i) => s + i.yearlyCostCents, 0),
    trackedCount: visible.length,
    dueSoonCount: visible.filter((i) => i.status === "due_soon").length,
    overdueCount: visible.filter((i) => i.status === "overdue").length,
  };
}

function mockResponse(): RecurringResponse {
  // Drop aged-out (long-cancelled) items just as the API detection does.
  const items = mockItems.map((i) => ({ ...i })).filter((i) => !isStale(i));
  return { items, upcoming: deriveUpcoming(items), summary: deriveSummary(items) };
}

export async function getRecurring(): Promise<RecurringResponse> {
  if (USE_MOCK) return delay(mockResponse());
  return request<RecurringResponse>("/recurring");
}

export async function setRecurringOverride(input: OverrideInput): Promise<void> {
  if (USE_MOCK) {
    const item = mockItems.find((i) => i.key === input.key);
    if (!item) throw new ApiError(404, "Item not found");
    if (input.decision !== undefined) item.decision = input.decision;
    if (input.displayName !== undefined) {
      const trimmed = input.displayName?.trim() ?? "";
      item.displayName = trimmed === "" ? null : trimmed;
      item.name = item.displayName ?? item.label;
    }
    return delay(undefined);
  }
  await request<unknown>("/recurring/override", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

// Typed client for the "Needs review" + "Learn from me" endpoints. Mirrors the
// pattern in lib/api.ts: one place per endpoint, session cookie always sent,
// and a mock-mode branch (NEXT_PUBLIC_USE_MOCK=1) that serves the synthetic
// lib/review-mock.ts data so the UI and the Playwright run work without a DB.
import { ApiError } from "./api";
import { mockReviewGroups } from "./review-mock";
import type {
  ApplySimilarInput,
  ApplySimilarResult,
  ReviewGroup,
  ReviewGroupsResponse,
  ReviewPreview,
} from "./review-types";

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

// Mutable mock state so categorise-all / create-rule behave realistically.
const mockGroups: ReviewGroup[] = mockReviewGroups.map((g) => ({ ...g }));

function mockMatchCount(pattern: string): number {
  const p = pattern.toLowerCase();
  return mockGroups
    .filter((g) => g.key.toLowerCase().includes(p) || p.includes(g.key.toLowerCase()))
    .reduce((n, g) => n + g.count, 0);
}

export async function getReviewGroups(limit = 50): Promise<ReviewGroupsResponse> {
  if (USE_MOCK) {
    const groups = mockGroups.slice(0, limit);
    return delay({
      groups,
      totalUncategorizedCount: mockGroups.reduce((n, g) => n + g.count, 0),
      totalUncategorizedCents: mockGroups.reduce((n, g) => n + g.totalCents, 0),
    });
  }
  return request<ReviewGroupsResponse>(`/review/groups?limit=${limit}`);
}

export async function previewSimilar(input: {
  field?: ApplySimilarInput["field"];
  matchType?: ApplySimilarInput["matchType"];
  pattern: string;
}): Promise<ReviewPreview> {
  if (USE_MOCK) {
    const matched = mockMatchCount(input.pattern);
    return delay({ matched, applicable: matched, skippedManual: 0, sample: [] });
  }
  return request<ReviewPreview>("/review/preview", {
    method: "POST",
    body: JSON.stringify({
      field: input.field ?? "description",
      matchType: input.matchType ?? "contains",
      pattern: input.pattern,
    }),
  });
}

export async function applySimilar(input: ApplySimilarInput): Promise<ApplySimilarResult> {
  if (USE_MOCK) {
    const p = input.pattern.toLowerCase();
    let updated = 0;
    for (let i = mockGroups.length - 1; i >= 0; i--) {
      const key = mockGroups[i]!.key.toLowerCase();
      if (key.includes(p) || p.includes(key)) {
        updated += mockGroups[i]!.count;
        mockGroups.splice(i, 1);
      }
    }
    return delay({ updated, skippedManual: 0, ruleId: input.createRule ? 1 : null });
  }
  return request<ApplySimilarResult>("/review/apply", {
    method: "POST",
    body: JSON.stringify({
      field: input.field ?? "description",
      matchType: input.matchType ?? "contains",
      pattern: input.pattern,
      categoryId: input.categoryId,
      createRule: input.createRule ?? false,
      priority: input.priority ?? 100,
    }),
  });
}

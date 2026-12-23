// Synthetic, fully redacted sample data for the Budgets page, used when
// NEXT_PUBLIC_USE_MOCK=1 (the desktop-first Playwright run and local UI dev).
// Every category name and amount here is invented; none of it is real. A fixed
// "now" (2026-06, mid-month) keeps the projection and status deterministic in
// mock mode, and the month-by-month history gives the charts real bar heights.
// The lines are computed with the same maths the page and API use.
import {
  budgetStatus,
  projectMonthEnd,
  suggestedBudgets,
  addMonths,
  type BudgetHistoryPoint,
} from "./budgets-math";
import type { AvailableCategory, BudgetLine, BudgetsResponse } from "./budgets-types";

const MOCK_MONTH = "2026-06";
const MOCK_DAY = 15;
const MOCK_DAYS = 30;
const HISTORY_MONTHS = 12;

interface MockCat {
  id: number;
  name: string;
  /** A typical full month of spend (every past month in the history). */
  monthly: number;
  /** Spend so far in the current (incomplete) month. */
  current: number;
}

const CATS: MockCat[] = [
  { id: 201, name: "Groceries", monthly: 80_000, current: 50_000 },
  { id: 202, name: "Dining out", monthly: 40_000, current: 35_000 },
  { id: 203, name: "Transport", monthly: 20_000, current: 8_000 },
  { id: 204, name: "Utilities", monthly: 25_000, current: 10_000 },
  { id: 205, name: "Subscriptions", monthly: 6_000, current: 6_000 },
];

const AVAILABLE: AvailableCategory[] = [
  { id: 206, name: "Fuel" },
  { id: 207, name: "Health" },
];

// Default saved budgets, keyed by category id as a string ("overall" = the
// overall monthly budget). Utilities (204) is deliberately left unbudgeted.
export const DEFAULT_BUDGETS: Record<string, number> = {
  "201": 85_000,
  "202": 30_000,
  "203": 30_000,
  "205": 15_000,
  overall: 250_000,
};

function historyFor(monthly: number, current: number): BudgetHistoryPoint[] {
  const points: BudgetHistoryPoint[] = [];
  for (let k = HISTORY_MONTHS; k >= 1; k--) {
    points.push({ month: addMonths(MOCK_MONTH, -k), spentCents: monthly });
  }
  points.push({ month: MOCK_MONTH, spentCents: current });
  return points;
}

function lineFor(
  categoryId: number | null,
  name: string | null,
  history: BudgetHistoryPoint[],
  budgetCents: number | null,
): BudgetLine {
  const spentCents = history.find((h) => h.month === MOCK_MONTH)?.spentCents ?? 0;
  const projectedCents = projectMonthEnd(spentCents, MOCK_DAY, MOCK_DAYS);
  return {
    categoryId,
    categoryName: name,
    budgetId: budgetCents == null ? null : (categoryId ?? 0) + 9000,
    budgetCents,
    spentCents,
    projectedCents,
    remainingCents: budgetCents == null ? null : budgetCents - spentCents,
    status: budgetStatus(spentCents, projectedCents, budgetCents),
    suggested: suggestedBudgets(history, MOCK_MONTH),
    history,
  };
}

/** Build the whole Budgets response from a map of saved budget amounts. */
export function buildMockBudgets(amounts: Record<string, number>): BudgetsResponse {
  const categories = CATS.map((cat) => {
    const history = historyFor(cat.monthly, cat.current);
    const budget = amounts[String(cat.id)];
    return lineFor(cat.id, cat.name, history, budget ?? null);
  });

  // Overall history = the sum of every category's spend per month.
  const overallByMonth = new Map<string, number>();
  for (const cat of CATS) {
    for (const point of historyFor(cat.monthly, cat.current)) {
      overallByMonth.set(point.month, (overallByMonth.get(point.month) ?? 0) + point.spentCents);
    }
  }
  const overallHistory = [...overallByMonth.entries()]
    .map(([month, spentCents]) => ({ month, spentCents }))
    .sort((a, b) => a.month.localeCompare(b.month));
  const overall = lineFor(null, null, overallHistory, amounts.overall ?? null);

  return {
    month: MOCK_MONTH,
    currency: "CAD",
    dayOfMonth: MOCK_DAY,
    daysInMonth: MOCK_DAYS,
    overall,
    categories,
    availableCategories: AVAILABLE,
  };
}

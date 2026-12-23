// Budgets maths. Pure, integer-cents and exported for unit tests; the web copy
// (packages/web/lib/budgets-math.ts) is identical so the page and the API agree.
// A budget line compares the current month's spend-to-date against a monthly
// limit, projects the month-end figure from the elapsed fraction of the month,
// and derives a status. Suggested budgets are trailing monthly averages of the
// user's own living-expense spend. Money is integer cents throughout.

export type BudgetStatus = "none" | "on_track" | "at_risk" | "over";

export interface BudgetHistoryPoint {
  month: string;
  spentCents: number;
}

/** Parse "YYYY-MM" into a month index (year*12 + monthIndex0). */
function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return (y ?? 0) * 12 + ((m ?? 1) - 1);
}

/** "YYYY-MM" plus n whole months (n may be negative). */
export function addMonths(ym: string, n: number): string {
  const total = monthIndex(ym) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/**
 * Project the month-end spend from spend-to-date and the elapsed days: scale the
 * running total up by the fraction of the month still to come. Once the month is
 * complete (dayOfMonth >= daysInMonth) the projection is just the actual spend.
 */
export function projectMonthEnd(
  spentCents: number,
  dayOfMonth: number,
  daysInMonth: number,
): number {
  if (dayOfMonth <= 0 || daysInMonth <= 0) return spentCents;
  if (dayOfMonth >= daysInMonth) return spentCents;
  return Math.round((spentCents / dayOfMonth) * daysInMonth);
}

/**
 * Status of a budget line: 'none' when no budget is set, 'over' once spend-to-
 * date already exceeds the budget, 'at_risk' when the projected month-end would
 * exceed it, otherwise 'on_track'.
 */
export function budgetStatus(
  spentCents: number,
  projectedCents: number,
  budgetCents: number | null,
): BudgetStatus {
  if (budgetCents == null) return "none";
  if (spentCents > budgetCents) return "over";
  if (projectedCents > budgetCents) return "at_risk";
  return "on_track";
}

/**
 * Average monthly spend over the `n` whole months immediately before
 * `beforeMonth` (the current, incomplete month is excluded). Months with no
 * spend count as zero. Negative averages (net refunds) are clamped to zero, so
 * a suggested budget is never negative.
 */
export function trailingAverage(
  history: BudgetHistoryPoint[],
  beforeMonth: string,
  n: number,
): number {
  if (n <= 0) return 0;
  const byMonth = new Map(history.map((h) => [h.month, h.spentCents]));
  let sum = 0;
  for (let k = 1; k <= n; k++) {
    sum += byMonth.get(addMonths(beforeMonth, -k)) ?? 0;
  }
  return Math.max(0, Math.round(sum / n));
}

export interface SuggestedBudgets {
  m3: number;
  m6: number;
  m12: number;
}

/** The 3 / 6 / 12-month trailing averages used as suggested budgets. */
export function suggestedBudgets(
  history: BudgetHistoryPoint[],
  beforeMonth: string,
): SuggestedBudgets {
  return {
    m3: trailingAverage(history, beforeMonth, 3),
    m6: trailingAverage(history, beforeMonth, 6),
    m12: trailingAverage(history, beforeMonth, 12),
  };
}

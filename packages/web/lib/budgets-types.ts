// Types for the Budgets page (/budgets). These mirror the budgets route Zod
// schemas in packages/api (src/budgets-schemas.ts). Kept separate from the
// shared lib/types.ts so the feature stays self-contained.
import type { BudgetHistoryPoint, BudgetStatus, SuggestedBudgets } from "./budgets-math";
export type { BudgetHistoryPoint, BudgetStatus, SuggestedBudgets } from "./budgets-math";

// One row of the Budgets page: the overall line (categoryId null) or a category.
export interface BudgetLine {
  categoryId: number | null;
  categoryName: string | null;
  budgetId: number | null;
  budgetCents: number | null;
  spentCents: number;
  projectedCents: number;
  remainingCents: number | null;
  status: BudgetStatus;
  suggested: SuggestedBudgets;
  history: BudgetHistoryPoint[];
}

export interface AvailableCategory {
  id: number;
  name: string;
}

export interface BudgetsResponse {
  month: string;
  currency: string;
  dayOfMonth: number;
  daysInMonth: number;
  overall: BudgetLine;
  categories: BudgetLine[];
  availableCategories: AvailableCategory[];
}

// PUT /budgets payload: set or clear a budget (categoryId null = overall,
// amountCents 0 = clear).
export interface BudgetInput {
  categoryId: number | null;
  amountCents: number;
  currency?: string;
}

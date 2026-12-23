// Zod schemas for the Budgets page (GET /budgets and PUT /budgets). Kept in
// their own module so the route is self-contained; the GET response the route
// returns is parsed through budgetsResponse before it leaves the API. Money is
// integer cents.
import { z } from "zod";

export const budgetStatusEnum = z.enum(["none", "on_track", "at_risk", "over"]);

const monthString = z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM");

export const budgetHistoryPoint = z.object({
  month: monthString,
  spentCents: z.number().int(),
});

export const suggestedBudgets = z.object({
  m3: z.number().int(),
  m6: z.number().int(),
  m12: z.number().int(),
});

// One row of the Budgets page: the overall line (categoryId null) or a category.
export const budgetLine = z.object({
  categoryId: z.number().int().nullable(),
  categoryName: z.string().nullable(),
  budgetId: z.number().int().nullable(),
  budgetCents: z.number().int().nullable(),
  spentCents: z.number().int(),
  projectedCents: z.number().int(),
  remainingCents: z.number().int().nullable(),
  status: budgetStatusEnum,
  suggested: suggestedBudgets,
  history: z.array(budgetHistoryPoint),
});

export const availableCategory = z.object({
  id: z.number().int(),
  name: z.string(),
});

export const budgetsResponse = z.object({
  month: monthString,
  currency: z.string(),
  dayOfMonth: z.number().int(),
  daysInMonth: z.number().int(),
  overall: budgetLine,
  categories: z.array(budgetLine),
  availableCategories: z.array(availableCategory),
});

// PUT /budgets: set (upsert) or clear a budget. categoryId null is the overall
// monthly budget; amountCents 0 clears whichever budget the categoryId names.
export const putBudgetRequest = z.object({
  categoryId: z.number().int().nullable(),
  amountCents: z.number().int().min(0),
  currency: z.string().length(3).default("CAD"),
});

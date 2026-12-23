// Budgets (GET /budgets page data, PUT /budgets to set a budget). Monthly
// budgets per category plus an optional overall monthly budget, stored in the
// budgets table. Spend is read from v_txn_facts (overview_class = 'spending',
// net_cad_amount_cents), the single classifier the Overview and Spending pages
// use, so the figures agree everywhere: own-account transfers, card payments,
// investments, debt, FX and one-offs are already excluded, and refunds subtract.
//
// The route pivots the view into a per-month, per-category spend history, then
// builds one budget line per budgeted/active category plus the overall line:
// current-month spend, a projected month-end figure, an on-track / at-risk /
// over status, and suggested budgets from the user's 3/6/12-month averages.
// Money is integer cents throughout.
import { asc, eq, isNull, sql } from "drizzle-orm";
import { bigint, date, integer, pgView, text } from "drizzle-orm/pg-core";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import {
  budgetStatus,
  projectMonthEnd,
  suggestedBudgets,
  type BudgetHistoryPoint,
} from "./budgets-math.js";
import { budgetsResponse, putBudgetRequest } from "./budgets-schemas.js";

/** The columns of the existing v_txn_facts view this route reads. */
const txnFacts = pgView("v_txn_facts", {
  postedDate: date("posted_date"),
  month: text("month"),
  categoryId: integer("category_id"),
  categoryName: text("category_name"),
  overviewClass: text("overview_class"),
  netCadAmountCents: bigint("net_cad_amount_cents", { mode: "number" }),
}).existing();

/** Current month "YYYY-MM" in local time, with day-of-month and days-in-month. */
function monthContext(now = new Date()) {
  const year = now.getFullYear();
  const month = now.getMonth(); // 0-based
  const monthStr = `${year}-${String(month + 1).padStart(2, "0")}`;
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const dayOfMonth = now.getDate();
  return { month: monthStr, dayOfMonth, daysInMonth };
}

type SpendRow = {
  month: string;
  categoryId: number | null;
  categoryName: string | null;
  totalCents: number;
};

/** Build a sorted month-by-month history from a map of month -> cents. */
function toHistory(byMonth: Map<string, number>): BudgetHistoryPoint[] {
  return [...byMonth.entries()]
    .map(([month, spentCents]) => ({ month, spentCents }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

export function createBudgetsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const { month, dayOfMonth, daysInMonth } = monthContext();

    // Living-expense spend per month per category, in CAD.
    const rawRows = await db
      .select({
        month: txnFacts.month,
        categoryId: txnFacts.categoryId,
        categoryName: txnFacts.categoryName,
        totalCents: sql<string>`coalesce(sum(${txnFacts.netCadAmountCents}), 0)`,
      })
      .from(txnFacts)
      .where(eq(txnFacts.overviewClass, "spending"))
      .groupBy(txnFacts.month, txnFacts.categoryId, txnFacts.categoryName);

    const rows: SpendRow[] = rawRows
      .map((r) => ({
        month: r.month ?? "",
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        totalCents: Number(r.totalCents),
      }))
      .filter((r) => r.month !== "");

    // Per-category spend history (only real categories) + the overall history
    // (every month's total, including uncategorised spend).
    const perCategory = new Map<number, { name: string; byMonth: Map<string, number> }>();
    const overallByMonth = new Map<string, number>();
    for (const r of rows) {
      overallByMonth.set(r.month, (overallByMonth.get(r.month) ?? 0) + r.totalCents);
      if (r.categoryId == null) continue;
      let entry = perCategory.get(r.categoryId);
      if (!entry) {
        entry = { name: r.categoryName ?? "Uncategorized", byMonth: new Map() };
        perCategory.set(r.categoryId, entry);
      }
      entry.byMonth.set(r.month, (entry.byMonth.get(r.month) ?? 0) + r.totalCents);
    }

    // Saved budgets, keyed by category id (null key = the overall budget).
    const budgetRows = await db.select().from(schema.budgets);
    const budgetByCategory = new Map<number, (typeof budgetRows)[number]>();
    let overallBudget: (typeof budgetRows)[number] | undefined;
    for (const b of budgetRows) {
      if (b.categoryId == null) overallBudget = b;
      else budgetByCategory.set(b.categoryId, b);
    }

    // Spending categories (for the names and the "add a budget" picker).
    const spendingCategories = await db
      .select({ id: schema.categories.id, name: schema.categories.name })
      .from(schema.categories)
      .where(eq(schema.categories.kind, "spending"))
      .orderBy(asc(schema.categories.name));
    const categoryName = new Map(spendingCategories.map((cat) => [cat.id, cat.name]));

    function lineFor(
      categoryId: number | null,
      name: string | null,
      byMonth: Map<string, number>,
      budget: (typeof budgetRows)[number] | undefined,
    ) {
      const history = toHistory(byMonth);
      const spentCents = byMonth.get(month) ?? 0;
      const budgetCents = budget?.amountCents ?? null;
      const projectedCents = projectMonthEnd(spentCents, dayOfMonth, daysInMonth);
      return {
        categoryId,
        categoryName: name,
        budgetId: budget?.id ?? null,
        budgetCents,
        spentCents,
        projectedCents,
        remainingCents: budgetCents == null ? null : budgetCents - spentCents,
        status: budgetStatus(spentCents, projectedCents, budgetCents),
        suggested: suggestedBudgets(history, month),
        history,
      };
    }

    const overall = lineFor(null, null, overallByMonth, overallBudget);

    // One line per category that has a budget or any spend history.
    const lineCategoryIds = new Set<number>([...perCategory.keys(), ...budgetByCategory.keys()]);
    const categories = [...lineCategoryIds]
      .map((id) =>
        lineFor(
          id,
          categoryName.get(id) ?? perCategory.get(id)?.name ?? "Uncategorized",
          perCategory.get(id)?.byMonth ?? new Map<string, number>(),
          budgetByCategory.get(id),
        ),
      )
      .sort(
        (a, b) =>
          b.spentCents - a.spentCents || (a.categoryName ?? "").localeCompare(b.categoryName ?? ""),
      );

    // Spending categories not already shown as a line, for the add picker.
    const availableCategories = spendingCategories
      .filter((cat) => !lineCategoryIds.has(cat.id))
      .map((cat) => ({ id: cat.id, name: cat.name }));

    return c.json(
      budgetsResponse.parse({
        month,
        currency: overall.budgetCents != null ? (overallBudget?.currency ?? "CAD") : "CAD",
        dayOfMonth,
        daysInMonth,
        overall,
        categories,
        availableCategories,
      }),
    );
  });

  // Set (upsert) or clear a budget. amountCents 0 clears it.
  app.put("/", zValidator("json", putBudgetRequest), async (c) => {
    const { categoryId, amountCents, currency } = c.req.valid("json");

    if (categoryId != null) {
      const [cat] = await db
        .select({ id: schema.categories.id })
        .from(schema.categories)
        .where(eq(schema.categories.id, categoryId))
        .limit(1);
      if (!cat) return c.json({ error: "unknown category" }, 400);
    }

    const whereCat =
      categoryId == null
        ? isNull(schema.budgets.categoryId)
        : eq(schema.budgets.categoryId, categoryId);

    if (amountCents === 0) {
      await db.delete(schema.budgets).where(whereCat);
      return c.json({ ok: true, cleared: true });
    }

    const [existing] = await db.select().from(schema.budgets).where(whereCat).limit(1);
    if (existing) {
      await db
        .update(schema.budgets)
        .set({ amountCents, currency, updatedAt: new Date() })
        .where(eq(schema.budgets.id, existing.id));
    } else {
      await db.insert(schema.budgets).values({ categoryId, amountCents, currency });
    }
    return c.json({ ok: true });
  });

  return app;
}

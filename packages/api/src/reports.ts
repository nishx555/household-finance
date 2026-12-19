// GET /reports/sections: the data behind the Bills page's income / expenses /
// travel / shopping / recurring sections. All of it reads the reporting views
// built in migration 0001 (v_income_by_source, v_monthly_by_category,
// v_travel_monthly, v_shopping_monthly, v_monthly_by_merchant). Own-account
// transfers and credit-card payments are already excluded by those views, so
// income and expense totals never double count. Each series carries a drilldown
// hint (a categoryId and/or a description search) the UI turns into a link to
// the filtered transactions list.
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { reportsResponse } from "./schemas.js";

interface Series {
  key: string;
  label: string;
  categoryId: number | null;
  search: string | null;
  totalCents: number;
  points: { month: string; amountCents: number }[];
}

const MAX_INCOME_SOURCES = 12;
const MAX_RECURRING = 15;
const RECURRING_MIN_MONTHS = 6;

function sortPoints(points: { month: string; amountCents: number }[]) {
  return [...points].sort((a, b) => a.month.localeCompare(b.month));
}

export async function computeReports(db: Database) {
  const categories = await db
    .select({ id: schema.categories.id, name: schema.categories.name })
    .from(schema.categories);
  const categoryIdByName = new Map(categories.map((c) => [c.name, c.id]));

  // --- Income by source (keep the top sources; bucket the long tail) ---
  const incomeRows = await db
    .select({
      month: schema.vIncomeBySource.month,
      source: schema.vIncomeBySource.source,
      incomeCents: schema.vIncomeBySource.incomeCents,
    })
    .from(schema.vIncomeBySource);
  const incomeBySourceMap = new Map<string, Series>();
  for (const r of incomeRows) {
    const label = r.source ?? "Unknown";
    let s = incomeBySourceMap.get(label);
    if (!s) {
      s = {
        key: `inc:${label}`,
        label,
        categoryId: null,
        search: label,
        totalCents: 0,
        points: [],
      };
      incomeBySourceMap.set(label, s);
    }
    s.totalCents += r.incomeCents;
    s.points.push({ month: r.month, amountCents: r.incomeCents });
  }
  const incomeSorted = [...incomeBySourceMap.values()].sort((a, b) => b.totalCents - a.totalCents);
  const incomeTop = incomeSorted.slice(0, MAX_INCOME_SOURCES);
  const incomeRest = incomeSorted.slice(MAX_INCOME_SOURCES);
  if (incomeRest.length > 0) {
    const otherByMonth = new Map<string, number>();
    let total = 0;
    for (const s of incomeRest) {
      total += s.totalCents;
      for (const p of s.points)
        otherByMonth.set(p.month, (otherByMonth.get(p.month) ?? 0) + p.amountCents);
    }
    incomeTop.push({
      key: "inc:__other",
      label: "Other income",
      categoryId: null,
      search: null,
      totalCents: total,
      points: [...otherByMonth.entries()].map(([month, amountCents]) => ({ month, amountCents })),
    });
  }
  const incomeBySource = incomeTop.map((s) => ({ ...s, points: sortPoints(s.points) }));

  // --- Expenses by category (spending-kind categories only) ---
  const categoryRows = await db
    .select({
      month: schema.vMonthlyByCategory.month,
      categoryId: schema.vMonthlyByCategory.categoryId,
      categoryName: schema.vMonthlyByCategory.categoryName,
      categoryKind: schema.vMonthlyByCategory.categoryKind,
      spendingCents: schema.vMonthlyByCategory.spendingCents,
    })
    .from(schema.vMonthlyByCategory);
  const expenseMap = new Map<string, Series>();
  for (const r of categoryRows) {
    if (r.spendingCents <= 0) continue;
    if (r.categoryKind && r.categoryKind !== "spending") continue; // income/transfer/ignore excluded
    const label = r.categoryName ?? "Uncategorized";
    let s = expenseMap.get(label);
    if (!s) {
      s = {
        key: `cat:${label}`,
        label,
        categoryId: r.categoryId ?? null,
        search: null,
        totalCents: 0,
        points: [],
      };
      expenseMap.set(label, s);
    }
    s.totalCents += r.spendingCents;
    s.points.push({ month: r.month, amountCents: r.spendingCents });
  }
  const expensesByCategory = [...expenseMap.values()]
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((s) => ({ ...s, points: sortPoints(s.points) }));

  // --- Travel (its own section) ---
  const travelRows = await db
    .select({
      month: schema.vTravelMonthly.month,
      spendingCents: schema.vTravelMonthly.spendingCents,
    })
    .from(schema.vTravelMonthly);
  const travelPoints = sortPoints(
    travelRows.map((r) => ({ month: r.month, amountCents: r.spendingCents })),
  );
  const travel: Series[] =
    travelPoints.length > 0
      ? [
          {
            key: "travel",
            label: "Travel",
            categoryId: categoryIdByName.get("Travel") ?? null,
            search: null,
            totalCents: travelPoints.reduce((s, p) => s + p.amountCents, 0),
            points: travelPoints,
          },
        ]
      : [];

  // --- Shopping / Electronics (its own section) ---
  const shoppingRows = await db
    .select({
      month: schema.vShoppingMonthly.month,
      categoryName: schema.vShoppingMonthly.categoryName,
      spendingCents: schema.vShoppingMonthly.spendingCents,
    })
    .from(schema.vShoppingMonthly);
  const shoppingMap = new Map<string, Series>();
  for (const r of shoppingRows) {
    const label = r.categoryName ?? "Shopping";
    let s = shoppingMap.get(label);
    if (!s) {
      s = {
        key: `shop:${label}`,
        label,
        categoryId: categoryIdByName.get(label) ?? null,
        search: null,
        totalCents: 0,
        points: [],
      };
      shoppingMap.set(label, s);
    }
    s.totalCents += r.spendingCents;
    s.points.push({ month: r.month, amountCents: r.spendingCents });
  }
  const shopping = [...shoppingMap.values()]
    .sort((a, b) => b.totalCents - a.totalCents)
    .map((s) => ({ ...s, points: sortPoints(s.points) }));

  // --- Recurring bills detected from transactions (merchant in many months) ---
  const merchantRows = await db
    .select({
      month: schema.vMonthlyByMerchant.month,
      merchant: schema.vMonthlyByMerchant.merchant,
      spendingCents: schema.vMonthlyByMerchant.spendingCents,
    })
    .from(schema.vMonthlyByMerchant);
  const merchantMap = new Map<string, Series>();
  for (const r of merchantRows) {
    if (!r.merchant || r.spendingCents <= 0) continue;
    let s = merchantMap.get(r.merchant);
    if (!s) {
      s = {
        key: `merch:${r.merchant}`,
        label: r.merchant,
        categoryId: null,
        search: r.merchant,
        totalCents: 0,
        points: [],
      };
      merchantMap.set(r.merchant, s);
    }
    s.totalCents += r.spendingCents;
    s.points.push({ month: r.month, amountCents: r.spendingCents });
  }
  const recurring = [...merchantMap.values()]
    .filter((s) => new Set(s.points.map((p) => p.month)).size >= RECURRING_MIN_MONTHS)
    .sort((a, b) => b.totalCents - a.totalCents)
    .slice(0, MAX_RECURRING)
    .map((s) => ({ ...s, points: sortPoints(s.points) }));

  return { incomeBySource, expensesByCategory, travel, shopping, recurring };
}

export function createReportsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/sections", async (c) => {
    const result = await computeReports(db);
    return c.json(reportsResponse.parse(result));
  });

  return app;
}

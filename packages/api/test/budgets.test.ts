import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMonths,
  budgetStatus,
  projectMonthEnd,
  suggestedBudgets,
  trailingAverage,
} from "../src/budgets-math.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

type Line = {
  categoryId: number | null;
  categoryName: string | null;
  budgetCents: number | null;
  spentCents: number;
  projectedCents: number;
  remainingCents: number | null;
  status: string;
  suggested: { m3: number; m6: number; m12: number };
  history: { month: string; spentCents: number }[];
};
type BudgetsBody = {
  month: string;
  overall: Line;
  categories: Line[];
  availableCategories: { id: number; name: string }[];
};

// ---------------------------------------------------------------------------
// Pure maths
// ---------------------------------------------------------------------------
describe("budgets maths", () => {
  it("adds months across year boundaries", () => {
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-03", -3)).toBe("2025-12");
    expect(addMonths("2026-11", 3)).toBe("2027-02");
  });

  it("projects the month-end figure from spend-to-date", () => {
    // A third of the way through a 30-day month.
    expect(projectMonthEnd(10_000, 10, 30)).toBe(30_000);
    // The month is complete: projection equals actual spend.
    expect(projectMonthEnd(10_000, 30, 30)).toBe(10_000);
    expect(projectMonthEnd(10_000, 31, 30)).toBe(10_000);
    // No elapsed days: nothing to extrapolate from.
    expect(projectMonthEnd(0, 0, 30)).toBe(0);
  });

  it("derives on-track / at-risk / over / none", () => {
    expect(budgetStatus(5_000, 6_000, null)).toBe("none");
    expect(budgetStatus(5_000, 6_000, 20_000)).toBe("on_track");
    // Under budget today, but the projection overshoots.
    expect(budgetStatus(15_000, 30_000, 20_000)).toBe("at_risk");
    // Already over the budget.
    expect(budgetStatus(25_000, 30_000, 20_000)).toBe("over");
  });

  it("averages trailing months, excluding the current month, clamped at zero", () => {
    const history = [
      { month: "2025-10", spentCents: 90_000 },
      { month: "2025-11", spentCents: 60_000 },
      { month: "2025-12", spentCents: 30_000 },
    ];
    // Three months before 2026-01 -> (90k + 60k + 30k) / 3.
    expect(trailingAverage(history, "2026-01", 3)).toBe(60_000);
    // Six-month window: the three empty months count as zero.
    expect(trailingAverage(history, "2026-01", 6)).toBe(30_000);
    const s = suggestedBudgets(history, "2026-01");
    expect(s.m3).toBe(60_000);
    expect(s.m6).toBe(30_000);
    // Net refunds would average negative; the suggestion is clamped to zero.
    expect(trailingAverage([{ month: "2025-12", spentCents: -5_000 }], "2026-01", 3)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Route: aggregation + set/clear
// ---------------------------------------------------------------------------
describe("budgets route", () => {
  let ctx: TestContext;
  let cookie: string;
  let groceriesId: number;
  let diningId: number;
  let month: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "budgeter@example.com", password: "correct-horse" });
    cookie = await login(ctx, "budgeter@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Example Bank" })
      .returning({ id: schema.institutions.id });
    const [chequing] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });

    const mkCat = async (name: string) => {
      const [row] = await ctx.db
        .insert(schema.categories)
        .values({ name, kind: "spending" })
        .returning({ id: schema.categories.id });
      return row!.id;
    };
    groceriesId = await mkCat("Groceries");
    diningId = await mkCat("Dining");
    await mkCat("Fuel"); // a spending category with no activity -> add picker only

    const now = new Date();
    month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

    let seq = 0;
    const tx = (postedMonth: string, amountCents: number, categoryId: number) => ({
      accountId: chequing!.id,
      postedDate: `${postedMonth}-15`,
      description: "txn",
      descriptionNorm: "txn",
      amountCents,
      direction: "debit" as const,
      currency: "CAD",
      categoryId,
      categorySource: "rule" as const,
      dedupeKey: `b${seq++}`,
    });

    await ctx.db.insert(schema.transactions).values([
      // Current month: the live spend-to-date figures.
      tx(month, 40_000, groceriesId),
      tx(month, 12_000, diningId),
      // Three prior months of groceries for the trailing averages / history.
      tx(addMonths(month, -1), 30_000, groceriesId),
      tx(addMonths(month, -2), 60_000, groceriesId),
      tx(addMonths(month, -3), 90_000, groceriesId),
    ]);
  });

  async function getBudgets(): Promise<BudgetsBody> {
    const res = await ctx.app.request("/budgets", { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as BudgetsBody;
  }

  it("reports current-month spend, history and suggested budgets per category", async () => {
    const data = await getBudgets();
    expect(data.month).toBe(month);

    const groceries = data.categories.find((l: Line) => l.categoryId === groceriesId);
    expect(groceries).toBeTruthy();
    expect(groceries.spentCents).toBe(40_000);
    expect(groceries.budgetCents).toBeNull();
    expect(groceries.status).toBe("none");
    // Trailing 3-month average of 30k / 60k / 90k.
    expect(groceries.suggested.m3).toBe(60_000);
    // History carries the three prior months plus the current month.
    expect(groceries.history.length).toBe(4);

    // The overall line sums every category's current-month spend.
    expect(data.overall.categoryId).toBeNull();
    expect(data.overall.spentCents).toBe(52_000);

    // A spending category with no activity and no budget is only in the picker.
    const names = data.availableCategories.map((c: { name: string }) => c.name);
    expect(names).toContain("Fuel");
    expect(names).not.toContain("Groceries");
  });

  it("sets, reflects and clears a category budget", async () => {
    // Set a budget well below current spend -> 'over'.
    const put = await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: groceriesId, amountCents: 10_000 }),
    });
    expect(put.status).toBe(200);

    let data = await getBudgets();
    let groceries = data.categories.find((l: Line) => l.categoryId === groceriesId);
    expect(groceries.budgetCents).toBe(10_000);
    expect(groceries.status).toBe("over");
    expect(groceries.remainingCents).toBe(10_000 - 40_000);

    // Updating replaces the amount (no duplicate rows). A budget far above even
    // the earliest-in-month projection is on track whatever day the test runs.
    await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: groceriesId, amountCents: 2_000_000 }),
    });
    data = await getBudgets();
    groceries = data.categories.find((l: Line) => l.categoryId === groceriesId);
    expect(groceries.budgetCents).toBe(2_000_000);
    expect(groceries.status).toBe("on_track");

    // amountCents 0 clears it.
    await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: groceriesId, amountCents: 0 }),
    });
    data = await getBudgets();
    groceries = data.categories.find((l: Line) => l.categoryId === groceriesId);
    expect(groceries.budgetCents).toBeNull();
  });

  it("sets and clears the overall monthly budget", async () => {
    await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: null, amountCents: 2_000_000 }),
    });
    let data = await getBudgets();
    expect(data.overall.budgetCents).toBe(2_000_000);
    expect(data.overall.status).toBe("on_track");

    await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: null, amountCents: 0 }),
    });
    data = await getBudgets();
    expect(data.overall.budgetCents).toBeNull();
  });

  it("rejects a budget for an unknown category", async () => {
    const res = await ctx.app.request("/budgets", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: 999_999, amountCents: 10_000 }),
    });
    expect(res.status).toBe(400);
  });
});

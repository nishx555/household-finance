// Bills-page report sections, exercised through the v_income_by_source,
// v_monthly_by_category, v_travel_monthly, v_shopping_monthly and
// v_monthly_by_merchant views on pglite. Confirms income/expense grouping,
// the Travel and Shopping/Electronics sections, recurring-merchant detection,
// and that own-account transfers are excluded from the totals.
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

type Series = {
  key: string;
  label: string;
  categoryId: number | null;
  search: string | null;
  totalCents: number;
  points: { month: string; amountCents: number }[];
};

describe("report sections", () => {
  let ctx: TestContext;
  let cookie: string;
  let reports: {
    incomeBySource: Series[];
    expensesByCategory: Series[];
    travel: Series[];
    shopping: Series[];
    recurring: Series[];
  };

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });
    const [chequing] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });

    const mkCat = async (name: string, kind: (typeof schema.categoryKind.enumValues)[number]) => {
      const [row] = await ctx.db
        .insert(schema.categories)
        .values({ name, kind })
        .returning({ id: schema.categories.id });
      return row!.id;
    };
    const salary = await mkCat("Salary/Payroll", "income");
    const groceries = await mkCat("Groceries", "spending");
    const travelCat = await mkCat("Travel", "spending");
    const electronics = await mkCat("Electronics", "spending");
    const transferCat = await mkCat("Transfer", "transfer");

    let seq = 0;
    const tx = (v: {
      postedDate: string;
      amountCents: number;
      direction: "debit" | "credit";
      categoryId: number;
      merchant: string;
      isTransfer?: boolean;
    }) => ({
      accountId: chequing!.id,
      postedDate: v.postedDate,
      description: v.merchant,
      descriptionNorm: v.merchant.toLowerCase(),
      merchant: v.merchant,
      amountCents: v.amountCents,
      direction: v.direction,
      currency: "CAD",
      categoryId: v.categoryId,
      categorySource: "rule" as const,
      isTransfer: v.isTransfer ?? false,
      dedupeKey: `r${seq++}`,
    });

    const rows = [
      // Payroll income in June.
      tx({ postedDate: "2026-06-02", amountCents: 500000, direction: "credit", categoryId: salary, merchant: "ACME PAYROLL" }),
      // Own-account transfer in (excluded from income).
      tx({ postedDate: "2026-06-03", amountCents: 70000, direction: "credit", categoryId: transferCat, merchant: "INTERNET TRANSFER", isTransfer: true }),
      // Travel + Electronics spend in June.
      tx({ postedDate: "2026-06-04", amountCents: 30000, direction: "debit", categoryId: travelCat, merchant: "AIR CANADA" }),
      tx({ postedDate: "2026-06-05", amountCents: 5000, direction: "debit", categoryId: electronics, merchant: "BEST BUY" }),
      // Own-account transfer out (excluded from expenses).
      tx({ postedDate: "2026-06-06", amountCents: 20000, direction: "debit", categoryId: transferCat, merchant: "INTERNET TRANSFER", isTransfer: true }),
    ];
    // Recurring grocery bill across six months (LOBLAWS).
    for (let m = 1; m <= 6; m++) {
      rows.push(
        tx({
          postedDate: `2026-0${m}-15`,
          amountCents: 10000,
          direction: "debit",
          categoryId: groceries,
          merchant: "LOBLAWS",
        }),
      );
    }
    await ctx.db.insert(schema.transactions).values(rows);

    const res = await ctx.app.request("/reports/sections", { headers: { cookie } });
    expect(res.status).toBe(200);
    reports = await res.json();
  });

  it("groups income by source and excludes transfers in", () => {
    const acme = reports.incomeBySource.find((s) => s.label === "ACME PAYROLL");
    expect(acme?.totalCents).toBe(500000);
    // The $700 transfer-in is not income.
    const total = reports.incomeBySource.reduce((s, x) => s + x.totalCents, 0);
    expect(total).toBe(500000);
  });

  it("groups expenses by category and excludes transfers out", () => {
    const groceries = reports.expensesByCategory.find((s) => s.label === "Groceries");
    expect(groceries?.totalCents).toBe(60000);
    expect(groceries?.categoryId).not.toBeNull();
    // No Transfer category in expenses.
    expect(reports.expensesByCategory.some((s) => s.label === "Transfer")).toBe(false);
  });

  it("surfaces Travel and Shopping/Electronics sections", () => {
    expect(reports.travel[0]?.totalCents).toBe(30000);
    const electronics = reports.shopping.find((s) => s.label === "Electronics");
    expect(electronics?.totalCents).toBe(5000);
  });

  it("detects a recurring merchant seen across many months", () => {
    const loblaws = reports.recurring.find((s) => s.label === "LOBLAWS");
    expect(loblaws).toBeTruthy();
    expect(loblaws?.points.length).toBe(6);
    expect(loblaws?.search).toBe("LOBLAWS");
  });
});

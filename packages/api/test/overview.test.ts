// Rollup math for the Overview, exercised end-to-end through the v_overview_*
// views on an in-process Postgres (pglite). Covers income, spending, net
// savings, savings rate, own-account transfer exclusion, currency conversion
// (USD -> CAD via fx_rates) and the personal/business split, all on synthetic
// data.
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

type OverviewFigures = {
  incomeCents: number;
  spendingCents: number;
  savingsCents: number;
  savingsRate: number | null;
};
type OverviewPeriod = {
  period: string;
  all: OverviewFigures;
  personal: OverviewFigures;
  business: OverviewFigures;
  byCurrency: { currency: string; native: OverviewFigures; cad: OverviewFigures }[];
};

describe("overview rollups", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });

    const [personalCad] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    const [businessCad] = await ctx.db
      .insert(schema.accounts)
      .values({
        institutionId: inst!.id,
        type: "chequing",
        owner: "corp",
        currency: "CAD",
        isBusiness: true,
      })
      .returning({ id: schema.accounts.id });
    const [personalUsd] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "USD" })
      .returning({ id: schema.accounts.id });
    const [card] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "credit_card", owner: "person_a", currency: "CAD" })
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
    const transfer = await mkCat("Transfer", "transfer");
    const refunds = await mkCat("Refunds", "income");

    await ctx.db
      .insert(schema.fxRates)
      .values({ currency: "USD", asOf: "2026-01-01", rateToCad: "1.40000000" });

    let seq = 0;
    const tx = (v: {
      accountId: number;
      postedDate: string;
      amountCents: number;
      direction: "debit" | "credit";
      currency?: string;
      categoryId?: number | null;
      isTransfer?: boolean;
      txnType?: (typeof schema.txnType.enumValues)[number];
      description?: string;
    }) => ({
      accountId: v.accountId,
      postedDate: v.postedDate,
      description: v.description ?? "txn",
      descriptionNorm: v.description ?? "txn",
      amountCents: v.amountCents,
      direction: v.direction,
      currency: v.currency ?? "CAD",
      categoryId: v.categoryId ?? null,
      categorySource: v.categoryId ? ("rule" as const) : null,
      isTransfer: v.isTransfer ?? false,
      txnType: v.txnType ?? null,
      dedupeKey: `k${seq++}`,
    });

    await ctx.db.insert(schema.transactions).values([
      // --- 2026-05 personal CAD chequing ---
      tx({
        accountId: personalCad!.id,
        postedDate: "2026-05-02",
        amountCents: 500000,
        direction: "credit",
        categoryId: salary,
        txnType: "payroll",
      }),
      tx({
        accountId: personalCad!.id,
        postedDate: "2026-05-03",
        amountCents: 10000,
        direction: "debit",
        categoryId: groceries,
      }),
      // own-account transfers (excluded both ways)
      tx({
        accountId: personalCad!.id,
        postedDate: "2026-05-04",
        amountCents: 20000,
        direction: "debit",
        categoryId: transfer,
        isTransfer: true,
      }),
      tx({
        accountId: personalCad!.id,
        postedDate: "2026-05-05",
        amountCents: 70000,
        direction: "credit",
        categoryId: transfer,
        isTransfer: true,
      }),
      // --- 2026-05 business CAD chequing (uncategorized credit still counts as income) ---
      tx({
        accountId: businessCad!.id,
        postedDate: "2026-05-06",
        amountCents: 300000,
        direction: "credit",
      }),
      tx({
        accountId: businessCad!.id,
        postedDate: "2026-05-07",
        amountCents: 50000,
        direction: "debit",
      }),
      // --- 2026-05 personal USD chequing ---
      tx({
        accountId: personalUsd!.id,
        postedDate: "2026-05-08",
        amountCents: 100000,
        direction: "credit",
        currency: "USD",
      }),
      tx({
        accountId: personalUsd!.id,
        postedDate: "2026-05-09",
        amountCents: 40000,
        direction: "debit",
        currency: "USD",
      }),
      // --- 2026-05 personal credit card: a purchase (spending), a payment (transfer, excluded),
      //     and a refund in an income category (counts as other income per overview_class) ---
      tx({
        accountId: card!.id,
        postedDate: "2026-05-10",
        amountCents: 8000,
        direction: "debit",
        categoryId: groceries,
      }),
      tx({
        accountId: card!.id,
        postedDate: "2026-05-11",
        amountCents: 8000,
        direction: "credit",
        categoryId: transfer,
        isTransfer: true,
      }),
      tx({
        accountId: card!.id,
        postedDate: "2026-05-12",
        amountCents: 1000,
        direction: "credit",
        categoryId: refunds,
      }),
      // --- 2025-05 personal CAD chequing (separate year) ---
      tx({
        accountId: personalCad!.id,
        postedDate: "2025-05-02",
        amountCents: 120000,
        direction: "credit",
        categoryId: salary,
        txnType: "payroll",
      }),
      tx({
        accountId: personalCad!.id,
        postedDate: "2025-05-03",
        amountCents: 20000,
        direction: "debit",
        categoryId: groceries,
      }),
    ]);
  });

  async function getOverview() {
    const res = await ctx.app.request("/overview", { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      range: { start: string | null; end: string | null };
      currencies: string[];
      months: OverviewPeriod[];
      years: OverviewPeriod[];
      allTime: OverviewPeriod;
    };
  }

  it("reports the full imported date range and the currencies seen", async () => {
    const o = await getOverview();
    expect(o.range).toEqual({ start: "2025-05-02", end: "2026-05-12" });
    expect(o.currencies).toEqual(["CAD", "USD"]);
  });

  it("computes income, spending, net and savings rate in CAD, excluding transfers", async () => {
    const o = await getOverview();
    const may = o.months.find((m) => m.period === "2026-05")!;
    // income: 500000 CAD payroll + 300000 CAD business + 100000 USD * 1.4
    //         + 1000 CAD card refund = 941000
    expect(may.all.incomeCents).toBe(941000);
    // spending: 10000 + 50000 + 8000 card + 40000 USD * 1.4 = 124000 (transfers excluded)
    expect(may.all.spendingCents).toBe(124000);
    expect(may.all.savingsCents).toBe(817000);
    expect(may.all.savingsRate).toBeCloseTo(817000 / 941000, 6);
  });

  it("splits personal vs business", async () => {
    const o = await getOverview();
    const may = o.months.find((m) => m.period === "2026-05")!;
    // personal income = 500000 + 140000 (USD) + 1000 (card refund), spending = 10000 + 8000 + 56000
    expect(may.personal.incomeCents).toBe(641000);
    expect(may.personal.spendingCents).toBe(74000);
    expect(may.business.incomeCents).toBe(300000);
    expect(may.business.spendingCents).toBe(50000);
  });

  it("breaks down by currency with native and CAD-converted figures", async () => {
    const o = await getOverview();
    const may = o.months.find((m) => m.period === "2026-05")!;
    const usd = may.byCurrency.find((b) => b.currency === "USD")!;
    expect(usd.native.incomeCents).toBe(100000);
    expect(usd.native.spendingCents).toBe(40000);
    expect(usd.cad.incomeCents).toBe(140000);
    expect(usd.cad.spendingCents).toBe(56000);
    const cad = may.byCurrency.find((b) => b.currency === "CAD")!;
    expect(cad.native.incomeCents).toBe(801000);
    expect(cad.native.spendingCents).toBe(68000);
  });

  it("totals by year and keeps years separate", async () => {
    const o = await getOverview();
    const y2025 = o.years.find((y) => y.period === "2025")!;
    expect(y2025.all.incomeCents).toBe(120000);
    expect(y2025.all.spendingCents).toBe(20000);
    const y2026 = o.years.find((y) => y.period === "2026")!;
    expect(y2026.all.incomeCents).toBe(941000);
  });

  it("breaks the period down by overview class (CAD), with transfers kept separate", async () => {
    const o = await getOverview();
    const may = o.months.find((m) => m.period === "2026-05")!;
    const bc = may.byClass;

    // Salary: the one payroll deposit.
    expect(bc.salary.allCents).toBe(500000);
    expect(bc.salary.personalCents).toBe(500000);
    expect(bc.salary.businessCents).toBe(0);
    expect(bc.salary.txnCount).toBe(1);

    // Other income: business credit (300000) + USD credit (140000 CAD) + card refund (1000).
    expect(bc.otherIncome.allCents).toBe(441000);
    expect(bc.otherIncome.personalCents).toBe(141000);
    expect(bc.otherIncome.businessCents).toBe(300000);
    expect(bc.otherIncome.txnCount).toBe(3);

    // Living expenses = the flat spending figure (10000 + 50000 + 56000 + 8000).
    expect(bc.livingExpenses.allCents).toBe(124000);
    expect(bc.livingExpenses.personalCents).toBe(74000);
    expect(bc.livingExpenses.businessCents).toBe(50000);
    expect(bc.livingExpenses.txnCount).toBe(4);

    // Transfers are a class of their own and never land in income or spending.
    // 20000 + 70000 chequing legs + 8000 card payment = 98000.
    expect(bc.transfer.allCents).toBe(98000);
    expect(bc.transfer.txnCount).toBe(3);

    // No investment / debt / fx / one-off rows in this fixture.
    expect(bc.investment.allCents).toBe(0);
    expect(bc.debt.allCents).toBe(0);
    expect(bc.fx.allCents).toBe(0);
    expect(bc.oneoff.allCents).toBe(0);

    // income = salary + otherIncome, spending = livingExpenses (compatibility).
    expect(bc.salary.allCents + bc.otherIncome.allCents).toBe(may.all.incomeCents);
    expect(bc.livingExpenses.allCents).toBe(may.all.spendingCents);
  });
});

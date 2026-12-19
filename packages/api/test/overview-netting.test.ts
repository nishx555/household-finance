// Refund / reversal netting in the Overview rollups (migration 0008). Exercises
// the v_overview_* views end-to-end on pglite: a spending-class refund credit
// and an installment-plan reversal credit must SUBTRACT from living expenses
// (not add), an enrolled installment (purchase + reversal + 'INSTALLMENT
// ENROLLED') must count exactly once, and an income-class payroll reversal
// debit must subtract from income.
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("overview refund / reversal netting", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "net@example.com", password: "correct-horse" });
    cookie = await login(ctx, "net@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Scotia" })
      .returning({ id: schema.institutions.id });

    const [chequing] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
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
    const shopping = await mkCat("Shopping", "spending");

    let seq = 0;
    const tx = (v: {
      accountId: number;
      amountCents: number;
      direction: "debit" | "credit";
      categoryId: number;
      txnType?: (typeof schema.txnType.enumValues)[number];
      description?: string;
    }) => ({
      accountId: v.accountId,
      postedDate: "2026-06-10",
      description: v.description ?? "txn",
      descriptionNorm: v.description ?? "txn",
      amountCents: v.amountCents,
      direction: v.direction,
      currency: "CAD",
      categoryId: v.categoryId,
      categorySource: "rule" as const,
      isTransfer: false,
      txnType: v.txnType ?? null,
      dedupeKey: `n${seq++}`,
    });

    await ctx.db.insert(schema.transactions).values([
      // Plain purchase (spending debit).
      tx({ accountId: card!.id, amountCents: 30000, direction: "debit", categoryId: shopping }),
      // A refund credit in the spending class: must subtract.
      tx({
        accountId: card!.id,
        amountCents: 5000,
        direction: "credit",
        categoryId: shopping,
        description: "REFUND",
      }),
      // Installment enrolment: purchase + reversal credit + 'INSTALLMENT ENROLLED'
      // debit. Net over the three rows is +120000 (counts once), not +360000.
      tx({
        accountId: card!.id,
        amountCents: 120000,
        direction: "debit",
        categoryId: shopping,
        description: "SELECTPAY PURCHASE",
      }),
      tx({
        accountId: card!.id,
        amountCents: 120000,
        direction: "credit",
        categoryId: shopping,
        description: "SELECTPAY REVERSAL",
      }),
      tx({
        accountId: card!.id,
        amountCents: 120000,
        direction: "debit",
        categoryId: shopping,
        description: "INSTALLMENT ENROLLED",
      }),
      // Income: a payroll deposit and a payroll reversal debit (must subtract).
      tx({
        accountId: chequing!.id,
        amountCents: 500000,
        direction: "credit",
        categoryId: salary,
        txnType: "payroll",
      }),
      tx({
        accountId: chequing!.id,
        amountCents: 20000,
        direction: "debit",
        categoryId: salary,
        txnType: "payroll",
        description: "PAYROLL REVERSAL",
      }),
    ]);
  });

  type ClassFigures = { allCents: number; personalCents: number; txnCount: number };
  type Period = {
    period: string;
    all: { incomeCents: number; spendingCents: number };
    byClass: {
      salary: ClassFigures;
      otherIncome: ClassFigures;
      livingExpenses: ClassFigures;
    };
  };

  async function getJune(): Promise<Period> {
    const res = await ctx.app.request("/overview", { headers: { cookie } });
    expect(res.status).toBe(200);
    const o = (await res.json()) as { months: Period[] };
    return o.months.find((m) => m.period === "2026-06")!;
  }

  it("subtracts spending-class refunds and counts an enrolled installment once", async () => {
    const june = await getJune();
    // debits 30000 + 120000 + 120000 = 270000; credits 5000 + 120000 = 125000.
    // spending = 270000 - 125000 = 145000 (was 395000 before the fix).
    expect(june.all.spendingCents).toBe(145000);
    expect(june.byClass.livingExpenses.allCents).toBe(145000);
    // The flat count still reflects every spending-class row.
    expect(june.byClass.livingExpenses.txnCount).toBe(5);
  });

  it("nets income-class reversals", async () => {
    const june = await getJune();
    // 500000 payroll credit - 20000 payroll reversal debit = 480000.
    expect(june.all.incomeCents).toBe(480000);
    expect(june.byClass.salary.allCents).toBe(480000);
    expect(june.byClass.salary.txnCount).toBe(2);
  });

  it("keeps byClass consistent with the flat income / spending totals", async () => {
    const june = await getJune();
    expect(june.byClass.salary.allCents + june.byClass.otherIncome.allCents).toBe(
      june.all.incomeCents,
    );
    expect(june.byClass.livingExpenses.allCents).toBe(june.all.spendingCents);
  });
});

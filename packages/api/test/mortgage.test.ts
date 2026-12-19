// Canadian mortgage calculator maths + route, on pglite with the committed
// migrations. All fixtures are synthetic: no real balances, rates or payments
// appear (the real figures live only in the user's private database).
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import {
  computeMortgage,
  monthlyPaymentCents,
  periodicRate,
  regularPaymentCents,
  simulate,
  type MortgageInput,
} from "../src/mortgage-math.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

const BASE: MortgageInput = {
  principalCents: 50_000_000, // $500,000
  annualRatePercent: 5,
  rateType: "fixed",
  compounding: "semi_annual",
  amortizationYears: 25,
  amortizationMonths: 0,
  paymentFrequency: "monthly",
  termYears: 5,
  startDate: "2026-01-01",
  rateChangeMode: "recalculate",
};

describe("periodic rate (Canadian semi-annual compounding)", () => {
  it("converts a 5% fixed rate to the monthly periodic rate", () => {
    const i = periodicRate(5, "semi_annual", "monthly");
    // (1 + 0.05/2)^(2/12) - 1 ≈ 0.00412392
    expect(i).toBeCloseTo(0.0041239, 7);
  });

  it("is zero for a zero rate", () => {
    expect(periodicRate(0, "semi_annual", "monthly")).toBe(0);
  });
});

describe("reference payment values", () => {
  it("$500k at 5% fixed semi-annual over 25 years is ≈ $2,908.02 monthly", () => {
    const monthly = monthlyPaymentCents(BASE);
    expect(monthly).toBe(290802);
  });

  it("accelerated bi-weekly payment is exactly the monthly payment ÷ 2", () => {
    const monthly = monthlyPaymentCents(BASE);
    const accel = regularPaymentCents(monthly, "accelerated_bi_weekly");
    expect(accel).toBe(Math.round(monthly / 2));
    expect(accel).toBe(145401);
  });

  it("accelerated bi-weekly pays the mortgage off faster than monthly", () => {
    const monthlyRun = simulate(BASE, false);
    const accelRun = simulate({ ...BASE, paymentFrequency: "accelerated_bi_weekly" }, false);
    expect(accelRun.payoffMonths).toBeLessThan(monthlyRun.payoffMonths);
    // Roughly a 25-year amortization drops to the low 20s of years.
    expect(accelRun.payoffMonths).toBeLessThan(22 * 12);
  });
});

describe("amortization totals and end-of-term balance", () => {
  it("pays down to a positive balance at the end of a 5-year term", () => {
    const run = simulate(BASE, false);
    // The payment rounds down to $2,908.02, leaving a few cents that need a
    // small 301st payment — realistic for a rounded Canadian amortization.
    expect(run.numberOfPayments).toBeGreaterThanOrEqual(300);
    expect(run.numberOfPayments).toBeLessThanOrEqual(301);
    expect(run.balanceAtEndOfTermCents).toBeGreaterThan(0);
    expect(run.balanceAtEndOfTermCents).toBeLessThan(BASE.principalCents);
    // Interest paid over 25 years is substantial and positive.
    expect(run.totalInterestCents).toBeGreaterThan(0);
    // The final scheduled balance is zero (fully amortized).
    expect(run.schedule[run.schedule.length - 1]!.balanceCents).toBe(0);
  });

  it("every period's principal + interest reconciles to the payment (no cent drift)", () => {
    const run = simulate(BASE, false);
    for (const e of run.schedule.slice(0, -1)) {
      expect(e.principalCents + e.interestCents).toBe(e.paymentCents);
    }
  });
});

describe("zero-rate edge case", () => {
  it("splits principal evenly with no interest", () => {
    const run = simulate({ ...BASE, annualRatePercent: 0 }, false);
    expect(run.totalInterestCents).toBe(0);
    expect(run.numberOfPayments).toBe(300);
    // $500,000 / 300 = $1,666.67 a month.
    expect(run.regularPaymentCents).toBe(Math.round(50_000_000 / 300));
  });
});

describe("payoff before the term ends", () => {
  it("reports a zero end-of-term balance when a short amortization clears early", () => {
    const run = simulate(
      { ...BASE, amortizationYears: 3, amortizationMonths: 0, termYears: 5 },
      false,
    );
    expect(run.payoffMonths).toBeLessThanOrEqual(5 * 12);
    expect(run.balanceAtEndOfTermCents).toBe(0);
  });
});

describe("variable-rate scenarios", () => {
  const schedule: MortgageInput = {
    ...BASE,
    rateType: "variable",
    compounding: "semi_annual",
    annualRatePercent: 5.2,
    rateSchedule: [
      { fromYear: 1, annualRatePercent: 5.2 },
      { fromYear: 2, annualRatePercent: 4.7 },
      { fromYear: 3, annualRatePercent: 4.2 },
    ],
  };

  it("recalculates the payment on each rate change (variable payment)", () => {
    const run = simulate({ ...schedule, rateChangeMode: "recalculate" }, false);
    // The payment used in year 1 differs from the payment in a later year once
    // the rate steps down.
    const year1 = run.schedule.find((e) => e.annualRatePercent === 5.2);
    const year3 = run.schedule.find((e) => e.annualRatePercent === 4.2);
    expect(year1).toBeTruthy();
    expect(year3).toBeTruthy();
    expect(year3!.paymentCents).toBeLessThan(year1!.paymentCents);
  });

  it("holds the payment and stretches amortization when asked", () => {
    const hold = simulate({ ...schedule, rateChangeMode: "hold" }, false);
    const recalc = simulate({ ...schedule, rateChangeMode: "recalculate" }, false);
    // Holding a payment set at a higher first-year rate overpays once the rate
    // drops, so it clears no later than the recalculated run.
    expect(hold.payoffMonths).toBeLessThanOrEqual(recalc.payoffMonths);
  });

  it("a lower rate schedule costs less interest than a flat high rate", () => {
    const stepped = simulate(schedule, false);
    const flat = simulate({ ...schedule, rateSchedule: undefined, annualRatePercent: 5.2 }, false);
    expect(stepped.totalInterestCents).toBeLessThan(flat.totalInterestCents);
  });
});

describe("prepayments", () => {
  it("an extra amount per payment saves interest and time", () => {
    const result = computeMortgage({
      ...BASE,
      prepayments: { extraPerPaymentCents: 20000 }, // $200 extra a month
    });
    expect(result.withPrepayments).toBeTruthy();
    expect(result.comparison!.interestSavedCents).toBeGreaterThan(0);
    expect(result.comparison!.monthsSaved).toBeGreaterThan(0);
    expect(result.withPrepayments!.payoffMonths).toBeLessThan(result.baseline.payoffMonths);
  });

  it("an annual lump sum reduces total interest", () => {
    const result = computeMortgage({
      ...BASE,
      prepayments: { annualLumpSum: { amountCents: 1_000_000, month: 1 } },
    });
    expect(result.comparison!.interestSavedCents).toBeGreaterThan(0);
  });

  it("a one-off lump sum reduces the balance and interest", () => {
    const result = computeMortgage({
      ...BASE,
      prepayments: { oneOffLumpSums: [{ date: "2026-06-01", amountCents: 5_000_000 }] },
    });
    expect(result.comparison!.interestSavedCents).toBeGreaterThan(0);
    expect(result.withPrepayments!.totalPrepaymentCents).toBe(5_000_000);
  });

  it("warns when an annual prepayment exceeds the privilege limit", () => {
    const result = computeMortgage({
      ...BASE,
      prepayments: { annualLumpSum: { amountCents: 10_000_000, month: 1 } }, // $100k/yr
      privilegeLimits: { annualPrepaymentPercent: 15 }, // 15% of $500k = $75k
    });
    expect(result.privilegeWarnings.some((w) => w.kind === "annual_prepayment")).toBe(true);
  });

  it("warns when the payment increase exceeds the privilege limit", () => {
    const result = computeMortgage({
      ...BASE,
      prepayments: { paymentIncrease: { type: "percent", value: 25 } },
      privilegeLimits: { paymentIncreasePercent: 20 },
    });
    expect(result.privilegeWarnings.some((w) => w.kind === "payment_increase")).toBe(true);
  });
});

describe("mortgage route", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");
  });

  it("POST /mortgage/calculate returns the baseline run", async () => {
    const res = await ctx.app.request("/mortgage/calculate", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify(BASE),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.baseline.regularPaymentCents).toBe(290802);
    expect(data.withPrepayments).toBeNull();
    expect(data.baseline.schedule.length).toBeGreaterThanOrEqual(300);
  });

  it("GET /mortgage/prefill reports no mortgage when none exists", async () => {
    const res = await ctx.app.request("/mortgage/prefill", { headers: { cookie } });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.available).toBe(false);
  });

  it("GET /mortgage/prefill reads the latest mortgage statement figures", async () => {
    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Testbank" })
      .returning({ id: schema.institutions.id });
    const [acct] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "mortgage", owner: "joint", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    const [doc] = await ctx.db
      .insert(schema.documents)
      .values({
        fileHash: "hash-mortgage-1",
        originalPath: "/tmp/m.pdf",
        originalName: "m.pdf",
      })
      .returning({ id: schema.documents.id });
    await ctx.db.insert(schema.statements).values({
      accountId: acct!.id,
      documentId: doc!.id,
      periodEnd: "2026-03-31",
      remainingBalanceCents: 48_250_000,
      paymentAmountCents: 290000,
      interestRate: "4.79",
    });

    const res = await ctx.app.request("/mortgage/prefill", { headers: { cookie } });
    const data = await res.json();
    expect(data.available).toBe(true);
    expect(data.remainingBalanceCents).toBe(48_250_000);
    expect(data.paymentAmountCents).toBe(290000);
    expect(data.annualRatePercent).toBeCloseTo(4.79, 2);
  });

  it("saves and lists scenarios, then deletes one", async () => {
    const save = await ctx.app.request("/mortgage/scenarios", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Base case", input: BASE }),
    });
    expect(save.status).toBe(201);
    const saved = await save.json();

    const list = await ctx.app.request("/mortgage/scenarios", { headers: { cookie } });
    const { scenarios } = await list.json();
    expect(scenarios.some((s: { id: number }) => s.id === saved.id)).toBe(true);

    const del = await ctx.app.request(`/mortgage/scenarios/${saved.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(del.status).toBe(200);
  });
});

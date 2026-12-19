import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMonths,
  computeProjection,
  monthsBetween,
  solveContribution,
  solveMonths,
  trackingStatus,
} from "../src/savings-math.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

// ---------------------------------------------------------------------------
// Pure maths
// ---------------------------------------------------------------------------
describe("savings maths", () => {
  it("adds months and measures spans across year boundaries", () => {
    expect(addMonths("2026-01", 11)).toBe("2026-12");
    expect(addMonths("2026-01", 12)).toBe("2027-01");
    expect(addMonths("2026-11", 3)).toBe("2027-02");
    expect(monthsBetween("2026-01", "2026-12")).toBe(11);
    expect(monthsBetween("2026-06", "2026-01")).toBe(-5);
  });

  it("zero return, target-date mode: splits the gap evenly across the months", () => {
    // Need $12,000 over 12 months with no growth -> $1,000/month.
    const p = computeProjection({
      targetAmountCents: 1_200_000,
      currentAmountCents: 0,
      expectedReturnBps: 0,
      startMonth: "2026-01",
      mode: "target_date",
      targetDate: "2026-12-15",
    });
    expect(p.status).toBe("feasible");
    expect(p.monthsToGoal).toBe(12);
    expect(p.monthlyContributionCents).toBe(100_000);
    expect(p.totalGrowthCents).toBe(0);
    expect(p.finalBalanceCents).toBe(1_200_000);
    expect(p.completionMonth).toBe("2026-12");
    expect(p.rows).toHaveLength(12);
    expect(p.rows[0]!.endingBalanceCents).toBe(100_000);
    expect(p.rows[11]!.endingBalanceCents).toBe(1_200_000);
  });

  it("positive return with monthly compounding reaches at least the target", () => {
    // 6% annual = 0.5%/month. Target-date mode solves a contribution that, with
    // monthly compounding, lands on or just above the target.
    const p = computeProjection({
      targetAmountCents: 5_000_000,
      currentAmountCents: 1_000_000,
      expectedReturnBps: 600,
      startMonth: "2026-01",
      mode: "target_date",
      targetDate: "2028-12-01",
    });
    expect(p.status).toBe("feasible");
    expect(p.monthsToGoal).toBe(36);
    expect(p.monthlyContributionCents).toBeGreaterThan(0);
    expect(p.finalBalanceCents).toBeGreaterThanOrEqual(5_000_000);
    // Growth is positive and the first month's growth is 0.5% of the opening balance.
    expect(p.rows[0]!.growthCents).toBe(Math.round(1_000_000 * 0.005));
    expect(p.totalGrowthCents).toBeGreaterThan(0);
  });

  it("monthly compounding: contribution mode counts the months to the target", () => {
    // $100 start, $100/month, 12% annual (1%/month). Verify the simulation
    // compounds each month on the running balance.
    const i = 0.01;
    const months = solveMonths(10_000, 50_000, 10_000, i);
    expect(months).not.toBeNull();
    // Hand-check the first two months of compounding (growth on the opening balance).
    const p = computeProjection({
      targetAmountCents: 50_000,
      currentAmountCents: 10_000,
      expectedReturnBps: 1200,
      startMonth: "2026-01",
      mode: "contribution",
      monthlyContributionCents: 10_000,
    });
    expect(p.monthsToGoal).toBe(months);
    // Month 1: growth = round(10_000 * 0.01) = 100; ending = 10_000 + 100 + 10_000.
    expect(p.rows[0]!.growthCents).toBe(100);
    expect(p.rows[0]!.endingBalanceCents).toBe(20_100);
    // Month 2: growth = round(20_100 * 0.01) = 201.
    expect(p.rows[1]!.growthCents).toBe(201);
    expect(p.rows[1]!.endingBalanceCents).toBe(30_301);
  });

  it("already-reached goal needs nothing, in either mode", () => {
    const targetDate = computeProjection({
      targetAmountCents: 100_000,
      currentAmountCents: 150_000,
      expectedReturnBps: 500,
      startMonth: "2026-01",
      mode: "target_date",
      targetDate: "2027-01-01",
    });
    expect(targetDate.status).toBe("reached");
    expect(targetDate.monthlyContributionCents).toBe(0);
    expect(targetDate.monthsToGoal).toBe(0);
    expect(targetDate.rows).toHaveLength(0);

    const contribution = computeProjection({
      targetAmountCents: 100_000,
      currentAmountCents: 100_000,
      expectedReturnBps: 0,
      startMonth: "2026-01",
      mode: "contribution",
      monthlyContributionCents: 20_000,
    });
    expect(contribution.status).toBe("reached");
    expect(contribution.monthsToGoal).toBe(0);
  });

  it("impossible: no contribution and no growth never reaches the target", () => {
    const p = computeProjection({
      targetAmountCents: 500_000,
      currentAmountCents: 100_000,
      expectedReturnBps: 0,
      startMonth: "2026-01",
      mode: "contribution",
      monthlyContributionCents: 0,
    });
    expect(p.status).toBe("impossible");
    expect(p.monthsToGoal).toBeNull();
    expect(p.completionMonth).toBeNull();
    expect(solveMonths(100_000, 500_000, 0, 0)).toBeNull();
  });

  it("invalid: a target date in the past cannot be solved", () => {
    const p = computeProjection({
      targetAmountCents: 500_000,
      currentAmountCents: 100_000,
      expectedReturnBps: 500,
      startMonth: "2026-06",
      mode: "target_date",
      targetDate: "2026-01-01",
    });
    expect(p.status).toBe("invalid");
    expect(p.monthlyContributionCents).toBeNull();
    expect(p.monthsToGoal).toBeNull();
  });

  it("solveContribution returns 0 when growth alone already reaches the target", () => {
    // Large balance, high rate, long horizon: no contribution needed.
    expect(solveContribution(1_000_000, 1_050_000, 24, 0.01)).toBe(0);
  });

  it("trackingStatus compares the actual balance to the plan's expectation", () => {
    const p = computeProjection({
      targetAmountCents: 1_200_000,
      currentAmountCents: 0,
      expectedReturnBps: 0,
      startMonth: "2026-01",
      mode: "target_date",
      targetDate: "2026-12-15",
    });
    // By 2026-04 (3 months elapsed) the plan expects $300,000 saved.
    expect(trackingStatus(p, 300_000, "2026-04")).toBe("on_track");
    expect(trackingStatus(p, 250_000, "2026-04")).toBe("behind");
    // Before the plan starts there is nothing to compare.
    expect(trackingStatus(p, 0, "2026-01")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Route: CRUD + account linking
// ---------------------------------------------------------------------------
describe("savings goals route", () => {
  let ctx: TestContext;
  let cookie: string;
  let tfsaId: number;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "saver@example.com", password: "correct-horse" });
    cookie = await login(ctx, "saver@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Example CU" })
      .returning({ id: schema.institutions.id });
    const [tfsa] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "tfsa", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    tfsaId = tfsa!.id;
    const [doc] = await ctx.db
      .insert(schema.documents)
      .values({ fileHash: "sg1", originalPath: "x", originalName: "x" })
      .returning({ id: schema.documents.id });
    await ctx.db.insert(schema.statements).values({
      accountId: tfsaId,
      documentId: doc!.id,
      periodEnd: "2026-03-31",
      closingBalanceCents: 2_500_000, // $25,000 actual balance
    });
  });

  it("creates, lists, edits and deletes a goal", async () => {
    const create = await ctx.app.request("/savings/goals", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "House down payment",
        targetAmountCents: 10_000_000,
        currentAmountCents: 1_000_000,
        mode: "contribution",
        monthlyContributionCents: 200_000,
        expectedReturnBps: 400,
        startMonth: "2026-01",
      }),
    });
    expect(create.status).toBe(201);
    const created = await create.json();
    expect(created.projection.status).toBe("feasible");
    expect(created.projection.monthsToGoal).toBeGreaterThan(0);
    const id = created.id;

    const list = await ctx.app.request("/savings/goals", { headers: { cookie } });
    expect(list.status).toBe(200);
    const body = await list.json();
    expect(body.goals).toHaveLength(1);
    expect(body.accounts.length).toBeGreaterThan(0);

    const patch = await ctx.app.request(`/savings/goals/${id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ targetAmountCents: 5_000_000 }),
    });
    expect(patch.status).toBe(200);
    const patched = await patch.json();
    expect(patched.targetAmountCents).toBe(5_000_000);

    const del = await ctx.app.request(`/savings/goals/${id}`, {
      method: "DELETE",
      headers: { cookie },
    });
    expect(del.status).toBe(200);
    const after = await ctx.app.request("/savings/goals", { headers: { cookie } });
    expect((await after.json()).goals).toHaveLength(0);
  });

  it("linked goal takes its current amount from account balances", async () => {
    const create = await ctx.app.request("/savings/goals", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "TFSA max",
        targetAmountCents: 10_000_000,
        currentAmountCents: 0,
        mode: "contribution",
        monthlyContributionCents: 100_000,
        expectedReturnBps: 0,
        startMonth: "2026-01",
        accountIds: [tfsaId],
      }),
    });
    const created = await create.json();
    expect(created.linkedFromAccounts).toBe(true);
    expect(created.resolvedCurrentCents).toBe(2_500_000);
    expect(created.linkedAccounts).toHaveLength(1);
    expect(created.projection.currentAmountCents).toBe(2_500_000);
    expect(["on_track", "behind", null]).toContain(created.trackingStatus);

    await ctx.app.request(`/savings/goals/${created.id}`, {
      method: "DELETE",
      headers: { cookie },
    });
  });

  it("solve projects arbitrary inputs without saving", async () => {
    const res = await ctx.app.request("/savings/solve", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        targetAmountCents: 1_200_000,
        currentAmountCents: 0,
        mode: "target_date",
        targetDate: "2026-12-15",
        expectedReturnBps: 0,
        startMonth: "2026-01",
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.projection.monthlyContributionCents).toBe(100_000);
    const list = await ctx.app.request("/savings/goals", { headers: { cookie } });
    expect((await list.json()).goals).toHaveLength(0); // nothing persisted
  });

  it("rejects a goal missing its mode-specific field", async () => {
    const res = await ctx.app.request("/savings/goals", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Bad goal",
        targetAmountCents: 1_000_000,
        mode: "target_date",
      }),
    });
    expect(res.status).toBe(400);
  });
});

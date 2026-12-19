// Savings goals (GET /savings page data). A goal is solved either way by the
// pure maths in savings-math.ts: given a target date -> the required monthly
// contribution; given a monthly contribution -> the months/years and the
// projected completion month. A goal may be linked to one or more accounts, in
// which case its current amount and on-track/behind progress come from those
// accounts' latest balances (converted to CAD via the fx table, like net worth).
// Money is integer cents everywhere.
import { eq, inArray } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { resolveRate } from "./networth.js";
import {
  computeProjection,
  trackingStatus,
  type GoalMathInput,
  type SavingsGoalMode,
} from "./savings-math.js";
import {
  createGoalRequest,
  savingsGoal as savingsGoalSchema,
  savingsGoalsResponse,
  solveRequest,
  solveResponse,
  updateGoalRequest,
} from "./savings-schemas.js";

type FxRow = { currency: string; asOf: string; rateToCad: number };

interface AccountBalance {
  id: number;
  label: string;
  type: string;
  balanceCadCents: number | null;
  asOf: string | null;
}

/** Current month "YYYY-MM" in UTC. */
function currentMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function accountLabel(row: {
  institution: string;
  product: string | null;
  type: string;
  last4: string | null;
  displayName: string | null;
  aliasName: string | null;
}): string {
  if (row.aliasName) return row.aliasName;
  if (row.displayName) return row.displayName;
  const base = `${row.institution} ${row.product ?? row.type}`;
  return row.last4 ? `${base} ····${row.last4}` : base;
}

/** Latest statement closing balance per account, converted to CAD. */
async function loadAccountBalances(db: Database): Promise<Map<number, AccountBalance>> {
  const accounts = await db
    .select({
      id: schema.accounts.id,
      product: schema.accounts.product,
      type: schema.accounts.type,
      currency: schema.accounts.currency,
      last4: schema.accounts.accountLast4,
      displayName: schema.accounts.displayName,
      aliasName: schema.accountAliases.name,
      institution: schema.institutions.name,
    })
    .from(schema.accounts)
    .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
    .leftJoin(schema.accountAliases, eq(schema.accounts.aliasId, schema.accountAliases.id));

  const statements = await db
    .select({
      accountId: schema.statements.accountId,
      periodEnd: schema.statements.periodEnd,
      closingBalanceCents: schema.statements.closingBalanceCents,
      id: schema.statements.id,
    })
    .from(schema.statements);

  const fx = await db
    .select({
      currency: schema.fxRates.currency,
      asOf: schema.fxRates.asOf,
      rateToCad: schema.fxRates.rateToCad,
    })
    .from(schema.fxRates);
  const rates: FxRow[] = fx.map((r) => ({
    currency: r.currency,
    asOf: r.asOf,
    rateToCad: Number(r.rateToCad),
  }));

  const latest = new Map<
    number,
    { periodEnd: string | null; closingBalanceCents: number | null; id: number }
  >();
  for (const s of statements) {
    const cur = latest.get(s.accountId);
    const rank = (x: { periodEnd: string | null; id: number }) =>
      `${x.periodEnd ?? "0000-00-00"}#${String(x.id).padStart(12, "0")}`;
    if (!cur || rank(s) > rank(cur)) latest.set(s.accountId, s);
  }

  const out = new Map<number, AccountBalance>();
  for (const a of accounts) {
    const stmt = latest.get(a.id);
    const balanceCents = stmt?.closingBalanceCents ?? null;
    const rate = stmt ? resolveRate(rates, a.currency, stmt.periodEnd) : 1;
    out.set(a.id, {
      id: a.id,
      label: accountLabel(a),
      type: a.type,
      balanceCadCents: balanceCents === null ? null : Math.round(balanceCents * rate),
      asOf: stmt?.periodEnd ?? null,
    });
  }
  return out;
}

type GoalRow = typeof schema.savingsGoals.$inferSelect;

/** Build the API view of a goal: resolve current amount, project, assess progress. */
function buildGoalView(
  goal: GoalRow,
  accountIds: number[],
  balances: Map<number, AccountBalance>,
  nowMonth: string,
) {
  const linkedAccounts = accountIds
    .map((id) => balances.get(id))
    .filter((b): b is AccountBalance => b !== undefined);
  const linkedFromAccounts = linkedAccounts.length > 0;
  const resolvedCurrentCents = linkedFromAccounts
    ? linkedAccounts.reduce((s, a) => s + (a.balanceCadCents ?? 0), 0)
    : goal.currentAmountCents;
  const startMonth = goal.startMonth ?? nowMonth;

  const mathInput: GoalMathInput = {
    targetAmountCents: goal.targetAmountCents,
    currentAmountCents: resolvedCurrentCents,
    expectedReturnBps: goal.expectedReturnBps,
    startMonth,
    mode: goal.mode,
    targetDate: goal.targetDate,
    monthlyContributionCents: goal.monthlyContributionCents,
  };
  const projection = computeProjection(mathInput);
  const tracking = linkedFromAccounts
    ? trackingStatus(projection, resolvedCurrentCents, nowMonth)
    : null;

  return {
    id: goal.id,
    name: goal.name,
    targetAmountCents: goal.targetAmountCents,
    currentAmountCents: goal.currentAmountCents,
    resolvedCurrentCents,
    linkedFromAccounts,
    mode: goal.mode,
    targetDate: goal.targetDate,
    monthlyContributionCents: goal.monthlyContributionCents,
    expectedReturnBps: goal.expectedReturnBps,
    startMonth,
    currency: goal.currency,
    accountIds,
    linkedAccounts,
    projection,
    trackingStatus: tracking,
  };
}

/** Load every goal's linked account ids, keyed by goal id. */
async function loadGoalAccountIds(db: Database, goalIds: number[]): Promise<Map<number, number[]>> {
  const map = new Map<number, number[]>();
  if (goalIds.length === 0) return map;
  const links = await db
    .select({
      goalId: schema.savingsGoalAccounts.goalId,
      accountId: schema.savingsGoalAccounts.accountId,
    })
    .from(schema.savingsGoalAccounts)
    .where(inArray(schema.savingsGoalAccounts.goalId, goalIds));
  for (const l of links) {
    const list = map.get(l.goalId) ?? [];
    list.push(l.accountId);
    map.set(l.goalId, list);
  }
  for (const [, list] of map) list.sort((a, b) => a - b);
  return map;
}

async function replaceGoalAccounts(db: Database, goalId: number, accountIds: number[]) {
  await db.delete(schema.savingsGoalAccounts).where(eq(schema.savingsGoalAccounts.goalId, goalId));
  const unique = [...new Set(accountIds)];
  if (unique.length > 0) {
    await db
      .insert(schema.savingsGoalAccounts)
      .values(unique.map((accountId) => ({ goalId, accountId })));
  }
}

export function createSavingsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/goals", async (c) => {
    const nowMonth = currentMonth();
    const [goals, balances] = await Promise.all([
      db.select().from(schema.savingsGoals).orderBy(schema.savingsGoals.id),
      loadAccountBalances(db),
    ]);
    const accountIdsByGoal = await loadGoalAccountIds(
      db,
      goals.map((g) => g.id),
    );
    const goalViews = goals.map((g) =>
      buildGoalView(g, accountIdsByGoal.get(g.id) ?? [], balances, nowMonth),
    );
    const accounts = [...balances.values()].sort((a, b) => a.label.localeCompare(b.label));
    return c.json(savingsGoalsResponse.parse({ goals: goalViews, accounts }));
  });

  app.post("/goals", zValidator("json", createGoalRequest), async (c) => {
    const body = c.req.valid("json");
    const [row] = await db
      .insert(schema.savingsGoals)
      .values({
        name: body.name,
        targetAmountCents: body.targetAmountCents,
        currentAmountCents: body.currentAmountCents,
        mode: body.mode,
        targetDate: body.mode === "target_date" ? (body.targetDate ?? null) : null,
        monthlyContributionCents:
          body.mode === "contribution" ? (body.monthlyContributionCents ?? null) : null,
        expectedReturnBps: body.expectedReturnBps,
        startMonth: body.startMonth ?? null,
        currency: body.currency,
      })
      .returning();
    await replaceGoalAccounts(db, row!.id, body.accountIds);
    const balances = await loadAccountBalances(db);
    const view = buildGoalView(
      row!,
      [...new Set(body.accountIds)].sort((a, b) => a - b),
      balances,
      currentMonth(),
    );
    return c.json(savingsGoalSchema.parse(view), 201);
  });

  app.patch("/goals/:id", zValidator("json", updateGoalRequest), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const body = c.req.valid("json");

    const [existing] = await db
      .select()
      .from(schema.savingsGoals)
      .where(eq(schema.savingsGoals.id, id))
      .limit(1);
    if (!existing) return c.json({ error: "not found" }, 404);

    const mode: SavingsGoalMode = body.mode ?? existing.mode;
    const patch: Partial<typeof schema.savingsGoals.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = body.name;
    if (body.targetAmountCents !== undefined) patch.targetAmountCents = body.targetAmountCents;
    if (body.currentAmountCents !== undefined) patch.currentAmountCents = body.currentAmountCents;
    if (body.expectedReturnBps !== undefined) patch.expectedReturnBps = body.expectedReturnBps;
    if (body.startMonth !== undefined) patch.startMonth = body.startMonth;
    if (body.currency !== undefined) patch.currency = body.currency;
    if (body.mode !== undefined) patch.mode = body.mode;
    // Keep the mode-specific fields consistent with the effective mode.
    if (body.targetDate !== undefined || body.mode !== undefined) {
      patch.targetDate = mode === "target_date" ? (body.targetDate ?? existing.targetDate) : null;
    }
    if (body.monthlyContributionCents !== undefined || body.mode !== undefined) {
      patch.monthlyContributionCents =
        mode === "contribution"
          ? (body.monthlyContributionCents ?? existing.monthlyContributionCents)
          : null;
    }

    const [row] = await db
      .update(schema.savingsGoals)
      .set(patch)
      .where(eq(schema.savingsGoals.id, id))
      .returning();
    if (body.accountIds !== undefined) await replaceGoalAccounts(db, id, body.accountIds);

    const accountIdsByGoal = await loadGoalAccountIds(db, [id]);
    const balances = await loadAccountBalances(db);
    const view = buildGoalView(row!, accountIdsByGoal.get(id) ?? [], balances, currentMonth());
    return c.json(savingsGoalSchema.parse(view));
  });

  app.delete("/goals/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const [row] = await db
      .delete(schema.savingsGoals)
      .where(eq(schema.savingsGoals.id, id))
      .returning({ id: schema.savingsGoals.id });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  // Project arbitrary inputs without saving (the live two-mode calculator).
  app.post("/solve", zValidator("json", solveRequest), async (c) => {
    const body = c.req.valid("json");
    const projection = computeProjection({
      targetAmountCents: body.targetAmountCents,
      currentAmountCents: body.currentAmountCents,
      expectedReturnBps: body.expectedReturnBps,
      startMonth: body.startMonth ?? currentMonth(),
      mode: body.mode,
      targetDate: body.targetDate,
      monthlyContributionCents: body.monthlyContributionCents,
    });
    return c.json(solveResponse.parse({ projection }));
  });

  return app;
}

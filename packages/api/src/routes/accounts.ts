// GET /accounts: every account with its latest statement closing balance (native
// + CAD), plus its alias (account group) when set. GET /accounts/series: the
// per-account-group monthly charts, aggregating accounts that share an alias
// (e.g. a reissued card) into one continuous history. PATCH /accounts/:id
// assigns an account to an alias.
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import { resolveRate } from "../networth.js";
import {
  accountSeriesResponse,
  accountsResponse,
  LIABILITY_TYPES,
  patchAccountRequest,
} from "../schemas.js";

export function createAccountsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const accounts = await db
      .select({
        id: schema.accounts.id,
        product: schema.accounts.product,
        type: schema.accounts.type,
        owner: schema.accounts.owner,
        currency: schema.accounts.currency,
        isBusiness: schema.accounts.isBusiness,
        last4: schema.accounts.accountLast4,
        displayName: schema.accounts.displayName,
        aliasId: schema.accounts.aliasId,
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
    const rates = fx.map((r) => ({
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

    const out = accounts.map((a) => {
      const stmt = latest.get(a.id);
      const isLiability = (LIABILITY_TYPES as readonly string[]).includes(a.type);
      const balanceCents = stmt?.closingBalanceCents ?? null;
      const rate = stmt ? resolveRate(rates, a.currency, stmt.periodEnd) : 1;
      return {
        id: a.id,
        institution: a.institution,
        product: a.product,
        type: a.type,
        owner: a.owner,
        currency: a.currency,
        isBusiness: a.isBusiness,
        last4: a.last4,
        isLiability,
        latestStatementDate: stmt?.periodEnd ?? null,
        balanceCents,
        balanceCadCents: balanceCents === null ? null : Math.round(balanceCents * rate),
        displayName: a.displayName,
        aliasId: a.aliasId,
        aliasName: a.aliasName,
      };
    });

    return c.json(accountsResponse.parse({ accounts: out }));
  });

  // Edit an account: set its own name ({name}, primary one-to-one naming) and/or
  // link it into an alias group ({aliasId}, the secondary "link / merge" action;
  // null detaches it). Both fields are optional and independent.
  app.patch("/:id", zValidator("json", patchAccountRequest), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const body = c.req.valid("json");
    const patch: { displayName?: string | null; aliasId?: number | null } = {};
    if (body.name !== undefined) {
      const trimmed = body.name?.trim() ?? "";
      patch.displayName = trimmed === "" ? null : trimmed;
    }
    if (body.aliasId !== undefined) patch.aliasId = body.aliasId;
    const [row] = await db
      .update(schema.accounts)
      .set(patch)
      .where(eq(schema.accounts.id, id))
      .returning({
        id: schema.accounts.id,
        displayName: schema.accounts.displayName,
        aliasId: schema.accounts.aliasId,
      });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true, id: row.id, displayName: row.displayName, aliasId: row.aliasId });
  });

  // GET /accounts/series: per account-group month-by-month flows (native). Money
  // in/out include transfers so the figures reconcile against balances; spending/
  // income exclude transfers. Accounts sharing an alias merge into one series:
  // flows are summed, the balance line is the summed member month-end balances
  // carried forward (members normally don't overlap in time).
  app.get("/series", async (c) => {
    const accounts = await db
      .select({
        id: schema.accounts.id,
        product: schema.accounts.product,
        type: schema.accounts.type,
        owner: schema.accounts.owner,
        currency: schema.accounts.currency,
        isBusiness: schema.accounts.isBusiness,
        last4: schema.accounts.accountLast4,
        displayName: schema.accounts.displayName,
        aliasId: schema.accounts.aliasId,
        aliasName: schema.accountAliases.name,
        institution: schema.institutions.name,
      })
      .from(schema.accounts)
      .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
      .leftJoin(schema.accountAliases, eq(schema.accounts.aliasId, schema.accountAliases.id));

    const flows = await db
      .select({
        accountId: schema.vAccountMonthly.accountId,
        month: schema.vAccountMonthly.month,
        moneyInCents: schema.vAccountMonthly.moneyInCents,
        moneyOutCents: schema.vAccountMonthly.moneyOutCents,
        spendingCents: schema.vAccountMonthly.spendingCents,
        incomeCents: schema.vAccountMonthly.incomeCents,
        transferInCents: schema.vAccountMonthly.transferInCents,
        transferOutCents: schema.vAccountMonthly.transferOutCents,
      })
      .from(schema.vAccountMonthly);

    const balances = await db
      .select({
        accountId: schema.vAccountMonthlyBalance.accountId,
        month: schema.vAccountMonthlyBalance.month,
        balanceCents: schema.vAccountMonthlyBalance.balanceCents,
        marketValueCents: schema.vAccountMonthlyBalance.marketValueCents,
        contributionsCents: schema.vAccountMonthlyBalance.contributionsCents,
        withdrawalsCents: schema.vAccountMonthlyBalance.withdrawalsCents,
      })
      .from(schema.vAccountMonthlyBalance);

    const flowsByAccount = new Map<number, Map<string, (typeof flows)[number]>>();
    for (const f of flows) {
      let m = flowsByAccount.get(f.accountId);
      if (!m) flowsByAccount.set(f.accountId, (m = new Map()));
      m.set(f.month, f);
    }
    const balanceByAccount = new Map<number, Map<string, (typeof balances)[number]>>();
    for (const b of balances) {
      let m = balanceByAccount.get(b.accountId);
      if (!m) balanceByAccount.set(b.accountId, (m = new Map()));
      m.set(b.month, b);
    }

    // Group accounts by effective key: alias when set, else the account itself.
    type Acct = (typeof accounts)[number];
    const groups = new Map<string, Acct[]>();
    for (const a of accounts) {
      const key = a.aliasId !== null ? `alias:${a.aliasId}` : `acct:${a.id}`;
      const list = groups.get(key);
      if (list) list.push(a);
      else groups.set(key, [a]);
    }

    const out = [...groups.values()].map((members) => {
      members.sort((a, b) => a.id - b.id);
      const rep = members[0]!;
      const isLiability = (LIABILITY_TYPES as readonly string[]).includes(rep.type);

      const monthSet = new Set<string>();
      for (const m of members) {
        for (const k of flowsByAccount.get(m.id)?.keys() ?? []) monthSet.add(k);
        for (const k of balanceByAccount.get(m.id)?.keys() ?? []) monthSet.add(k);
      }
      const monthKeys = [...monthSet].sort();

      let carried: number | null = null;
      const months = monthKeys.map((month) => {
        let moneyIn = 0,
          moneyOut = 0,
          spending = 0,
          income = 0,
          transferIn = 0,
          transferOut = 0;
        let balanceSum: number | null = null;
        let marketValue: number | null = null;
        let contributions: number | null = null;
        let withdrawals: number | null = null;
        for (const m of members) {
          const f = flowsByAccount.get(m.id)?.get(month);
          if (f) {
            moneyIn += f.moneyInCents;
            moneyOut += f.moneyOutCents;
            spending += f.spendingCents;
            income += f.incomeCents;
            transferIn += f.transferInCents;
            transferOut += f.transferOutCents;
          }
          const b = balanceByAccount.get(m.id)?.get(month);
          if (b) {
            if (b.balanceCents !== null) balanceSum = (balanceSum ?? 0) + b.balanceCents;
            if (b.marketValueCents !== null) marketValue = (marketValue ?? 0) + b.marketValueCents;
            if (b.contributionsCents !== null)
              contributions = (contributions ?? 0) + b.contributionsCents;
            if (b.withdrawalsCents !== null) withdrawals = (withdrawals ?? 0) + b.withdrawalsCents;
          }
        }
        if (balanceSum !== null) carried = balanceSum;
        return {
          month,
          moneyInCents: moneyIn,
          moneyOutCents: moneyOut,
          spendingCents: spending,
          incomeCents: income,
          transferInCents: transferIn,
          transferOutCents: transferOut,
          balanceCents: carried,
          marketValueCents: marketValue,
          contributionsCents: contributions,
          withdrawalsCents: withdrawals,
        };
      });

      return {
        id: rep.id,
        institution: rep.institution,
        product: rep.product,
        type: rep.type,
        owner: rep.owner,
        currency: rep.currency,
        isBusiness: rep.isBusiness,
        last4: rep.last4,
        isLiability,
        displayName: rep.displayName,
        aliasId: rep.aliasId,
        aliasName: rep.aliasName,
        accountIds: members.map((m) => m.id),
        months,
      };
    });

    return c.json(accountSeriesResponse.parse({ accounts: out }));
  });

  return app;
}

// Net worth: convert each account's latest statement closing balance to CAD via
// the fx_rates table (nearest rate with as_of <= the statement period, CAD = 1.0)
// and sum, counting liability account types (credit_card, loc, mortgage)
// negative. Also exposes a month-by-month history for the trend chart.
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { LIABILITY_TYPES, networthHistoryResponse, networthResponse } from "./schemas.js";

type FxRow = { currency: string; asOf: string; rateToCad: number };
type AccountType = (typeof schema.accountType.enumValues)[number];

function isLiability(type: AccountType): boolean {
  return (LIABILITY_TYPES as readonly string[]).includes(type);
}

/**
 * Nearest rate with as_of <= date. CAD is always 1.0. If no rate is on or
 * before the date, fall back to the earliest known rate for that currency so
 * old statements still convert; if the currency has no rate at all, 1.0.
 */
export function resolveRate(rates: FxRow[], currency: string, asOf: string | null): number {
  if (currency === "CAD") return 1;
  const forCurrency = rates
    .filter((r) => r.currency === currency)
    .sort((a, b) => a.asOf.localeCompare(b.asOf));
  if (forCurrency.length === 0) return 1;
  if (!asOf) return forCurrency[forCurrency.length - 1]!.rateToCad;
  let chosen: FxRow | undefined;
  for (const r of forCurrency) {
    if (r.asOf <= asOf) chosen = r;
    else break;
  }
  return (chosen ?? forCurrency[0]!).rateToCad;
}

type AccountWithInstitution = {
  id: number;
  type: AccountType;
  currency: string;
  institution: string;
};

type LatestStatement = {
  accountId: number;
  periodEnd: string | null;
  closingBalanceCents: number | null;
};

async function loadFxRates(db: Database): Promise<FxRow[]> {
  const rows = await db
    .select({
      currency: schema.fxRates.currency,
      asOf: schema.fxRates.asOf,
      rateToCad: schema.fxRates.rateToCad,
    })
    .from(schema.fxRates);
  return rows.map((r) => ({ currency: r.currency, asOf: r.asOf, rateToCad: Number(r.rateToCad) }));
}

async function loadAccounts(db: Database): Promise<AccountWithInstitution[]> {
  return db
    .select({
      id: schema.accounts.id,
      type: schema.accounts.type,
      currency: schema.accounts.currency,
      institution: schema.institutions.name,
    })
    .from(schema.accounts)
    .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id));
}

async function loadStatements(db: Database) {
  return db
    .select({
      accountId: schema.statements.accountId,
      periodEnd: schema.statements.periodEnd,
      closingBalanceCents: schema.statements.closingBalanceCents,
      id: schema.statements.id,
    })
    .from(schema.statements);
}

function pickLatest(
  statements: {
    accountId: number;
    periodEnd: string | null;
    closingBalanceCents: number | null;
    id: number;
  }[],
): Map<number, LatestStatement> {
  const latest = new Map<
    number,
    { periodEnd: string | null; closingBalanceCents: number | null; id: number }
  >();
  for (const s of statements) {
    const cur = latest.get(s.accountId);
    const key = (x: { periodEnd: string | null; id: number }) =>
      `${x.periodEnd ?? "0000-00-00"}#${String(x.id).padStart(12, "0")}`;
    if (!cur || key(s) > key(cur)) latest.set(s.accountId, s);
  }
  const out = new Map<number, LatestStatement>();
  for (const [accountId, s] of latest) {
    out.set(accountId, {
      accountId,
      periodEnd: s.periodEnd,
      closingBalanceCents: s.closingBalanceCents,
    });
  }
  return out;
}

export async function computeNetWorth(db: Database) {
  const [rates, accounts, statements] = await Promise.all([
    loadFxRates(db),
    loadAccounts(db),
    loadStatements(db),
  ]);
  const latest = pickLatest(statements);

  let assetsCadCents = 0;
  let liabilitiesCadCents = 0;
  const accountLines = [];

  for (const acct of accounts) {
    const stmt = latest.get(acct.id);
    if (!stmt) continue; // no statement yet -> not counted
    const nativeCents = stmt.closingBalanceCents ?? 0;
    const rate = resolveRate(rates, acct.currency, stmt.periodEnd);
    const cadCents = Math.round(nativeCents * rate);
    const liability = isLiability(acct.type);
    // The worker stores liability closing balances as the NEGATIVE amount owed
    // (see the parser notes), so do not negate again: report liabilities as the
    // positive amount owed (-cadCents) and let total = assets - liabilities.
    if (liability) liabilitiesCadCents += -cadCents;
    else assetsCadCents += cadCents;
    accountLines.push({
      accountId: acct.id,
      institution: acct.institution,
      type: acct.type,
      currency: acct.currency,
      isLiability: liability,
      nativeCents,
      rateToCad: rate,
      cadCents,
      asOf: stmt.periodEnd,
    });
  }

  return {
    totalCadCents: assetsCadCents - liabilitiesCadCents,
    assetsCadCents,
    liabilitiesCadCents,
    accounts: accountLines,
  };
}

/** Month-by-month net worth using each account's latest statement up to each month end. */
export async function computeNetWorthHistory(db: Database) {
  const [rates, accounts, statements] = await Promise.all([
    loadFxRates(db),
    loadAccounts(db),
    loadStatements(db),
  ]);
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const dated = statements.filter((s) => s.periodEnd !== null) as {
    accountId: number;
    periodEnd: string;
    closingBalanceCents: number | null;
    id: number;
  }[];
  if (dated.length === 0) return { points: [] };

  const months = Array.from(new Set(dated.map((s) => s.periodEnd.slice(0, 7)))).sort();

  const points = months.map((month) => {
    const monthEnd = `${month}-31`; // lexical upper bound for YYYY-MM-DD within the month
    // Latest statement per account with periodEnd <= monthEnd.
    const perAccount = new Map<number, { periodEnd: string; closingBalanceCents: number | null }>();
    for (const s of dated) {
      if (s.periodEnd > monthEnd) continue;
      const cur = perAccount.get(s.accountId);
      if (!cur || s.periodEnd > cur.periodEnd) {
        perAccount.set(s.accountId, {
          periodEnd: s.periodEnd,
          closingBalanceCents: s.closingBalanceCents,
        });
      }
    }
    let total = 0;
    for (const [accountId, stmt] of perAccount) {
      const acct = accountById.get(accountId);
      if (!acct) continue;
      const rate = resolveRate(rates, acct.currency, stmt.periodEnd);
      const cadCents = Math.round((stmt.closingBalanceCents ?? 0) * rate);
      // Liability balances are already stored negative, so just sum them.
      total += cadCents;
    }
    return { month, totalCadCents: total };
  });

  return { points };
}

export function createNetworthRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const result = await computeNetWorth(db);
    return c.json(networthResponse.parse(result));
  });

  app.get("/history", async (c) => {
    const result = await computeNetWorthHistory(db);
    return c.json(networthHistoryResponse.parse(result));
  });

  return app;
}

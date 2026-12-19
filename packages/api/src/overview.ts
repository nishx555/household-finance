// GET /overview: the month-by-month and year-by-year Overview table. Reads the
// v_overview_monthly rollup (income / spending in native + CAD cents per month,
// per personal|business, per currency; own-account transfers already excluded)
// and pivots it into:
//   - months[]  : one row per YYYY-MM, with CAD figures for all/personal/business
//                 and a per-currency (native + CAD) breakdown
//   - years[]   : the same, summed per calendar year (the year totals)
//   - allTime   : the same across the full range
//   - range     : the first and last transaction dates (the full imported range)
// Savings = income - spending; savings rate = savings / income (null when income
// is 0). All "cents" are integers.
import { sql } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { overviewResponse } from "./schemas.js";

type Row = {
  month: string;
  year: number;
  isBusiness: boolean;
  currency: string;
  incomeNativeCents: number;
  spendingNativeCents: number;
  incomeCadCents: number;
  spendingCadCents: number;
};

// One row of v_overview_class_monthly: CAD + native cents per class per period.
type ClassRow = {
  month: string;
  year: number;
  isBusiness: boolean;
  currency: string;
  overviewClass: string;
  nativeCents: number;
  cadCents: number;
  txnCount: number;
};

// overview_class text value -> byClass key. 'ignore' has no line and is dropped.
const CLASS_KEY: Record<string, keyof ByClass> = {
  salary: "salary",
  other_income: "otherIncome",
  spending: "livingExpenses",
  investment: "investment",
  debt: "debt",
  fx: "fx",
  oneoff: "oneoff",
  transfer: "transfer",
};

interface ClassFigures {
  allCents: number;
  personalCents: number;
  businessCents: number;
  txnCount: number;
}
type ByClass = {
  salary: ClassFigures;
  otherIncome: ClassFigures;
  livingExpenses: ClassFigures;
  investment: ClassFigures;
  debt: ClassFigures;
  fx: ClassFigures;
  oneoff: ClassFigures;
  transfer: ClassFigures;
};

function emptyClassFigures(): ClassFigures {
  return { allCents: 0, personalCents: 0, businessCents: 0, txnCount: 0 };
}
function emptyByClass(): ByClass {
  return {
    salary: emptyClassFigures(),
    otherIncome: emptyClassFigures(),
    livingExpenses: emptyClassFigures(),
    investment: emptyClassFigures(),
    debt: emptyClassFigures(),
    fx: emptyClassFigures(),
    oneoff: emptyClassFigures(),
    transfer: emptyClassFigures(),
  };
}

/** Aggregate class rows for one period into the eight-class CAD breakdown. */
function buildByClass(rows: ClassRow[]): ByClass {
  const byClass = emptyByClass();
  for (const r of rows) {
    const key = CLASS_KEY[r.overviewClass];
    if (!key) continue; // 'ignore' (or anything unmapped) has no line
    const f = byClass[key];
    f.allCents += r.cadCents;
    if (r.isBusiness) f.businessCents += r.cadCents;
    else f.personalCents += r.cadCents;
    f.txnCount += r.txnCount;
  }
  return byClass;
}

interface Figures {
  incomeCents: number;
  spendingCents: number;
  savingsCents: number;
  savingsRate: number | null;
}

function figures(incomeCents: number, spendingCents: number): Figures {
  const savingsCents = incomeCents - spendingCents;
  return {
    incomeCents,
    spendingCents,
    savingsCents,
    savingsRate: incomeCents > 0 ? savingsCents / incomeCents : null,
  };
}

/** Build one period object (all/personal/business CAD + per-currency + byClass). */
function buildPeriod(period: string, rows: Row[], classRows: ClassRow[]) {
  const cad = (predicate: (r: Row) => boolean) =>
    figures(
      rows.filter(predicate).reduce((s, r) => s + r.incomeCadCents, 0),
      rows.filter(predicate).reduce((s, r) => s + r.spendingCadCents, 0),
    );

  const byCurrencyMap = new Map<string, Row[]>();
  for (const r of rows) {
    const list = byCurrencyMap.get(r.currency);
    if (list) list.push(r);
    else byCurrencyMap.set(r.currency, [r]);
  }
  const byCurrency = [...byCurrencyMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([currency, crows]) => ({
      currency,
      native: figures(
        crows.reduce((s, r) => s + r.incomeNativeCents, 0),
        crows.reduce((s, r) => s + r.spendingNativeCents, 0),
      ),
      cad: figures(
        crows.reduce((s, r) => s + r.incomeCadCents, 0),
        crows.reduce((s, r) => s + r.spendingCadCents, 0),
      ),
    }));

  return {
    period,
    all: cad(() => true),
    personal: cad((r) => !r.isBusiness),
    business: cad((r) => r.isBusiness),
    byCurrency,
    byClass: buildByClass(classRows),
  };
}

export async function computeOverview(db: Database) {
  const rows = (await db
    .select({
      month: schema.vOverviewMonthly.month,
      year: schema.vOverviewMonthly.year,
      isBusiness: schema.vOverviewMonthly.isBusiness,
      currency: schema.vOverviewMonthly.currency,
      incomeNativeCents: schema.vOverviewMonthly.incomeNativeCents,
      spendingNativeCents: schema.vOverviewMonthly.spendingNativeCents,
      incomeCadCents: schema.vOverviewMonthly.incomeCadCents,
      spendingCadCents: schema.vOverviewMonthly.spendingCadCents,
    })
    .from(schema.vOverviewMonthly)) as Row[];

  const classRows = (await db
    .select({
      month: schema.vOverviewClassMonthly.month,
      year: schema.vOverviewClassMonthly.year,
      isBusiness: schema.vOverviewClassMonthly.isBusiness,
      currency: schema.vOverviewClassMonthly.currency,
      overviewClass: schema.vOverviewClassMonthly.overviewClass,
      nativeCents: schema.vOverviewClassMonthly.nativeCents,
      cadCents: schema.vOverviewClassMonthly.cadCents,
      txnCount: schema.vOverviewClassMonthly.txnCount,
    })
    .from(schema.vOverviewClassMonthly)) as ClassRow[];

  const [range] = await db
    .select({
      start: sql<string | null>`min(${schema.transactions.postedDate})`,
      end: sql<string | null>`max(${schema.transactions.postedDate})`,
    })
    .from(schema.transactions);

  const monthKeys = [...new Set([...rows, ...classRows].map((r) => r.month))].sort();
  const months = monthKeys.map((m) =>
    buildPeriod(
      m,
      rows.filter((r) => r.month === m),
      classRows.filter((r) => r.month === m),
    ),
  );

  const yearKeys = [...new Set([...rows, ...classRows].map((r) => r.year))].sort((a, b) => a - b);
  const years = yearKeys.map((y) =>
    buildPeriod(
      String(y),
      rows.filter((r) => r.year === y),
      classRows.filter((r) => r.year === y),
    ),
  );

  const allTime = buildPeriod("all", rows, classRows);

  const currencies = [...new Set(rows.map((r) => r.currency))].sort();

  return {
    range: { start: range?.start ?? null, end: range?.end ?? null },
    currencies,
    months,
    years,
    allTime,
  };
}

export function createOverviewRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const result = await computeOverview(db);
    return c.json(overviewResponse.parse(result));
  });

  return app;
}

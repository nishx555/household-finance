// GET /income: the Income breakdown. Lists every incoming credit that is income
// or an income candidate, grouped by a normalised PAYER (user-defined payer
// aliases merge several strings into one named payer). Each payer carries an
// auto-interpretation with a visible reason + confidence, monthly/yearly totals
// and a per-account split, plus a salary-by-payer-by-account view.
//
// Payer-level actions set a category and/or mark-as-transfer across a payer's
// non-manual transactions and (by default) create/update a rule for future
// imports. A row whose transfer_source='manual' is NEVER overridden.
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { accountOwnerEnum } from "./schemas.js";
import {
  classifyPayerRequest,
  classifyPayerResponse,
  incomeClassEnum,
  incomeResponse,
  mergePayersRequest,
  payerAliasesResponse,
  type IncomeClass,
} from "./income-schemas.js";

// ---------------------------------------------------------------------------
// Payer normalisation + auto-interpretation (pure; exported for unit tests).
// ---------------------------------------------------------------------------

// Deposit labels that carry no payer identity and are stripped out so several
// descriptions for the same payer collapse to one group.
const PAYER_LABELS = [
  "E-TRANSFER - AUTODEPOSIT",
  "E-TRANSFER AUTODEPOSIT",
  "INTERAC E-TRANSFER",
  "E-TRANSFER",
  "ETRANSFER",
  "AUTODEPOSIT",
  "PAYROLL DEPOSIT",
  "PAYROLL DEP",
  "MISC PAYMENT",
  "DIRECT DEPOSIT",
];

/**
 * Normalise a transaction's payer: prefer the parsed merchant, else the
 * description; strip the generic deposit labels and a trailing reference /
 * account id. A leading company number (e.g. "1111111 CANADA INC") is kept, so
 * two differently-numbered companies stay distinct until the user merges them
 * into one named payer alias.
 */
export function normalizePayer(description: string, merchant?: string | null): string {
  const source = merchant && merchant.trim() ? merchant : (description ?? "");
  let s = source.toUpperCase();
  for (const label of PAYER_LABELS) s = s.split(label).join(" ");
  s = s.replace(/\s+/g, " ").trim();
  // Drop an explicit reference token and a trailing id / confirmation code.
  s = s.replace(/\b(?:REF|REFERENCE|CONF|CONFIRMATION)\s*#?\s*[A-Z0-9]+/g, " ");
  s = s.replace(/[#*]+/g, " ");
  s = s.replace(/\s+/g, " ").trim();
  // Trailing numeric account / transaction id (e.g. "... 889201").
  s = s.replace(/[\s,.-]+(?:[A-Z]{0,4}\d{3,}[A-Z0-9]*)$/, "").trim();
  // Trailing Interac e-Transfer reference code (e.g. "CAJUB9AW", "C1AW65UWHGYG"):
  // a "CA"/"C<digit>"-prefixed alphanumeric run. Kept narrow so real words
  // ("CANADA", "COURT", "INC") survive.
  s = s.replace(/\s+C[A0-9][A-Z0-9]{5,}$/, "").trim();
  return s || source.toUpperCase().trim();
}

const CLASS_LABELS: Record<IncomeClass, string> = {
  salary: "Salary/Payroll",
  business_revenue: "Business revenue",
  government: "Government",
  interest_dividends: "Interest/Dividends",
  insurance_reimbursement: "Insurance/benefit reimbursement",
  refund_reversal: "Refund/reversal",
  miscellaneous: "Miscellaneous",
  cash_deposit: "Cash deposit",
  own_transfer: "Own-account transfer",
  needs_review: "Needs review",
};

export function classLabel(klass: IncomeClass): string {
  return CLASS_LABELS[klass];
}

// Signals aggregated across a payer's transactions, used by the interpreter.
interface PayerSignals {
  text: string; // all descriptions + merchants, upper-cased
  txnTypes: Set<string>;
  categoryNames: Set<string>;
  categoryKinds: Set<string>;
  anyTransfer: boolean;
  anyManualCategory: boolean;
  isBusinessAny: boolean;
  allBusiness: boolean;
}

function hasAny(text: string, needles: string[]): string | null {
  for (const n of needles) if (text.includes(n)) return n;
  return null;
}

const TRANSFER_MARKERS = [
  "ONLINE BANKING TRANSFER",
  "INTERNET TRANSFER",
  "MB-TRANSFER",
  "FUNDS TRANSFER",
  "WEB TRANSFER",
  "TRANSFER FROM",
  "TRANSFER TO",
  "WS INV",
  "WEALTHSIMPLE",
];
const CASH_MARKERS = [
  "ABM DEPOSIT",
  "ATM DEPOSIT",
  "CASH DEPOSIT",
  "DEPOSIT ABM",
  "MOBILE DEPOSIT",
];
// Deliberately specific: a bare "CANADA" would match company names like
// "CANADA INC", so government needs a concrete programme / agency marker.
const GOVERNMENT_MARKERS = [
  "CANADA REVENUE",
  "GOVERNMENT OF CANADA",
  "CANADA FED",
  "CANADA PRO",
  "CRA ",
  " CRA",
  "GST",
  "HST",
  "CARBON",
  "CLIMATE",
  "CCB",
  "CHILD BENEFIT",
  "TAX REFUND",
  "PROV OF",
  "GOVT",
  "CPP",
  " EI ",
];
const INTEREST_MARKERS = ["INTEREST", "DIVIDEND", "DISTRIBUTION"];
const INSURANCE_MARKERS = [
  "INSURANCE",
  "BENEFIT",
  "CLAIM",
  "REIMBURS",
  "SUN LIFE",
  "SUNLIFE",
  "MANULIFE",
  "CANADA LIFE",
  "GREEN SHIELD",
  "GREENSHIELD",
  "BLUE CROSS",
];
const REFUND_MARKERS = ["REFUND", "REVERSAL", "CREDIT MEMO", "CHARGEBACK", "RETURNED ITEM"];
const PAYROLL_MARKERS = ["PAYROLL", "PAY/PAIE", "PAIE DE", "PAY - ", "DIRECT DEP"];
const ETRANSFER_MARKERS = ["E-TRANSFER", "ETRANSFER", "INTERAC", "E-TFR", "EMAIL TRNSFR"];

export interface Interpretation {
  class: IncomeClass;
  label: string;
  reason: string;
  confidence: "high" | "medium" | "low";
}

/** Auto-interpret a payer from its aggregated signals (first match wins). */
export function interpretPayer(s: PayerSignals): Interpretation {
  const t = s.text;
  const make = (
    klass: IncomeClass,
    confidence: Interpretation["confidence"],
    reason: string,
  ): Interpretation => ({ class: klass, label: CLASS_LABELS[klass], reason, confidence });

  if (s.anyTransfer) return make("own_transfer", "high", "Already marked as a transfer");
  const transferHit = hasAny(t, TRANSFER_MARKERS);
  if (transferHit)
    return make(
      "own_transfer",
      "medium",
      `Looks like an own-account transfer (“${transferHit.trim()}”)`,
    );

  const cashHit = hasAny(t, CASH_MARKERS);
  if (cashHit)
    return make("cash_deposit", "medium", `Cash/ABM deposit (“${cashHit.trim()}”) — not income`);

  if (s.txnTypes.has("payroll") || s.categoryNames.has("Salary/Payroll")) {
    return make(
      "salary",
      s.anyManualCategory ? "high" : "high",
      "Payroll deposit / Salary category",
    );
  }
  const payrollHit = hasAny(t, PAYROLL_MARKERS);
  if (payrollHit) return make("salary", "medium", `Payroll keyword (“${payrollHit.trim()}”)`);

  const govHit = hasAny(t, GOVERNMENT_MARKERS);
  if (govHit) return make("government", "medium", `Government keyword (“${govHit.trim()}”)`);

  if (s.txnTypes.has("interest") || s.txnTypes.has("dividend")) {
    return make("interest_dividends", "high", "Interest / dividend transaction type");
  }
  const intHit = hasAny(t, INTEREST_MARKERS);
  if (intHit)
    return make("interest_dividends", "medium", `Interest/dividend keyword (“${intHit.trim()}”)`);

  const insHit = hasAny(t, INSURANCE_MARKERS);
  if (insHit)
    return make(
      "insurance_reimbursement",
      "medium",
      `Insurance/benefit keyword (“${insHit.trim()}”)`,
    );

  if (s.txnTypes.has("refund")) return make("refund_reversal", "high", "Refund transaction type");
  const refHit = hasAny(t, REFUND_MARKERS);
  if (refHit)
    return make("refund_reversal", "medium", `Refund/reversal keyword (“${refHit.trim()}”)`);

  const etHit = hasAny(t, ETRANSFER_MARKERS) || s.txnTypes.has("e_transfer");
  if (s.allBusiness && !etHit) {
    return make("business_revenue", "medium", "Credit into a corporate account");
  }
  if (etHit) {
    // E-transfers from individuals: marketplace sales or friends.
    const hint = typeof etHit === "string" ? ` (“${etHit.trim()}”)` : "";
    return make("miscellaneous", "medium", `E-transfer from an individual${hint}`);
  }
  if (s.isBusinessAny) return make("business_revenue", "low", "Credit into a corporate account");

  return make("needs_review", "low", "No confident interpretation");
}

// ---------------------------------------------------------------------------
// Row loading + grouping
// ---------------------------------------------------------------------------

type FxRate = { currency: string; asOf: string; rateToCad: number };

function toCadCents(
  amountCents: number,
  currency: string,
  postedDate: string,
  rates: FxRate[],
): number {
  if (currency === "CAD") return amountCents;
  const forCurrency = rates
    .filter((r) => r.currency === currency)
    .sort((a, b) => a.asOf.localeCompare(b.asOf));
  if (forCurrency.length === 0) return amountCents;
  let rate = forCurrency[0]!.rateToCad;
  for (const r of forCurrency) {
    if (r.asOf <= postedDate) rate = r.rateToCad;
    else break;
  }
  return Math.round(amountCents * rate);
}

function accountLabel(row: {
  institution: string;
  accountProduct: string | null;
  accountType: string;
  accountLast4: string | null;
  accountDisplayName: string | null;
  aliasName: string | null;
  owner: string;
}): string {
  if (row.aliasName) return row.aliasName;
  if (row.accountDisplayName) return row.accountDisplayName;
  const product = row.accountProduct ?? row.accountType;
  const base = `${row.institution} ${product}`;
  const masked = row.accountLast4 ? `${base} ····${row.accountLast4}` : base;
  return `${masked} · ${row.owner}`;
}

const incomeColumns = {
  id: schema.transactions.id,
  accountId: schema.transactions.accountId,
  postedDate: schema.transactions.postedDate,
  description: schema.transactions.description,
  merchant: schema.transactions.merchant,
  amountCents: schema.transactions.amountCents,
  currency: schema.transactions.currency,
  txnType: schema.transactions.txnType,
  categoryId: schema.transactions.categoryId,
  categoryName: schema.categories.name,
  categoryKind: schema.categories.kind,
  categorySource: schema.transactions.categorySource,
  isTransfer: schema.transactions.isTransfer,
  transferSource: schema.transactions.transferSource,
  institution: schema.institutions.name,
  accountType: schema.accounts.type,
  owner: schema.accounts.owner,
  isBusiness: schema.accounts.isBusiness,
  accountProduct: schema.accounts.product,
  accountLast4: schema.accounts.accountLast4,
  accountDisplayName: schema.accounts.displayName,
  aliasName: schema.accountAliases.name,
};

type IncomeRow = {
  id: number;
  accountId: number;
  postedDate: string;
  description: string;
  merchant: string | null;
  amountCents: number;
  currency: string;
  txnType: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categoryKind: string | null;
  categorySource: "rule" | "manual" | null;
  isTransfer: boolean;
  transferSource: "rule" | "match" | "manual" | null;
  institution: string;
  accountType: string;
  owner: string;
  isBusiness: boolean;
  accountProduct: string | null;
  accountLast4: string | null;
  accountDisplayName: string | null;
  aliasName: string | null;
};

async function loadCreditRows(db: Database, conds: SQL[]): Promise<IncomeRow[]> {
  const where = conds.length ? and(...conds) : undefined;
  return (await db
    .select(incomeColumns)
    .from(schema.transactions)
    .leftJoin(schema.categories, eq(schema.transactions.categoryId, schema.categories.id))
    .innerJoin(schema.accounts, eq(schema.transactions.accountId, schema.accounts.id))
    .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
    .leftJoin(schema.accountAliases, eq(schema.accounts.aliasId, schema.accountAliases.id))
    .where(where)
    .orderBy(desc(schema.transactions.postedDate), desc(schema.transactions.id))) as IncomeRow[];
}

/** Map every normalised payer string to its alias id/name. */
async function loadAliasMap(db: Database): Promise<Map<string, { id: number; name: string }>> {
  const rows = await db
    .select({
      id: schema.payerAliases.id,
      name: schema.payerAliases.name,
      payerString: schema.payerAliasStrings.payerString,
    })
    .from(schema.payerAliasStrings)
    .innerJoin(schema.payerAliases, eq(schema.payerAliasStrings.aliasId, schema.payerAliases.id));
  const map = new Map<string, { id: number; name: string }>();
  for (const r of rows) map.set(r.payerString.toUpperCase(), { id: r.id, name: r.name });
  return map;
}

async function loadFxRates(db: Database): Promise<FxRate[]> {
  const rows = await db
    .select({
      currency: schema.fxRates.currency,
      asOf: schema.fxRates.asOf,
      rateToCad: schema.fxRates.rateToCad,
    })
    .from(schema.fxRates);
  return rows.map((r) => ({ currency: r.currency, asOf: r.asOf, rateToCad: Number(r.rateToCad) }));
}

export async function computeIncome(
  db: Database,
  filters: {
    year?: number;
    owner?: string;
    class?: IncomeClass;
    needsReview?: boolean;
    uncategorised?: boolean;
  } = {},
) {
  const conds: SQL[] = [eq(schema.transactions.direction, "credit")];
  if (filters.owner) conds.push(eq(schema.accounts.owner, filters.owner as never));
  if (filters.year !== undefined) {
    conds.push(sql`extract(year from ${schema.transactions.postedDate}) = ${filters.year}`);
  }
  const [rows, aliasMap, fxRates] = await Promise.all([
    loadCreditRows(db, conds),
    loadAliasMap(db),
    loadFxRates(db),
  ]);

  interface Group {
    key: string;
    payer: string;
    aliasId: number | null;
    rawStrings: Set<string>;
    rows: IncomeRow[];
    cadByRow: number[];
  }
  const groups = new Map<string, Group>();
  const yearsSet = new Set<number>();

  for (const row of rows) {
    const norm = normalizePayer(row.description, row.merchant);
    const alias = aliasMap.get(norm.toUpperCase());
    const key = alias ? `alias:${alias.id}` : norm;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        payer: alias ? alias.name : norm,
        aliasId: alias ? alias.id : null,
        rawStrings: new Set(),
        rows: [],
        cadByRow: [],
      };
      groups.set(key, g);
    }
    g.rawStrings.add(row.description);
    g.rows.push(row);
    g.cadByRow.push(toCadCents(row.amountCents, row.currency, row.postedDate, fxRates));
    yearsSet.add(Number(row.postedDate.slice(0, 4)));
  }

  const built = [...groups.values()].map((g) => {
    const signals: PayerSignals = {
      text: g.rows
        .map((r) => `${r.description} ${r.merchant ?? ""}`)
        .join(" | ")
        .toUpperCase(),
      txnTypes: new Set(g.rows.map((r) => r.txnType).filter((x): x is string => !!x)),
      categoryNames: new Set(g.rows.map((r) => r.categoryName).filter((x): x is string => !!x)),
      categoryKinds: new Set(g.rows.map((r) => r.categoryKind).filter((x): x is string => !!x)),
      anyTransfer: g.rows.some((r) => r.isTransfer),
      anyManualCategory: g.rows.some((r) => r.categorySource === "manual"),
      isBusinessAny: g.rows.some((r) => r.isBusiness),
      allBusiness: g.rows.every((r) => r.isBusiness),
    };
    const interpretation = interpretPayer(signals);

    const totalCadCents = g.cadByRow.reduce((s, c) => s + c, 0);
    const dates = g.rows.map((r) => r.postedDate).sort();

    // Dominant category (by CAD total) for the payer header + rule default.
    const catTotals = new Map<number, { name: string | null; cents: number }>();
    g.rows.forEach((r, i) => {
      if (r.categoryId === null) return;
      const e = catTotals.get(r.categoryId) ?? { name: r.categoryName, cents: 0 };
      e.cents += g.cadByRow[i]!;
      catTotals.set(r.categoryId, e);
    });
    let categoryId: number | null = null;
    let categoryName: string | null = null;
    let best = -1;
    for (const [id, e] of catTotals) {
      if (e.cents > best) {
        best = e.cents;
        categoryId = id;
        categoryName = e.name;
      }
    }

    // Per-account split.
    const acctMap = new Map<
      string,
      { owner: string; isBusiness: boolean; cadCents: number; txnCount: number }
    >();
    g.rows.forEach((r, i) => {
      const k = `${r.owner}:${r.isBusiness}`;
      const e = acctMap.get(k) ?? {
        owner: r.owner,
        isBusiness: r.isBusiness,
        cadCents: 0,
        txnCount: 0,
      };
      e.cadCents += g.cadByRow[i]!;
      e.txnCount += 1;
      acctMap.set(k, e);
    });

    // Monthly + yearly rollups.
    const monthMap = new Map<string, number>();
    const yearMap = new Map<number, number>();
    g.rows.forEach((r, i) => {
      const m = r.postedDate.slice(0, 7);
      monthMap.set(m, (monthMap.get(m) ?? 0) + g.cadByRow[i]!);
      const y = Number(r.postedDate.slice(0, 4));
      yearMap.set(y, (yearMap.get(y) ?? 0) + g.cadByRow[i]!);
    });

    const uncategorised = g.rows.some((r) => r.categoryId === null);
    const needsReview =
      interpretation.class === "needs_review" || interpretation.confidence === "low";

    return {
      key: g.key,
      payer: g.payer,
      aliasId: g.aliasId,
      rawStrings: [...g.rawStrings].sort(),
      interpretation,
      categoryId,
      categoryName,
      needsReview,
      uncategorised,
      totalCadCents,
      txnCount: g.rows.length,
      firstDate: dates[0]!,
      lastDate: dates[dates.length - 1]!,
      byAccount: [...acctMap.values()].sort((a, b) => b.cadCents - a.cadCents),
      monthly: [...monthMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([month, cadCents]) => ({ month, cadCents })),
      yearly: [...yearMap.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([year, cadCents]) => ({ year, cadCents })),
      transactions: g.rows.map((r) => ({
        id: r.id,
        accountId: r.accountId,
        accountLabel: accountLabel(r),
        owner: r.owner as never,
        isBusiness: r.isBusiness,
        postedDate: r.postedDate,
        description: r.description,
        amountCents: r.amountCents,
        currency: r.currency,
        txnType: r.txnType,
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        categorySource: r.categorySource,
        isTransfer: r.isTransfer,
        transferSource: r.transferSource,
      })),
    };
  });

  built.sort((a, b) => b.totalCadCents - a.totalCadCents);

  // Salary-by-payer-by-account (built before the display filters narrow the set).
  const salaryGroups = new Map<
    string,
    {
      owner: string;
      isBusiness: boolean;
      totalCadCents: number;
      payers: { payer: string; cadCents: number }[];
    }
  >();
  for (const p of built) {
    if (p.interpretation.class !== "salary") continue;
    for (const a of p.byAccount) {
      const k = `${a.owner}:${a.isBusiness}`;
      const e = salaryGroups.get(k) ?? {
        owner: a.owner,
        isBusiness: a.isBusiness,
        totalCadCents: 0,
        payers: [],
      };
      e.totalCadCents += a.cadCents;
      e.payers.push({ payer: p.payer, cadCents: a.cadCents });
      salaryGroups.set(k, e);
    }
  }
  const salaryByAccount = [...salaryGroups.values()]
    .map((g) => ({ ...g, payers: g.payers.sort((a, b) => b.cadCents - a.cadCents) }))
    .sort((a, b) => b.totalCadCents - a.totalCadCents);

  // Class summary across the (year/owner-filtered) set.
  const classCounts = new Map<IncomeClass, number>();
  for (const p of built)
    classCounts.set(p.interpretation.class, (classCounts.get(p.interpretation.class) ?? 0) + 1);
  const classes = [...classCounts.entries()]
    .map(([klass, count]) => ({ class: klass, label: CLASS_LABELS[klass], count }))
    .sort((a, b) => b.count - a.count);

  // Display filters.
  let payers = built;
  if (filters.class) payers = payers.filter((p) => p.interpretation.class === filters.class);
  if (filters.needsReview) payers = payers.filter((p) => p.needsReview);
  if (filters.uncategorised) payers = payers.filter((p) => p.uncategorised);

  return {
    payers,
    salaryByAccount,
    years: [...yearsSet].sort((a, b) => b - a),
    classes,
  };
}

// ---------------------------------------------------------------------------
// Payer-level classification
// ---------------------------------------------------------------------------

async function classifyPayer(
  db: Database,
  body: z.infer<typeof classifyPayerRequest>,
): Promise<z.infer<typeof classifyPayerResponse>> {
  const stringSet = new Set(body.strings.map((s) => s.toUpperCase()));
  stringSet.add(body.payerKey.toUpperCase());

  // Resolve the Transfer category when marking transfers without a category.
  const categoryId = body.categoryId ?? null;
  let transferCatId: number | null = null;
  if (body.markTransfer) {
    const [tc] = await db
      .select({ id: schema.categories.id })
      .from(schema.categories)
      .where(and(eq(schema.categories.name, "Transfer"), eq(schema.categories.kind, "transfer")))
      .limit(1);
    transferCatId = tc?.id ?? null;
  }

  // Create / update a rule for future imports.
  let ruleId: number | null = null;
  if (body.createRule) {
    const ruleCategoryId = categoryId ?? transferCatId;
    if (ruleCategoryId !== null) {
      for (const raw of body.strings) {
        const pattern = raw.toLowerCase().trim();
        if (pattern.length < 3) continue;
        const [existing] = await db
          .select({ id: schema.categoryRules.id })
          .from(schema.categoryRules)
          .where(
            and(
              eq(schema.categoryRules.field, "description"),
              eq(schema.categoryRules.pattern, pattern),
            ),
          )
          .limit(1);
        if (existing) {
          await db
            .update(schema.categoryRules)
            .set({ categoryId: ruleCategoryId, setsTransfer: body.markTransfer ?? false })
            .where(eq(schema.categoryRules.id, existing.id));
          ruleId ??= existing.id;
        } else {
          const [row] = await db
            .insert(schema.categoryRules)
            .values({
              matchType: "contains",
              field: "description",
              pattern,
              priority: 160,
              categoryId: ruleCategoryId,
              setsTransfer: body.markTransfer ?? false,
            })
            .returning({ id: schema.categoryRules.id });
          ruleId ??= row!.id;
        }
      }
    }
  }

  // Apply to existing credit transactions in the payer group.
  const rows = await loadCreditRows(db, [eq(schema.transactions.direction, "credit")]);
  let updated = 0;
  let markedTransfer = 0;
  let skippedManual = 0;
  for (const r of rows) {
    const norm = normalizePayer(r.description, r.merchant).toUpperCase();
    if (!stringSet.has(norm)) continue;

    const update: Partial<typeof schema.transactions.$inferInsert> = {};
    if (body.categoryId !== undefined) {
      if (r.categorySource === "manual") {
        skippedManual += 1;
      } else {
        update.categoryId = categoryId;
        update.categorySource = "rule";
      }
    }
    if (body.markTransfer) {
      if (r.transferSource === "manual") {
        skippedManual += 1;
      } else {
        update.isTransfer = true;
        update.transferSource = "rule";
        if (!update.categoryId && transferCatId && r.categorySource !== "manual") {
          update.categoryId = transferCatId;
          update.categorySource = "rule";
        }
        markedTransfer += 1;
      }
    }
    if (Object.keys(update).length > 0) {
      await db.update(schema.transactions).set(update).where(eq(schema.transactions.id, r.id));
      updated += 1;
    }
  }

  return { updated, markedTransfer, skippedManual, ruleId };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const incomeQuery = z.object({
  year: z.coerce.number().int().optional(),
  owner: accountOwnerEnum.optional(),
  class: incomeClassEnum.optional(),
  needsReview: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  uncategorised: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
});

export function createIncomeRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", zValidator("query", incomeQuery), async (c) => {
    const q = c.req.valid("query");
    const result = await computeIncome(db, q);
    return c.json(incomeResponse.parse(result));
  });

  app.get("/aliases", async (c) => {
    const aliases = await db
      .select({
        id: schema.payerAliases.id,
        name: schema.payerAliases.name,
        notes: schema.payerAliases.notes,
      })
      .from(schema.payerAliases)
      .orderBy(schema.payerAliases.name);
    const strings = await db
      .select({
        aliasId: schema.payerAliasStrings.aliasId,
        payerString: schema.payerAliasStrings.payerString,
      })
      .from(schema.payerAliasStrings);
    const byAlias = new Map<number, string[]>();
    for (const s of strings) {
      const list = byAlias.get(s.aliasId) ?? [];
      list.push(s.payerString);
      byAlias.set(s.aliasId, list);
    }
    return c.json(
      payerAliasesResponse.parse({
        aliases: aliases.map((a) => ({ ...a, strings: (byAlias.get(a.id) ?? []).sort() })),
      }),
    );
  });

  app.post("/merge", zValidator("json", mergePayersRequest), async (c) => {
    const body = c.req.valid("json");
    const normalisedStrings = [
      ...new Set(body.strings.map((s) => s.toUpperCase().trim()).filter(Boolean)),
    ];

    const [alias] = await db
      .insert(schema.payerAliases)
      .values({ name: body.name, notes: body.notes ?? null })
      .onConflictDoUpdate({
        target: schema.payerAliases.name,
        set: { notes: body.notes ?? null },
      })
      .returning({ id: schema.payerAliases.id });

    for (const str of normalisedStrings) {
      await db
        .insert(schema.payerAliasStrings)
        .values({ aliasId: alias!.id, payerString: str })
        .onConflictDoUpdate({
          target: schema.payerAliasStrings.payerString,
          set: { aliasId: alias!.id },
        });
    }
    return c.json({ id: alias!.id, name: body.name, strings: normalisedStrings }, 201);
  });

  app.delete("/aliases/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const [row] = await db
      .delete(schema.payerAliases)
      .where(eq(schema.payerAliases.id, id))
      .returning({ id: schema.payerAliases.id });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/classify", zValidator("json", classifyPayerRequest), async (c) => {
    const body = c.req.valid("json");
    const result = await classifyPayer(db, body);
    return c.json(classifyPayerResponse.parse(result));
  });

  return app;
}

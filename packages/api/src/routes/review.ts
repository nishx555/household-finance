// "Needs review" + "Learn from me" endpoints.
//
// GET  /review/groups  - uncategorised living-expense spending grouped by a
//                        normalised merchant key, largest CAD totals first, for
//                        the Needs review queue.
// POST /review/preview - given a match pattern, count how many transactions it
//                        would categorise, and how many are skipped because a
//                        human already set their category or transfer flag.
// POST /review/apply   - categorise every matching NON-manual transaction and,
//                        optionally, create a category rule so future imports
//                        follow the same decision.
//
// "Uncategorised spending" is read from v_txn_facts (the same classifier the
// Overview and Spending pages use): overview_class = 'spending' AND no category.
// Money is integer CAD cents (net_cad_amount_cents), so refunds subtract and
// foreign-currency rows are converted.
//
// A human decision always wins: apply never overwrites a row whose
// category_source is 'manual' or whose transfer_source is 'manual'. Those rows
// are reported as skipped so the UI can tell the user before anything changes.
import { and, eq, inArray, isNull } from "drizzle-orm";
import { bigint, integer, pgView, text } from "drizzle-orm/pg-core";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";

/** The columns of the existing v_txn_facts view this route reads. */
const txnFacts = pgView("v_txn_facts", {
  id: integer("id"),
  categoryId: integer("category_id"),
  overviewClass: text("overview_class"),
  netCadAmountCents: bigint("net_cad_amount_cents", { mode: "number" }),
}).existing();

// Canadian province/territory codes that trail a statement merchant string.
const PROVINCE_CODES = new Set([
  "ON",
  "QC",
  "BC",
  "AB",
  "MB",
  "SK",
  "NS",
  "NB",
  "PE",
  "NL",
  "NT",
  "NU",
  "YT",
]);

/**
 * A stable grouping key for "the same merchant". Prefers the parsed merchant,
 * falls back to the raw description, uppercases, drops leading statement symbols
 * and a trailing run of location noise (province codes and bare numbers). It is
 * deliberately light: it only collapses obvious location suffixes so brands like
 * "WHOLE FOODS MARKET CAN MISSISSAUGA ON" group together.
 */
export function normalizeMerchant(merchant: string | null, description: string): string {
  const raw = (merchant ?? "").trim() || description || "";
  const cleaned = raw
    .toUpperCase()
    .replace(/^[\s^*#]+/, "")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = cleaned.split(" ");
  while (tokens.length > 1) {
    const last = tokens[tokens.length - 1]!;
    if (PROVINCE_CODES.has(last) || /^#?\d[\d-]*$/.test(last)) {
      tokens.pop();
      continue;
    }
    break;
  }
  return tokens.join(" ").trim() || cleaned;
}

/** The value a rule tests: description, or description_norm for merchant rules. */
function matchValue(
  field: "description" | "merchant",
  row: { description: string; descriptionNorm: string },
): string {
  return field === "merchant" ? row.descriptionNorm : row.description;
}

/** Same matching semantics as the rules engine (case-insensitive). */
function isMatch(matchType: "contains" | "regex", pattern: string, value: string): boolean {
  if (matchType === "regex") {
    try {
      return new RegExp(pattern, "i").test(value);
    } catch {
      return false;
    }
  }
  return value.toLowerCase().includes(pattern.toLowerCase());
}

const groupsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});

const matchBody = z.object({
  field: z.enum(["description", "merchant"]).optional().default("description"),
  matchType: z.enum(["contains", "regex"]).optional().default("contains"),
  pattern: z.string().min(1).max(200),
});

const applyBody = matchBody.extend({
  categoryId: z.number().int(),
  createRule: z.boolean().optional().default(false),
  priority: z.number().int().min(0).max(1000).optional().default(100),
});

export function createReviewRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  // Uncategorised spending grouped by normalised merchant, largest first.
  app.get("/groups", zValidator("query", groupsQuery), async (c) => {
    const { limit } = c.req.valid("query");
    const rows = await db
      .select({
        cents: txnFacts.netCadAmountCents,
        merchant: schema.transactions.merchant,
        description: schema.transactions.description,
      })
      .from(txnFacts)
      .innerJoin(schema.transactions, eq(schema.transactions.id, txnFacts.id))
      .where(and(eq(txnFacts.overviewClass, "spending"), isNull(txnFacts.categoryId)));

    type Group = {
      key: string;
      pattern: string;
      sampleDescription: string;
      merchant: string | null;
      count: number;
      totalCents: number;
    };
    const byKey = new Map<string, Group>();
    let totalCents = 0;
    for (const r of rows) {
      const cents = Number(r.cents ?? 0);
      totalCents += cents;
      const key = normalizeMerchant(r.merchant, r.description);
      let g = byKey.get(key);
      if (!g) {
        g = {
          key,
          pattern: key,
          sampleDescription: r.description,
          merchant: r.merchant,
          count: 0,
          totalCents: 0,
        };
        byKey.set(key, g);
      }
      g.count += 1;
      g.totalCents += cents;
    }

    const groups = [...byKey.values()]
      .sort((a, b) => Math.abs(b.totalCents) - Math.abs(a.totalCents) || b.count - a.count)
      .slice(0, limit);

    return c.json({
      groups,
      totalUncategorizedCount: rows.length,
      totalUncategorizedCents: totalCents,
    });
  });

  // How many transactions a pattern would touch (before anything changes).
  app.post("/preview", zValidator("json", matchBody), async (c) => {
    const { field, matchType, pattern } = c.req.valid("json");
    const txns = await db
      .select({
        description: schema.transactions.description,
        descriptionNorm: schema.transactions.descriptionNorm,
        categorySource: schema.transactions.categorySource,
        transferSource: schema.transactions.transferSource,
      })
      .from(schema.transactions);

    let matched = 0;
    let skippedManual = 0;
    const sample: string[] = [];
    for (const t of txns) {
      if (!isMatch(matchType, pattern, matchValue(field, t))) continue;
      matched += 1;
      if (t.categorySource === "manual" || t.transferSource === "manual") {
        skippedManual += 1;
      } else if (sample.length < 5) {
        sample.push(t.description);
      }
    }
    return c.json({ matched, applicable: matched - skippedManual, skippedManual, sample });
  });

  // Categorise every matching non-manual transaction; optionally create a rule.
  app.post("/apply", zValidator("json", applyBody), async (c) => {
    const { field, matchType, pattern, categoryId, createRule, priority } = c.req.valid("json");

    const [category] = await db
      .select({ id: schema.categories.id })
      .from(schema.categories)
      .where(eq(schema.categories.id, categoryId))
      .limit(1);
    if (!category) return c.json({ error: "unknown category" }, 400);

    const txns = await db
      .select({
        id: schema.transactions.id,
        description: schema.transactions.description,
        descriptionNorm: schema.transactions.descriptionNorm,
        categorySource: schema.transactions.categorySource,
        transferSource: schema.transactions.transferSource,
      })
      .from(schema.transactions);

    const applyIds: number[] = [];
    let skippedManual = 0;
    for (const t of txns) {
      if (!isMatch(matchType, pattern, matchValue(field, t))) continue;
      // A human decision wins: never overwrite a manual category, and never
      // touch a row the user manually marked (or unmarked) as a transfer.
      if (t.categorySource === "manual" || t.transferSource === "manual") {
        skippedManual += 1;
        continue;
      }
      applyIds.push(t.id);
    }

    if (applyIds.length > 0) {
      // The user chose this category for the whole group, so record it as a
      // manual decision: a later rule pass will leave it alone.
      await db
        .update(schema.transactions)
        .set({ categoryId, categorySource: "manual" })
        .where(inArray(schema.transactions.id, applyIds));
    }

    let ruleId: number | null = null;
    if (createRule) {
      const [rule] = await db
        .insert(schema.categoryRules)
        .values({
          matchType,
          field,
          pattern,
          priority,
          categoryId,
          setsTransfer: false,
        })
        .returning({ id: schema.categoryRules.id });
      ruleId = rule?.id ?? null;
    }

    return c.json({ updated: applyIds.length, skippedManual, ruleId });
  });

  return app;
}

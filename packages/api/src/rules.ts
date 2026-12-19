// Category rules: CRUD plus a re-runnable apply pass. The pass assigns each
// transaction the category of the highest-priority matching rule (and sets
// is_transfer where the rule says so) but NEVER overwrites a transaction whose
// category_source is 'manual' - a human decision always wins.
import { and, eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { readHouseholdPatterns } from "./settings.js";
import {
  applyRulesResponse,
  createRuleRequest,
  ruleResponse,
  rulesResponse,
  updateRuleRequest,
} from "./schemas.js";

type RuleRow = typeof schema.categoryRules.$inferSelect;

function matches(rule: RuleRow, description: string, descriptionNorm: string): boolean {
  const value = rule.field === "merchant" ? descriptionNorm : description;
  if (rule.matchType === "regex") {
    try {
      return new RegExp(rule.pattern, "i").test(value);
    } catch {
      return false; // a malformed stored pattern never matches
    }
  }
  return value.toLowerCase().includes(rule.pattern.toLowerCase());
}

/**
 * Re-apply every rule to every non-manual transaction. Returns how many
 * transactions were (re)categorized by a rule and how many were marked transfer.
 */
export async function applyRules(db: Database): Promise<{
  categorized: number;
  markedTransfer: number;
}> {
  const rules = await db
    .select()
    .from(schema.categoryRules)
    .orderBy(schema.categoryRules.priority, schema.categoryRules.id);
  // Highest priority first.
  rules.sort((a, b) => b.priority - a.priority || a.id - b.id);

  const txns = await db
    .select({
      id: schema.transactions.id,
      accountId: schema.transactions.accountId,
      description: schema.transactions.description,
      descriptionNorm: schema.transactions.descriptionNorm,
      txnType: schema.transactions.txnType,
      categorySource: schema.transactions.categorySource,
      transferSource: schema.transactions.transferSource,
    })
    .from(schema.transactions);

  let categorized = 0;
  let markedTransfer = 0;

  for (const txn of txns) {
    if (txn.categorySource === "manual") continue; // manual wins, never overwritten
    const rule = rules.find(
      (r) =>
        (r.accountId === null || r.accountId === txn.accountId) &&
        matches(r, txn.description, txn.descriptionNorm),
    );
    if (!rule) continue;

    const update: Partial<typeof schema.transactions.$inferInsert> = {
      categoryId: rule.categoryId,
      categorySource: "rule",
    };
    // Automation may set is_transfer only when nobody set it manually. A leg the
    // transfer matcher paired ('match') keeps that provenance so a later
    // match-transfers run can still reset and re-pair it; downgrading it to
    // 'rule' would strand the leg and leak it back into spending on re-run.
    if (rule.setsTransfer && txn.transferSource !== "manual") {
      update.isTransfer = true;
      if (txn.transferSource !== "match") update.transferSource = "rule";
      markedTransfer += 1;
    }
    await db.update(schema.transactions).set(update).where(eq(schema.transactions.id, txn.id));
    categorized += 1;
  }

  // Household-name pass: own-name / household-member e-transfers and funds
  // transfers that the generic rules cannot catch without a name. A row counts
  // when it is an e-transfer (or matches a transfer marker) AND its description
  // contains one of the user-configured household name substrings. Never touch a
  // row whose transfer flag was set manually.
  const patterns = (await readHouseholdPatterns(db))
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);
  const transferRules = rules.filter((r) => r.setsTransfer);
  const [transferCat] = await db
    .select({ id: schema.categories.id })
    .from(schema.categories)
    .where(and(eq(schema.categories.name, "Transfer"), eq(schema.categories.kind, "transfer")))
    .limit(1);

  if (patterns.length > 0 && transferCat) {
    for (const txn of txns) {
      // Leave manual rows and matcher-paired rows ('match') untouched: both are
      // already settled transfers and overwriting their provenance would break
      // the matcher's ability to reset its own pairings on a re-run.
      if (txn.transferSource === "manual" || txn.transferSource === "match") continue;
      const descLower = txn.description.toLowerCase();
      const hasHouseholdName = patterns.some((p) => descLower.includes(p));
      if (!hasHouseholdName) continue;
      const isTransferLike =
        txn.txnType === "e_transfer" ||
        transferRules.some((r) => matches(r, txn.description, txn.descriptionNorm));
      if (!isTransferLike) continue;

      const update: Partial<typeof schema.transactions.$inferInsert> = {
        isTransfer: true,
        transferSource: "rule",
      };
      // Keep a manual category choice; otherwise label it Transfer.
      if (txn.categorySource !== "manual") {
        update.categoryId = transferCat.id;
        update.categorySource = "rule";
      }
      await db.update(schema.transactions).set(update).where(eq(schema.transactions.id, txn.id));
      markedTransfer += 1;
    }
  }

  return { categorized, markedTransfer };
}

function serialize(row: RuleRow) {
  return {
    id: row.id,
    matchType: row.matchType,
    field: row.field,
    pattern: row.pattern,
    accountId: row.accountId,
    priority: row.priority,
    categoryId: row.categoryId,
    setsTransfer: row.setsTransfer,
  };
}

export function createRulesRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const rows = await db
      .select()
      .from(schema.categoryRules)
      .orderBy(schema.categoryRules.priority, schema.categoryRules.id);
    return c.json(rulesResponse.parse({ rules: rows.map(serialize) }));
  });

  app.post("/", zValidator("json", createRuleRequest), async (c) => {
    const body = c.req.valid("json");
    const [row] = await db
      .insert(schema.categoryRules)
      .values({
        matchType: body.matchType,
        field: body.field,
        pattern: body.pattern,
        accountId: body.accountId ?? null,
        priority: body.priority ?? 0,
        categoryId: body.categoryId,
        setsTransfer: body.setsTransfer ?? false,
      })
      .returning();
    return c.json(ruleResponse.parse(serialize(row!)), 201);
  });

  app.patch("/:id", zValidator("json", updateRuleRequest), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const body = c.req.valid("json");
    const [row] = await db
      .update(schema.categoryRules)
      .set(body)
      .where(eq(schema.categoryRules.id, id))
      .returning();
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json(ruleResponse.parse(serialize(row)));
  });

  app.delete("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const [row] = await db
      .delete(schema.categoryRules)
      .where(eq(schema.categoryRules.id, id))
      .returning({ id: schema.categoryRules.id });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  app.post("/apply", async (c) => {
    const result = await applyRules(db);
    return c.json(applyRulesResponse.parse(result));
  });

  return app;
}

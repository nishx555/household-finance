// Account aliases (account groups): CRUD plus the raw-account inventory and the
// auto-suggested groupings for the management UI. Aliases are user data; nothing
// here is touched by re-imports. Assigning an account to an alias is
// PATCH /accounts/:id {aliasId} (in routes/accounts.ts).
import { asc, eq, sql } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import {
  aliasesResponse,
  aliasItem,
  aliasSuggestionsResponse,
  createAliasRequest,
  rawAccountsResponse,
  updateAliasRequest,
} from "./schemas.js";

type AliasRow = typeof schema.accountAliases.$inferSelect;

async function membersByAlias(db: Database): Promise<Map<number, number[]>> {
  const rows = await db
    .select({ id: schema.accounts.id, aliasId: schema.accounts.aliasId })
    .from(schema.accounts);
  const map = new Map<number, number[]>();
  for (const r of rows) {
    if (r.aliasId === null) continue;
    const list = map.get(r.aliasId);
    if (list) list.push(r.id);
    else map.set(r.aliasId, [r.id]);
  }
  return map;
}

function serializeAlias(row: AliasRow, accountIds: number[]) {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    type: row.type,
    isBusiness: row.isBusiness,
    color: row.color,
    icon: row.icon,
    sortOrder: row.sortOrder,
    notes: row.notes,
    accountIds,
  };
}

/** Raw-account inventory: one row per account with its statement span + txn count. */
async function rawAccounts(db: Database) {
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
      institution: schema.institutions.name,
      institutionId: schema.accounts.institutionId,
    })
    .from(schema.accounts)
    .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id));

  const spans = await db
    .select({
      accountId: schema.statements.accountId,
      first: sql<string | null>`min(${schema.statements.periodEnd})`,
      last: sql<string | null>`max(${schema.statements.periodEnd})`,
    })
    .from(schema.statements)
    .groupBy(schema.statements.accountId);
  const spanByAccount = new Map(spans.map((s) => [s.accountId, s]));

  const counts = await db
    .select({
      accountId: schema.transactions.accountId,
      count: sql<number>`count(*)::int`,
    })
    .from(schema.transactions)
    .groupBy(schema.transactions.accountId);
  const countByAccount = new Map(counts.map((c) => [c.accountId, c.count]));

  return accounts.map((a) => ({
    id: a.id,
    institution: a.institution,
    institutionId: a.institutionId,
    product: a.product,
    type: a.type,
    owner: a.owner,
    currency: a.currency,
    isBusiness: a.isBusiness,
    last4: a.last4,
    displayName: a.displayName,
    aliasId: a.aliasId,
    firstDate: spanByAccount.get(a.id)?.first ?? null,
    lastDate: spanByAccount.get(a.id)?.last ?? null,
    txnCount: countByAccount.get(a.id) ?? 0,
  }));
}

/** Non-overlapping date spans? (either span missing counts as non-overlapping). */
function nonOverlapping(
  a: { firstDate: string | null; lastDate: string | null },
  b: {
    firstDate: string | null;
    lastDate: string | null;
  },
): boolean {
  if (!a.firstDate || !a.lastDate || !b.firstDate || !b.lastDate) return true;
  return a.lastDate < b.firstDate || b.lastDate < a.firstDate;
}

export function createAliasesRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const [aliases, members] = await Promise.all([
      db
        .select()
        .from(schema.accountAliases)
        .orderBy(asc(schema.accountAliases.sortOrder), asc(schema.accountAliases.id)),
      membersByAlias(db),
    ]);
    return c.json(
      aliasesResponse.parse({
        aliases: aliases.map((a) => serializeAlias(a, members.get(a.id) ?? [])),
      }),
    );
  });

  app.get("/raw-accounts", async (c) => {
    const rows = await rawAccounts(db);
    return c.json(
      rawAccountsResponse.parse({
        accounts: rows.map((r) => ({
          id: r.id,
          institution: r.institution,
          product: r.product,
          type: r.type,
          owner: r.owner,
          currency: r.currency,
          isBusiness: r.isBusiness,
          last4: r.last4,
          displayName: r.displayName,
          aliasId: r.aliasId,
          firstDate: r.firstDate,
          lastDate: r.lastDate,
          txnCount: r.txnCount,
        })),
      }),
    );
  });

  // Suggest groupings: same institution + type + owner + product, 2+ accounts,
  // statement spans that don't overlap (a likely reissued card/number). Never
  // auto-applied -- the user confirms.
  app.get("/suggestions", async (c) => {
    const rows = await rawAccounts(db);
    const groups = new Map<string, typeof rows>();
    for (const r of rows) {
      const key = `${r.institutionId}|${r.type}|${r.owner}|${(r.product ?? "").toLowerCase()}`;
      const list = groups.get(key);
      if (list) list.push(r);
      else groups.set(key, [r]);
    }
    const suggestions = [];
    for (const [key, members] of groups) {
      if (members.length < 2) continue;
      // Only suggest when every pair of spans is non-overlapping.
      let ok = true;
      for (let i = 0; i < members.length && ok; i++) {
        for (let j = i + 1; j < members.length; j++) {
          if (!nonOverlapping(members[i]!, members[j]!)) {
            ok = false;
            break;
          }
        }
      }
      if (!ok) continue;
      const sample = members[0]!;
      const label = `${sample.institution} ${sample.product ?? sample.type} · ${sample.owner}`;
      suggestions.push({
        key,
        label,
        reason: `${members.length} accounts, same institution/type/owner/product, non-overlapping statement periods (likely a reissued card or changed number).`,
        accountIds: members.map((m) => m.id),
      });
    }
    return c.json(aliasSuggestionsResponse.parse({ suggestions }));
  });

  app.post("/", zValidator("json", createAliasRequest), async (c) => {
    const body = c.req.valid("json");
    const [row] = await db
      .insert(schema.accountAliases)
      .values({
        name: body.name,
        owner: body.owner ?? null,
        type: body.type ?? null,
        isBusiness: body.isBusiness ?? false,
        color: body.color ?? null,
        icon: body.icon ?? null,
        sortOrder: body.sortOrder ?? 0,
        notes: body.notes ?? null,
      })
      .returning();
    return c.json(aliasItem.parse(serializeAlias(row!, [])), 201);
  });

  app.patch("/:id", zValidator("json", updateAliasRequest), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const body = c.req.valid("json");
    const [row] = await db
      .update(schema.accountAliases)
      .set(body)
      .where(eq(schema.accountAliases.id, id))
      .returning();
    if (!row) return c.json({ error: "not found" }, 404);
    const members = await membersByAlias(db);
    return c.json(aliasItem.parse(serializeAlias(row, members.get(id) ?? [])));
  });

  app.delete("/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    // Detach member accounts first, then remove the alias.
    await db.update(schema.accounts).set({ aliasId: null }).where(eq(schema.accounts.aliasId, id));
    const [row] = await db
      .delete(schema.accountAliases)
      .where(eq(schema.accountAliases.id, id))
      .returning({ id: schema.accountAliases.id });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  return app;
}

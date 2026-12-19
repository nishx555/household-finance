// GET /transactions: search / filter / paginate. PATCH /transactions/:id:
// recategorize (category_source becomes 'manual', so the rule pass never
// overwrites it) and/or toggle is_transfer.
import { and, count, desc, eq, gte, ilike, lte, type SQL } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import {
  patchTransactionRequest,
  transactionsResponse,
  transactionItem,
  txnTypeEnum,
} from "../schemas.js";

// Column set for a transaction list row, joined with its category, account,
// institution and statement (the wide desktop table shows all of these).
const transactionRowColumns = {
  id: schema.transactions.id,
  accountId: schema.transactions.accountId,
  postedDate: schema.transactions.postedDate,
  transactionDate: schema.transactions.transactionDate,
  description: schema.transactions.description,
  merchant: schema.transactions.merchant,
  merchantLocation: schema.transactions.merchantLocation,
  amountCents: schema.transactions.amountCents,
  direction: schema.transactions.direction,
  currency: schema.transactions.currency,
  originalCurrency: schema.transactions.originalCurrency,
  originalAmountCents: schema.transactions.originalAmountCents,
  balanceAfterCents: schema.transactions.balanceAfterCents,
  txnType: schema.transactions.txnType,
  categoryId: schema.transactions.categoryId,
  categoryName: schema.categories.name,
  categorySource: schema.transactions.categorySource,
  isTransfer: schema.transactions.isTransfer,
  transferSource: schema.transactions.transferSource,
  tripId: schema.transactions.tripId,
  note: schema.transactions.note,
  isBigTicket: schema.transactions.isBigTicket,
  statementId: schema.transactions.statementId,
  documentId: schema.statements.documentId,
  institution: schema.institutions.name,
  accountType: schema.accounts.type,
  owner: schema.accounts.owner,
  isBusiness: schema.accounts.isBusiness,
  accountProduct: schema.accounts.product,
  accountLast4: schema.accounts.accountLast4,
  accountDisplayName: schema.accounts.displayName,
  aliasId: schema.accounts.aliasId,
  aliasName: schema.accountAliases.name,
};

// Build a readable account label: the alias name when linked, else the account's
// own name, else institution + product/type + ····last4 + owner.
function accountLabel(row: {
  institution: string;
  accountProduct: string | null;
  accountType: string;
  accountLast4: string | null;
  accountDisplayName: string | null;
  owner: string;
  aliasName: string | null;
}): string {
  if (row.aliasName) return row.aliasName;
  if (row.accountDisplayName) return row.accountDisplayName;
  const product = row.accountProduct ?? row.accountType;
  const base = `${row.institution} ${product}`;
  const masked = row.accountLast4 ? `${base} ····${row.accountLast4}` : base;
  return `${masked} · ${row.owner}`;
}

const listQuery = z.object({
  q: z.string().optional(),
  accountId: z.coerce.number().int().optional(),
  categoryId: z.coerce.number().int().optional(),
  from: z.string().optional(), // YYYY-MM-DD inclusive
  to: z.string().optional(), // YYYY-MM-DD inclusive
  direction: z.enum(["debit", "credit"]).optional(),
  isTransfer: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  // Own-account transfers are hidden by default; set includeTransfers=true to
  // show them. An explicit isTransfer filter (above) still wins over this.
  includeTransfers: z
    .enum(["true", "false"])
    .optional()
    .default("false")
    .transform((v) => v === "true"),
  // Personal vs business segment (Overview drilldown): filters on the owning
  // account's is_business flag.
  isBusiness: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  currency: z.string().length(3).optional(),
  txnType: txnTypeEnum.optional(),
  aliasId: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export function createTransactionsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", zValidator("query", listQuery), async (c) => {
    const {
      q,
      accountId,
      categoryId,
      from,
      to,
      direction,
      isTransfer,
      includeTransfers,
      isBusiness,
      currency,
      txnType,
      aliasId,
      limit,
      offset,
    } = c.req.valid("query");

    const conds: SQL[] = [];
    if (q) conds.push(ilike(schema.transactions.description, `%${q}%`));
    if (accountId !== undefined) conds.push(eq(schema.transactions.accountId, accountId));
    if (categoryId !== undefined) conds.push(eq(schema.transactions.categoryId, categoryId));
    if (from) conds.push(gte(schema.transactions.postedDate, from));
    if (to) conds.push(lte(schema.transactions.postedDate, to));
    if (direction) conds.push(eq(schema.transactions.direction, direction));
    // Explicit isTransfer wins; otherwise hide transfers unless includeTransfers.
    if (isTransfer !== undefined) conds.push(eq(schema.transactions.isTransfer, isTransfer));
    else if (!includeTransfers) conds.push(eq(schema.transactions.isTransfer, false));
    if (currency) conds.push(eq(schema.transactions.currency, currency));
    if (txnType) conds.push(eq(schema.transactions.txnType, txnType));
    if (isBusiness !== undefined) conds.push(eq(schema.accounts.isBusiness, isBusiness));
    if (aliasId !== undefined) conds.push(eq(schema.accounts.aliasId, aliasId));
    const where = conds.length ? and(...conds) : undefined;

    const rows = await db
      .select(transactionRowColumns)
      .from(schema.transactions)
      .leftJoin(schema.categories, eq(schema.transactions.categoryId, schema.categories.id))
      .innerJoin(schema.accounts, eq(schema.transactions.accountId, schema.accounts.id))
      .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
      .leftJoin(schema.accountAliases, eq(schema.accounts.aliasId, schema.accountAliases.id))
      .leftJoin(schema.statements, eq(schema.transactions.statementId, schema.statements.id))
      .where(where)
      .orderBy(desc(schema.transactions.postedDate), desc(schema.transactions.id))
      .limit(limit)
      .offset(offset);

    const [{ value: total } = { value: 0 }] = await db
      .select({ value: count() })
      .from(schema.transactions)
      .innerJoin(schema.accounts, eq(schema.transactions.accountId, schema.accounts.id))
      .where(where);

    return c.json(
      transactionsResponse.parse({
        items: rows.map((r) => ({ ...r, accountLabel: accountLabel(r) })),
        total,
        limit,
        offset,
      }),
    );
  });

  app.patch("/:id", zValidator("json", patchTransactionRequest), async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const body = c.req.valid("json");

    const update: Partial<typeof schema.transactions.$inferInsert> = {};
    if (body.categoryId !== undefined) {
      update.categoryId = body.categoryId;
      update.categorySource = "manual"; // manual choice wins over any rule
    }
    if (body.isTransfer !== undefined) {
      update.isTransfer = body.isTransfer;
      update.transferSource = "manual"; // manual choice wins over automation
    }

    const [updated] = await db
      .update(schema.transactions)
      .set(update)
      .where(eq(schema.transactions.id, id))
      .returning({ id: schema.transactions.id });
    if (!updated) return c.json({ error: "not found" }, 404);

    const [row] = await db
      .select(transactionRowColumns)
      .from(schema.transactions)
      .leftJoin(schema.categories, eq(schema.transactions.categoryId, schema.categories.id))
      .innerJoin(schema.accounts, eq(schema.transactions.accountId, schema.accounts.id))
      .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
      .leftJoin(schema.accountAliases, eq(schema.accounts.aliasId, schema.accountAliases.id))
      .leftJoin(schema.statements, eq(schema.transactions.statementId, schema.statements.id))
      .where(eq(schema.transactions.id, id))
      .limit(1);
    if (!row) return c.json({ error: "not found" }, 404);

    return c.json(transactionItem.parse({ ...row, accountLabel: accountLabel(row) }));
  });

  return app;
}

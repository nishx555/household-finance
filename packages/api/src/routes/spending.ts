// GET /spending/monthly: spending per month per category. Transfers are
// excluded (is_transfer = false) and only debits count as spending. Grouped in
// JS by YYYY-MM of the posted date; amounts stay in integer cents.
import { and, eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import { monthlySpendingResponse } from "../schemas.js";

const query = z.object({
  from: z.string().optional(),
  to: z.string().optional(),
  accountId: z.coerce.number().int().optional(),
});

export function createSpendingRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/monthly", zValidator("query", query), async (c) => {
    const { from, to, accountId } = c.req.valid("query");

    const conds = [
      eq(schema.transactions.isTransfer, false),
      eq(schema.transactions.direction, "debit"),
    ];
    if (accountId !== undefined) conds.push(eq(schema.transactions.accountId, accountId));

    const rows = await db
      .select({
        postedDate: schema.transactions.postedDate,
        amountCents: schema.transactions.amountCents,
        categoryId: schema.transactions.categoryId,
        categoryName: schema.categories.name,
      })
      .from(schema.transactions)
      .leftJoin(schema.categories, eq(schema.transactions.categoryId, schema.categories.id))
      .where(and(...conds));

    // Aggregate by month + category in memory.
    const acc = new Map<
      string,
      { month: string; categoryId: number | null; categoryName: string | null; totalCents: number }
    >();
    for (const r of rows) {
      const month = r.postedDate.slice(0, 7);
      if (from && r.postedDate < from) continue;
      if (to && r.postedDate > to) continue;
      const key = `${month}#${r.categoryId ?? "null"}`;
      const cur = acc.get(key);
      if (cur) {
        cur.totalCents += r.amountCents;
      } else {
        acc.set(key, {
          month,
          categoryId: r.categoryId,
          categoryName: r.categoryName,
          totalCents: r.amountCents,
        });
      }
    }

    const outRows = Array.from(acc.values()).sort(
      (a, b) =>
        a.month.localeCompare(b.month) ||
        (b.totalCents - a.totalCents) ||
        (a.categoryId ?? 0) - (b.categoryId ?? 0),
    );

    return c.json(monthlySpendingResponse.parse({ rows: outRows }));
  });

  return app;
}

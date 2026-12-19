// GET /spending/monthly: living-expense spending per month per category, in CAD.
//
// Reads v_txn_facts (the same classification the Overview uses) so the Spending
// page and the Overview agree: only overview_class = 'spending' counts, which
// leaves out own-account transfers, card payments, investments, debt payments,
// FX conversions and one-offs. Amounts are net_cad_amount_cents, so refunds and
// installment reversals subtract and USD rows are converted to CAD.
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { bigint, date, integer, pgView, text } from "drizzle-orm/pg-core";
import { type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import { monthlySpendingResponse } from "../schemas.js";

/** The columns of the existing v_txn_facts view this route reads. */
const txnFacts = pgView("v_txn_facts", {
  accountId: integer("account_id"),
  postedDate: date("posted_date"),
  month: text("month"),
  categoryId: integer("category_id"),
  categoryName: text("category_name"),
  overviewClass: text("overview_class"),
  netCadAmountCents: bigint("net_cad_amount_cents", { mode: "number" }),
}).existing();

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
    const conds = [eq(txnFacts.overviewClass, "spending")];
    if (accountId !== undefined) conds.push(eq(txnFacts.accountId, accountId));
    if (from) conds.push(gte(txnFacts.postedDate, from));
    if (to) conds.push(lte(txnFacts.postedDate, to));

    const total = sql<string>`coalesce(sum(${txnFacts.netCadAmountCents}), 0)`;
    const rows = await db
      .select({
        month: txnFacts.month,
        categoryId: txnFacts.categoryId,
        categoryName: txnFacts.categoryName,
        totalCents: total,
      })
      .from(txnFacts)
      .where(and(...conds))
      .groupBy(txnFacts.month, txnFacts.categoryId, txnFacts.categoryName);

    const outRows = rows
      .map((r) => ({
        month: r.month ?? "",
        categoryId: r.categoryId,
        categoryName: r.categoryName,
        totalCents: Number(r.totalCents),
      }))
      // Keep net-negative category-months (refunds larger than purchases) so the
      // totals match the Overview exactly; the chart draws them as zero height.
      .filter((r) => r.month !== "" && r.totalCents !== 0)
      .sort(
        (a, b) =>
          a.month.localeCompare(b.month) ||
          b.totalCents - a.totalCents ||
          (a.categoryId ?? 0) - (b.categoryId ?? 0),
      );
    return c.json(monthlySpendingResponse.parse({ rows: outRows }));
  });

  return app;
}

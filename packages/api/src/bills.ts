// Bills view: utility accounts (gas, hydro and mobility bills are modelled as
// type 'utility') plus Rogers credit-card statements, each reduced
// to one amount per month so the UI can draw a month-over-month trend. The bill
// amount is the statement's amount due, falling back to the closing balance.
import { eq, ilike, or } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { billsResponse } from "./schemas.js";

export async function computeBills(db: Database) {
  const rows = await db
    .select({
      institution: schema.institutions.name,
      accountType: schema.accounts.type,
      currency: schema.accounts.currency,
      periodStart: schema.statements.periodStart,
      periodEnd: schema.statements.periodEnd,
      amountDueCents: schema.statements.amountDueCents,
      closingBalanceCents: schema.statements.closingBalanceCents,
    })
    .from(schema.statements)
    .innerJoin(schema.accounts, eq(schema.statements.accountId, schema.accounts.id))
    .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
    .where(or(eq(schema.accounts.type, "utility"), ilike(schema.institutions.name, "%rogers%")));

  const bills = rows
    .map((r) => {
      const period = r.periodEnd ?? r.periodStart;
      if (!period) return null;
      const amountCents = r.amountDueCents ?? r.closingBalanceCents ?? 0;
      return {
        institution: r.institution,
        accountType: r.accountType,
        month: period.slice(0, 7),
        amountCents,
        currency: r.currency,
      };
    })
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .sort((a, b) => a.institution.localeCompare(b.institution) || a.month.localeCompare(b.month));

  return { bills };
}

export function createBillsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const result = await computeBills(db);
    return c.json(billsResponse.parse(result));
  });

  return app;
}

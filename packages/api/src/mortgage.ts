// Canadian mortgage calculator (Track 2). Stateless calculation
// (POST /mortgage/calculate), a 'use my mortgage' prefill that reads the live
// mortgage account's latest statement figures at runtime (GET /mortgage/prefill),
// and saved-scenario CRUD so scenarios can be compared side by side. All the
// maths lives in the pure, unit-tested mortgage-math module.
import { desc, eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { computeMortgage, type MortgageInput } from "./mortgage-math.js";
import {
  mortgageInput,
  mortgagePrefillResponse,
  mortgageResult,
  saveScenarioRequest,
  scenariosResponse,
} from "./mortgage-schemas.js";

function accountLabel(row: {
  institution: string;
  product: string | null;
  type: string;
  accountLast4: string | null;
  displayName: string | null;
}): string {
  if (row.displayName) return row.displayName;
  const product = row.product ?? row.type;
  const base = `${row.institution} ${product}`;
  return row.accountLast4 ? `${base} ····${row.accountLast4}` : base;
}

export function createMortgageRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  // Stateless: run the calculator and return the baseline, the with-prepayments
  // run, the side-by-side comparison and any privilege-limit warnings.
  app.post("/calculate", zValidator("json", mortgageInput), (c) => {
    const body = c.req.valid("json");
    const result = computeMortgage(body as MortgageInput);
    return c.json(mortgageResult.parse(result));
  });

  // 'Use my mortgage': the latest mortgage statement's figures, read live. Never
  // persisted into committed files; the web only shows them at runtime.
  app.get("/prefill", async (c) => {
    const [account] = await db
      .select({
        id: schema.accounts.id,
        product: schema.accounts.product,
        type: schema.accounts.type,
        accountLast4: schema.accounts.accountLast4,
        displayName: schema.accounts.displayName,
        institution: schema.institutions.name,
      })
      .from(schema.accounts)
      .innerJoin(schema.institutions, eq(schema.accounts.institutionId, schema.institutions.id))
      .where(eq(schema.accounts.type, "mortgage"))
      .limit(1);

    if (!account) {
      return c.json(
        mortgagePrefillResponse.parse({
          available: false,
          accountId: null,
          accountLabel: null,
          remainingBalanceCents: null,
          annualRatePercent: null,
          paymentAmountCents: null,
          statementDate: null,
        }),
      );
    }

    const [stmt] = await db
      .select({
        remainingBalanceCents: schema.statements.remainingBalanceCents,
        closingBalanceCents: schema.statements.closingBalanceCents,
        interestRate: schema.statements.interestRate,
        paymentAmountCents: schema.statements.paymentAmountCents,
        periodEnd: schema.statements.periodEnd,
        statementDate: schema.statements.statementDate,
      })
      .from(schema.statements)
      .where(eq(schema.statements.accountId, account.id))
      .orderBy(desc(schema.statements.periodEnd), desc(schema.statements.id))
      .limit(1);

    const remaining = stmt?.remainingBalanceCents ?? stmt?.closingBalanceCents ?? null;
    const rate = stmt?.interestRate != null ? Number(stmt.interestRate) : null;

    return c.json(
      mortgagePrefillResponse.parse({
        available: remaining !== null,
        accountId: account.id,
        accountLabel: accountLabel(account),
        // Mortgage balances are liabilities; report the magnitude.
        remainingBalanceCents: remaining === null ? null : Math.abs(remaining),
        annualRatePercent: rate,
        paymentAmountCents:
          stmt?.paymentAmountCents != null ? Math.abs(stmt.paymentAmountCents) : null,
        statementDate: stmt?.statementDate ?? stmt?.periodEnd ?? null,
      }),
    );
  });

  // --- Saved scenarios ----------------------------------------------------
  app.get("/scenarios", async (c) => {
    const rows = await db
      .select()
      .from(schema.mortgageScenarios)
      .orderBy(desc(schema.mortgageScenarios.updatedAt));
    return c.json(
      scenariosResponse.parse({
        scenarios: rows.map((r) => ({
          id: r.id,
          name: r.name,
          input: r.input,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        })),
      }),
    );
  });

  app.post("/scenarios", zValidator("json", saveScenarioRequest), async (c) => {
    const body = c.req.valid("json");
    const [row] = await db
      .insert(schema.mortgageScenarios)
      .values({ name: body.name, input: body.input })
      .returning();
    return c.json(
      {
        id: row!.id,
        name: row!.name,
        input: row!.input,
        createdAt: row!.createdAt.toISOString(),
        updatedAt: row!.updatedAt.toISOString(),
      },
      201,
    );
  });

  app.delete("/scenarios/:id", async (c) => {
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
    const [row] = await db
      .delete(schema.mortgageScenarios)
      .where(eq(schema.mortgageScenarios.id, id))
      .returning({ id: schema.mortgageScenarios.id });
    if (!row) return c.json({ error: "not found" }, 404);
    return c.json({ ok: true });
  });

  return app;
}

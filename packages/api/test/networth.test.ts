import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { resolveRate } from "../src/networth.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("net worth fx conversion", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [rbc] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });

    const [cad] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: rbc!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    const [usd] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: rbc!.id, type: "chequing", owner: "person_a", currency: "USD" })
      .returning({ id: schema.accounts.id });
    const [card] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: rbc!.id, type: "credit_card", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });

    const [doc] = await ctx.db
      .insert(schema.documents)
      .values({ fileHash: "h1", originalPath: "x", originalName: "x" })
      .returning({ id: schema.documents.id });

    await ctx.db.insert(schema.statements).values([
      {
        accountId: cad!.id,
        documentId: doc!.id,
        periodEnd: "2026-03-31",
        closingBalanceCents: 100000, // CAD $1000
      },
      {
        accountId: usd!.id,
        documentId: doc!.id,
        periodEnd: "2026-03-31",
        closingBalanceCents: 50000, // USD $500 -> CAD $700 at 1.4
      },
      {
        accountId: card!.id,
        documentId: doc!.id,
        periodEnd: "2026-03-31",
        closingBalanceCents: -20000, // CAD $200 owed, stored NEGATIVE by the worker
      },
    ]);

    await ctx.db
      .insert(schema.fxRates)
      .values({ currency: "USD", asOf: "2026-01-01", rateToCad: "1.40000000" });
  });

  it("resolveRate picks the nearest rate with as_of <= date and CAD is 1", () => {
    const rates = [
      { currency: "USD", asOf: "2026-01-01", rateToCad: 1.4 },
      { currency: "USD", asOf: "2026-06-01", rateToCad: 1.3 },
    ];
    expect(resolveRate(rates, "CAD", "2026-03-31")).toBe(1);
    expect(resolveRate(rates, "USD", "2026-03-31")).toBe(1.4);
    expect(resolveRate(rates, "USD", "2026-07-01")).toBe(1.3);
    expect(resolveRate(rates, "USD", "2025-01-01")).toBe(1.4); // falls back to earliest
  });

  it("converts and sums with liabilities negative", async () => {
    const res = await ctx.app.request("/networth", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.assetsCadCents).toBe(170000); // 100000 CAD + 70000 CAD-from-USD
    expect(body.liabilitiesCadCents).toBe(20000);
    expect(body.totalCadCents).toBe(150000);
    const usdLine = body.accounts.find((a: { currency: string }) => a.currency === "USD");
    expect(usdLine.cadCents).toBe(70000);
    expect(usdLine.rateToCad).toBe(1.4);
  });

  it("returns a month-by-month history", async () => {
    const res = await ctx.app.request("/networth/history", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.points).toEqual([{ month: "2026-03", totalCadCents: 150000 }]);
  });
});

// Account aliases: suggestions for a reissued card, aggregation of member
// accounts into one series, alias fields on /accounts and /transactions, and
// preservation across a re-import (duplicate transaction insert).
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("account aliases", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountA: number;
  let accountB: number;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });

    // Two credit cards, same institution/type/owner/product = a reissued card.
    const mkAccount = async (last4: string) => {
      const [row] = await ctx.db
        .insert(schema.accounts)
        .values({
          institutionId: inst!.id,
          type: "credit_card",
          owner: "person_a",
          product: "Visa",
          currency: "CAD",
          accountLast4: last4,
        })
        .returning({ id: schema.accounts.id });
      return row!.id;
    };
    accountA = await mkAccount("1111");
    accountB = await mkAccount("2222");

    const [doc] = await ctx.db
      .insert(schema.documents)
      .values({ fileHash: "h1", originalPath: "x", originalName: "x" })
      .returning({ id: schema.documents.id });

    // Non-overlapping statement periods: A Jan–Mar, B Apr–Jun.
    await ctx.db.insert(schema.statements).values([
      { accountId: accountA, documentId: doc!.id, periodEnd: "2026-03-31", closingBalanceCents: -5000 },
      { accountId: accountB, documentId: doc!.id, periodEnd: "2026-06-30", closingBalanceCents: -8000 },
    ]);

    await ctx.db.insert(schema.transactions).values([
      { accountId: accountA, postedDate: "2026-02-10", description: "SHOP A", descriptionNorm: "shop a", amountCents: 3000, direction: "debit", currency: "CAD", dedupeKey: "a1" },
      { accountId: accountB, postedDate: "2026-05-10", description: "SHOP B", descriptionNorm: "shop b", amountCents: 4000, direction: "debit", currency: "CAD", dedupeKey: "b1" },
    ]);
  });

  it("suggests grouping the reissued card (non-overlapping periods)", async () => {
    const res = await ctx.app.request("/aliases/suggestions", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { suggestions: { accountIds: number[] }[] };
    const match = body.suggestions.find(
      (s) => s.accountIds.includes(accountA) && s.accountIds.includes(accountB),
    );
    expect(match).toBeTruthy();
  });

  it("creates an alias, assigns both accounts, and aggregates one series", async () => {
    const created = await ctx.app.request("/aliases", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "My RBC Visa", owner: "person_a", type: "credit_card" }),
    });
    expect(created.status).toBe(201);
    const alias = (await created.json()) as { id: number };

    for (const id of [accountA, accountB]) {
      const r = await ctx.app.request(`/accounts/${id}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ aliasId: alias.id }),
      });
      expect(r.status).toBe(200);
    }

    const res = await ctx.app.request("/accounts/series", { headers: { cookie } });
    const body = (await res.json()) as {
      accounts: {
        aliasName: string | null;
        accountIds: number[];
        months: { month: string; spendingCents: number }[];
      }[];
    };
    // Both member accounts collapse into a single series.
    expect(body.accounts.length).toBe(1);
    const series = body.accounts[0]!;
    expect(series.aliasName).toBe("My RBC Visa");
    expect(series.accountIds.sort()).toEqual([accountA, accountB].sort());
    const spend = series.months.reduce((s, m) => s + m.spendingCents, 0);
    expect(spend).toBe(7000); // 3000 (A) + 4000 (B)
    expect(series.months.some((m) => m.month === "2026-02")).toBe(true);
    expect(series.months.some((m) => m.month === "2026-05")).toBe(true);
  });

  it("exposes the alias on /accounts and /transactions and filters by it", async () => {
    const accts = (await (await ctx.app.request("/accounts", { headers: { cookie } })).json()) as {
      accounts: { id: number; aliasName: string | null }[];
    };
    expect(accts.accounts.every((a) => a.aliasName === "My RBC Visa")).toBe(true);

    const txns = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { aliasName: string | null; accountLabel: string }[] };
    expect(txns.items.every((t) => t.aliasName === "My RBC Visa")).toBe(true);
    expect(txns.items.every((t) => t.accountLabel === "My RBC Visa")).toBe(true);

    const [{ aliasId }] = await ctx.db
      .select({ aliasId: schema.accounts.aliasId })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, accountA));
    const filtered = (await (
      await ctx.app.request(`/transactions?aliasId=${aliasId}`, { headers: { cookie } })
    ).json()) as { total: number };
    expect(filtered.total).toBe(2); // both member accounts' transactions
  });

  it("preserves the alias across a re-import (duplicate insert)", async () => {
    const before = await ctx.db
      .select({ aliasId: schema.accounts.aliasId })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, accountA));
    // Re-import re-inserts the same transactions; the dedupe key no-ops them.
    await ctx.db
      .insert(schema.transactions)
      .values({ accountId: accountA, postedDate: "2026-02-10", description: "SHOP A", descriptionNorm: "shop a", amountCents: 3000, direction: "debit", currency: "CAD", dedupeKey: "a1" })
      .onConflictDoNothing({ target: schema.transactions.dedupeKey });
    const after = await ctx.db
      .select({ aliasId: schema.accounts.aliasId })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, accountA));
    expect(after[0]!.aliasId).toBe(before[0]!.aliasId);
    expect(after[0]!.aliasId).not.toBeNull();
  });
});

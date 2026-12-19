// One-to-one account naming: PATCH /accounts/:id {name} sets the account's own
// display name, name resolution (alias > own name > masked default) on
// /accounts, /accounts/series and /transactions, clearing a name, and
// preservation of the name across a re-import (duplicate transaction insert).
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("account one-to-one naming", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });

    const [acct] = await ctx.db
      .insert(schema.accounts)
      .values({
        institutionId: inst!.id,
        type: "credit_card",
        owner: "person_a",
        product: "Mastercard",
        currency: "CAD",
        accountLast4: "1108",
      })
      .returning({ id: schema.accounts.id });
    accountId = acct!.id;

    const [doc] = await ctx.db
      .insert(schema.documents)
      .values({ fileHash: "h1", originalPath: "x", originalName: "x" })
      .returning({ id: schema.documents.id });
    await ctx.db.insert(schema.statements).values({
      accountId,
      documentId: doc!.id,
      periodEnd: "2026-03-31",
      closingBalanceCents: -5000,
    });
    await ctx.db.insert(schema.transactions).values({
      accountId,
      postedDate: "2026-02-10",
      description: "SHOP A",
      descriptionNorm: "shop a",
      amountCents: 3000,
      direction: "debit",
      currency: "CAD",
      dedupeKey: "a1",
    });
  });

  it("defaults to the masked label before any name is set", async () => {
    const accts = (await (await ctx.app.request("/accounts", { headers: { cookie } })).json()) as {
      accounts: { displayName: string | null; aliasName: string | null }[];
    };
    expect(accts.accounts[0]!.displayName).toBeNull();

    const txns = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { accountLabel: string; accountDisplayName: string | null }[] };
    expect(txns.items[0]!.accountDisplayName).toBeNull();
    expect(txns.items[0]!.accountLabel).toBe("RBC Mastercard ····1108 · person_a");
  });

  it("PATCH {name} sets the account's own name and it wins over the default", async () => {
    const r = await ctx.app.request(`/accounts/${accountId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "My RBC Mastercard ····1108" }),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { displayName: string | null };
    expect(body.displayName).toBe("My RBC Mastercard ····1108");

    const accts = (await (await ctx.app.request("/accounts", { headers: { cookie } })).json()) as {
      accounts: { displayName: string | null }[];
    };
    expect(accts.accounts[0]!.displayName).toBe("My RBC Mastercard ····1108");

    const series = (await (
      await ctx.app.request("/accounts/series", { headers: { cookie } })
    ).json()) as { accounts: { displayName: string | null }[] };
    expect(series.accounts[0]!.displayName).toBe("My RBC Mastercard ····1108");

    const txns = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { accountLabel: string }[] };
    expect(txns.items[0]!.accountLabel).toBe("My RBC Mastercard ····1108");
  });

  it("an alias name wins over the account's own name", async () => {
    const created = await ctx.app.request("/aliases", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Shared Mastercard" }),
    });
    const alias = (await created.json()) as { id: number };
    await ctx.app.request(`/accounts/${accountId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ aliasId: alias.id }),
    });

    const txns = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { accountLabel: string }[] };
    expect(txns.items[0]!.accountLabel).toBe("Shared Mastercard");

    // Detaching falls back to the account's own name again.
    await ctx.app.request(`/accounts/${accountId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ aliasId: null }),
    });
    const after = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { accountLabel: string }[] };
    expect(after.items[0]!.accountLabel).toBe("My RBC Mastercard ····1108");
  });

  it("clearing the name ({name: ''}) falls back to the masked default", async () => {
    const r = await ctx.app.request(`/accounts/${accountId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "   " }),
    });
    expect(r.status).toBe(200);
    const body = (await r.json()) as { displayName: string | null };
    expect(body.displayName).toBeNull();

    const txns = (await (
      await ctx.app.request("/transactions", { headers: { cookie } })
    ).json()) as { items: { accountLabel: string }[] };
    expect(txns.items[0]!.accountLabel).toBe("RBC Mastercard ····1108 · person_a");
  });

  it("preserves the name across a re-import (duplicate insert)", async () => {
    await ctx.app.request(`/accounts/${accountId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Kept Name" }),
    });
    // Re-import re-inserts the same transactions; the dedupe key no-ops them and
    // the worker never touches accounts.display_name.
    await ctx.db
      .insert(schema.transactions)
      .values({
        accountId,
        postedDate: "2026-02-10",
        description: "SHOP A",
        descriptionNorm: "shop a",
        amountCents: 3000,
        direction: "debit",
        currency: "CAD",
        dedupeKey: "a1",
      })
      .onConflictDoNothing({ target: schema.transactions.dedupeKey });

    const [row] = await ctx.db
      .select({ displayName: schema.accounts.displayName })
      .from(schema.accounts)
      .where(eq(schema.accounts.id, accountId));
    expect(row!.displayName).toBe("Kept Name");
  });
});

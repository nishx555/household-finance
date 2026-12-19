import { eq } from "drizzle-orm";
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("category rules (manual wins)", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;
  let groceriesId: number;
  let diningId: number;
  let transferCatId: number;
  let loblawsTxnId: number;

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
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    accountId = acct!.id;

    const cats = await ctx.db
      .insert(schema.categories)
      .values([
        { name: "Groceries", kind: "spending" },
        { name: "Dining", kind: "spending" },
        { name: "Transfer", kind: "transfer" },
      ])
      .returning({ id: schema.categories.id, name: schema.categories.name });
    groceriesId = cats.find((c) => c.name === "Groceries")!.id;
    diningId = cats.find((c) => c.name === "Dining")!.id;
    transferCatId = cats.find((c) => c.name === "Transfer")!.id;

    const txns = await ctx.db
      .insert(schema.transactions)
      .values([
        {
          accountId,
          postedDate: "2026-02-01",
          description: "LOBLAWS #123 TORONTO",
          descriptionNorm: "loblaws",
          amountCents: 5234,
          direction: "debit",
          dedupeKey: "k-loblaws",
        },
        {
          accountId,
          postedDate: "2026-02-02",
          description: "INTERNET TRANSFER 000111",
          descriptionNorm: "internet transfer",
          amountCents: 20000,
          direction: "debit",
          dedupeKey: "k-transfer",
        },
      ])
      .returning({ id: schema.transactions.id, dedupeKey: schema.transactions.dedupeKey });
    loblawsTxnId = txns.find((t) => t.dedupeKey === "k-loblaws")!.id;
  });

  it("creates rules and applies them", async () => {
    for (const rule of [
      { matchType: "contains", field: "description", pattern: "LOBLAWS", categoryId: groceriesId },
      {
        matchType: "contains",
        field: "description",
        pattern: "INTERNET TRANSFER",
        categoryId: transferCatId,
        setsTransfer: true,
        priority: 10,
      },
    ]) {
      const res = await ctx.app.request("/rules", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(rule),
      });
      expect(res.status).toBe(201);
    }

    const apply = await ctx.app.request("/rules/apply", { method: "POST", headers: { cookie } });
    const body = await apply.json();
    expect(body.categorized).toBe(2);
    expect(body.markedTransfer).toBe(1);

    const rows = await ctx.db.select().from(schema.transactions);
    const loblaws = rows.find((r) => r.dedupeKey === "k-loblaws")!;
    const transfer = rows.find((r) => r.dedupeKey === "k-transfer")!;
    expect(loblaws.categoryId).toBe(groceriesId);
    expect(loblaws.categorySource).toBe("rule");
    expect(transfer.isTransfer).toBe(true);
    expect(transfer.categoryId).toBe(transferCatId);
  });

  it("never overwrites a manual recategorization on re-apply", async () => {
    const patch = await ctx.app.request(`/transactions/${loblawsTxnId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ categoryId: diningId }),
    });
    expect(patch.status).toBe(200);
    expect((await patch.json()).categorySource).toBe("manual");

    const apply = await ctx.app.request("/rules/apply", { method: "POST", headers: { cookie } });
    expect(apply.status).toBe(200);

    const [loblaws] = await ctx.db
      .select()
      .from(schema.transactions)
      .where(eq(schema.transactions.id, loblawsTxnId));
    expect(loblaws!.categoryId).toBe(diningId); // manual choice preserved
    expect(loblaws!.categorySource).toBe("manual");
  });
});

describe("matcher-owned transfers keep their provenance", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;
  let transferCatId: number;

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
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    accountId = acct!.id;

    const [cat] = await ctx.db
      .insert(schema.categories)
      .values({ name: "Transfer", kind: "transfer" })
      .returning({ id: schema.categories.id });
    transferCatId = cat!.id;

    // A row the transfer matcher already paired ('match') whose description also
    // matches a setsTransfer rule. applyRules must not downgrade it to 'rule',
    // otherwise a later match-transfers run (which resets only 'match' rows)
    // cannot un-pair it and the leg leaks back into spending.
    await ctx.db.insert(schema.transactions).values({
      accountId,
      postedDate: "2026-04-01",
      description: "INTERNET TRANSFER 999",
      descriptionNorm: "internet transfer",
      amountCents: 40000,
      direction: "debit",
      isTransfer: true,
      transferSource: "match",
      transferGroupId: "tg_test0001",
      dedupeKey: "m-matched",
    });

    const res = await ctx.app.request("/rules", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        matchType: "contains",
        field: "description",
        pattern: "INTERNET TRANSFER",
        categoryId: transferCatId,
        setsTransfer: true,
        priority: 10,
      }),
    });
    expect(res.status).toBe(201);
  });

  it("does not overwrite transfer_source='match' on apply", async () => {
    const apply = await ctx.app.request("/rules/apply", { method: "POST", headers: { cookie } });
    expect(apply.status).toBe(200);
    const [row] = await ctx.db.select().from(schema.transactions);
    expect(row!.isTransfer).toBe(true);
    expect(row!.transferSource).toBe("match"); // provenance preserved, not downgraded
    expect(row!.transferGroupId).toBe("tg_test0001");
  });
});

describe("household-name transfer tagging", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;
  let transferCatId: number;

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
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    accountId = acct!.id;

    const [cat] = await ctx.db
      .insert(schema.categories)
      .values({ name: "Transfer", kind: "transfer" })
      .returning({ id: schema.categories.id });
    transferCatId = cat!.id;

    // Synthetic own-name substring; no real names.
    const put = await ctx.app.request("/settings/household", {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ patterns: ["ownname"] }),
    });
    expect(put.status).toBe(200);

    await ctx.db.insert(schema.transactions).values([
      // e-transfer to own name -> should be tagged transfer by the household pass
      {
        accountId,
        postedDate: "2026-03-01",
        description: "INTERAC E-TRANSFER OWNNAME",
        descriptionNorm: "interac e-transfer ownname",
        amountCents: 30000,
        direction: "credit",
        txnType: "e_transfer",
        isTransfer: false,
        dedupeKey: "h-etransfer",
      },
      // contains the name but is not transfer-like -> left alone
      {
        accountId,
        postedDate: "2026-03-02",
        description: "COFFEE OWNNAME CAFE",
        descriptionNorm: "coffee ownname cafe",
        amountCents: 800,
        direction: "debit",
        txnType: "purchase",
        isTransfer: false,
        dedupeKey: "h-purchase",
      },
      // own-name e-transfer the user already decided is NOT a transfer -> untouched
      {
        accountId,
        postedDate: "2026-03-03",
        description: "E-TRANSFER OWNNAME",
        descriptionNorm: "e-transfer ownname",
        amountCents: 15000,
        direction: "credit",
        txnType: "e_transfer",
        isTransfer: false,
        transferSource: "manual",
        dedupeKey: "h-manual",
      },
    ]);
  });

  it("tags own-name e-transfers as transfers, respecting manual and non-transfer rows", async () => {
    const apply = await ctx.app.request("/rules/apply", { method: "POST", headers: { cookie } });
    expect(apply.status).toBe(200);
    const body = await apply.json();
    expect(body.markedTransfer).toBe(1);

    const rows = await ctx.db.select().from(schema.transactions);
    const etransfer = rows.find((r) => r.dedupeKey === "h-etransfer")!;
    const purchase = rows.find((r) => r.dedupeKey === "h-purchase")!;
    const manual = rows.find((r) => r.dedupeKey === "h-manual")!;

    expect(etransfer.isTransfer).toBe(true);
    expect(etransfer.categoryId).toBe(transferCatId);
    expect(etransfer.transferSource).toBe("rule");

    expect(purchase.isTransfer).toBe(false);

    expect(manual.isTransfer).toBe(false); // manual decision wins
    expect(manual.transferSource).toBe("manual");
  });

  it("is idempotent on re-apply", async () => {
    const apply = await ctx.app.request("/rules/apply", { method: "POST", headers: { cookie } });
    expect(apply.status).toBe(200);
    const rows = await ctx.db.select().from(schema.transactions);
    const etransfer = rows.find((r) => r.dedupeKey === "h-etransfer")!;
    expect(etransfer.isTransfer).toBe(true);
    expect(etransfer.transferSource).toBe("rule");
    const manual = rows.find((r) => r.dedupeKey === "h-manual")!;
    expect(manual.isTransfer).toBe(false);
  });
});

import { eq } from "drizzle-orm";
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

// "Needs review" queue + "Learn from me" (apply to all similar / create rule).
describe("review groups and apply-to-similar", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;
  let groceriesId: number;
  let diningId: number;
  let manualTxnId: number;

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
      ])
      .returning({ id: schema.categories.id, name: schema.categories.name });
    groceriesId = cats.find((c) => c.name === "Groceries")!.id;
    diningId = cats.find((c) => c.name === "Dining")!.id;

    const txns = await ctx.db
      .insert(schema.transactions)
      .values([
        // Three Whole Foods debits in two cities -> one normalised group.
        // Three Whole Foods debits in two cities. The worker parses the same
        // merchant for all three, so they fall in one normalised group.
        {
          accountId,
          postedDate: "2026-02-01",
          description: "WHOLE FOODS MARKET CAN MISSISSAUGA ON",
          descriptionNorm: "WHOLE FOODS MARKET CAN MISSISSAUGA ON",
          merchant: "WHOLE FOODS MARKET CAN",
          amountCents: 5000,
          direction: "debit",
          dedupeKey: "wf-1",
        },
        {
          accountId,
          postedDate: "2026-02-02",
          description: "WHOLE FOODS MARKET CAN TORONTO ON",
          descriptionNorm: "WHOLE FOODS MARKET CAN TORONTO ON",
          merchant: "WHOLE FOODS MARKET CAN",
          amountCents: 3000,
          direction: "debit",
          dedupeKey: "wf-2",
        },
        {
          accountId,
          postedDate: "2026-02-03",
          description: "WHOLE FOODS MARKET CAN MISSISSAUGA ON",
          descriptionNorm: "WHOLE FOODS MARKET CAN MISSISSAUGA ON",
          merchant: "WHOLE FOODS MARKET CAN",
          amountCents: 2000,
          direction: "debit",
          dedupeKey: "wf-3",
        },
        // A Whole Foods row the user already categorised manually as Dining:
        // apply-to-similar must never overwrite it.
        {
          accountId,
          postedDate: "2026-02-04",
          description: "WHOLE FOODS MARKET CAN OTTAWA ON",
          descriptionNorm: "WHOLE FOODS MARKET CAN OTTAWA ON",
          merchant: "WHOLE FOODS MARKET CAN",
          amountCents: 1000,
          direction: "debit",
          categoryId: diningId,
          categorySource: "manual",
          dedupeKey: "wf-manual",
        },
        // An unrelated debit so groups and counts stay honest.
        {
          accountId,
          postedDate: "2026-02-05",
          description: "TIM HORTONS #42 TORONTO ON",
          descriptionNorm: "TIM HORTONS #42 TORONTO ON",
          merchant: "TIM HORTONS",
          amountCents: 800,
          direction: "debit",
          dedupeKey: "tim-1",
        },
      ])
      .returning({ id: schema.transactions.id, dedupeKey: schema.transactions.dedupeKey });
    manualTxnId = txns.find((t) => t.dedupeKey === "wf-manual")!.id;
  });

  it("groups uncategorised spending by normalised merchant, largest first", async () => {
    const res = await ctx.app.request("/review/groups", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    // 4 uncategorised spending rows (manual Dining row excluded as it has a category).
    expect(body.totalUncategorizedCount).toBe(4);
    expect(body.totalUncategorizedCents).toBe(10800);
    // Largest group first: three Whole Foods rows net to 10000 across two cities.
    expect(body.groups[0].count).toBe(3);
    expect(body.groups[0].totalCents).toBe(10000);
    expect(body.groups[0].key).toBe("WHOLE FOODS MARKET CAN");
  });

  it("previews how many similar rows would be categorised and what is skipped", async () => {
    const res = await ctx.app.request("/review/preview", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ pattern: "WHOLE FOODS" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.matched).toBe(4); // includes the manual Dining row
    expect(body.applicable).toBe(3);
    expect(body.skippedManual).toBe(1);
  });

  it("applies to all similar, skips manual rows, and can create a rule", async () => {
    const res = await ctx.app.request("/review/apply", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ pattern: "WHOLE FOODS", categoryId: groceriesId, createRule: true }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updated).toBe(3);
    expect(body.skippedManual).toBe(1);
    expect(body.ruleId).toBeTypeOf("number");

    const rows = await ctx.db.select().from(schema.transactions);
    for (const r of rows.filter(
      (x) => x.dedupeKey.startsWith("wf-") && x.dedupeKey !== "wf-manual",
    )) {
      expect(r.categoryId).toBe(groceriesId);
      expect(r.categorySource).toBe("manual");
    }
    const manual = rows.find((r) => r.id === manualTxnId)!;
    expect(manual.categoryId).toBe(diningId); // manual choice preserved
    expect(manual.categorySource).toBe("manual");

    // The created rule matches the pattern and category.
    const [rule] = await ctx.db
      .select()
      .from(schema.categoryRules)
      .where(eq(schema.categoryRules.id, body.ruleId));
    expect(rule!.pattern).toBe("WHOLE FOODS");
    expect(rule!.categoryId).toBe(groceriesId);
  });

  it("rejects an unknown category", async () => {
    const res = await ctx.app.request("/review/apply", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ pattern: "TIM HORTONS", categoryId: 99999, createRule: false }),
    });
    expect(res.status).toBe(400);
  });
});

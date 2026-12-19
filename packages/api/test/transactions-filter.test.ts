// The transaction filters the Overview drilldown relies on: date range
// (from/to, i.e. month/year), account, personal vs business (isBusiness) and
// currency. Synthetic data on an in-process Postgres (pglite).
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("transaction drilldown filters", () => {
  let ctx: TestContext;
  let cookie: string;
  let personalId: number;
  let businessId: number;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "RBC" })
      .returning({ id: schema.institutions.id });
    const [personal] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    const [business] = await ctx.db
      .insert(schema.accounts)
      .values({
        institutionId: inst!.id,
        type: "chequing",
        owner: "corp",
        currency: "USD",
        isBusiness: true,
      })
      .returning({ id: schema.accounts.id });
    personalId = personal!.id;
    businessId = business!.id;

    let seq = 0;
    const tx = (accountId: number, postedDate: string, currency: string) => ({
      accountId,
      postedDate,
      description: "COFFEE SHOP",
      descriptionNorm: "coffee shop",
      merchant: "Coffee Shop",
      txnType: "purchase" as const,
      amountCents: 1000,
      direction: "debit" as const,
      currency,
      dedupeKey: `t${seq++}`,
    });
    await ctx.db
      .insert(schema.transactions)
      .values([
        tx(personalId, "2026-05-10", "CAD"),
        tx(personalId, "2026-06-10", "CAD"),
        tx(businessId, "2026-05-15", "USD"),
        tx(businessId, "2026-07-15", "USD"),
      ]);
  });

  const query = async (qs: string) => {
    const res = await ctx.app.request(`/transactions?${qs}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      total: number;
      items: {
        merchant: string | null;
        txnType: string | null;
        institution: string;
        accountLabel: string;
        owner: string;
      }[];
    };
  };

  it("returns the joined account / merchant / type columns", async () => {
    const res = await query(`accountId=${personalId}`);
    const row = res.items[0]!;
    expect(row.merchant).toBe("Coffee Shop");
    expect(row.txnType).toBe("purchase");
    expect(row.institution).toBe("RBC");
    expect(row.owner).toBe("person_a");
    expect(row.accountLabel).toContain("RBC");
    expect(row.accountLabel).toContain("person_a");
  });

  it("filters by transaction type", async () => {
    expect((await query("txnType=purchase")).total).toBe(4);
    expect((await query("txnType=payroll")).total).toBe(0);
  });

  it("filters by month via from/to", async () => {
    expect((await query("from=2026-05-01&to=2026-05-31")).total).toBe(2);
  });

  it("filters by year via from/to", async () => {
    expect((await query("from=2026-01-01&to=2026-12-31")).total).toBe(4);
  });

  it("filters by account", async () => {
    expect((await query(`accountId=${personalId}`)).total).toBe(2);
  });

  it("filters by personal vs business", async () => {
    expect((await query("isBusiness=true")).total).toBe(2);
    expect((await query("isBusiness=false")).total).toBe(2);
  });

  it("filters by currency", async () => {
    expect((await query("currency=USD")).total).toBe(2);
    expect((await query("currency=CAD")).total).toBe(2);
  });

  it("combines month and segment", async () => {
    expect((await query("from=2026-05-01&to=2026-05-31&isBusiness=true")).total).toBe(1);
  });
});

describe("transactions transfer visibility toggle", () => {
  let ctx: TestContext;
  let cookie: string;
  let accountId: number;
  let transferTxnId: number;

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

    const rows = await ctx.db
      .insert(schema.transactions)
      .values([
        {
          accountId,
          postedDate: "2026-05-01",
          description: "PURCHASE",
          descriptionNorm: "purchase",
          amountCents: 1000,
          direction: "debit",
          isTransfer: false,
          dedupeKey: "v-purchase",
        },
        {
          accountId,
          postedDate: "2026-05-02",
          description: "TRANSFER LEG",
          descriptionNorm: "transfer leg",
          amountCents: 5000,
          direction: "debit",
          isTransfer: true,
          transferSource: "match",
          dedupeKey: "v-transfer",
        },
      ])
      .returning({ id: schema.transactions.id, dedupeKey: schema.transactions.dedupeKey });
    transferTxnId = rows.find((r) => r.dedupeKey === "v-transfer")!.id;
  });

  const list = async (qs: string) => {
    const res = await ctx.app.request(`/transactions${qs ? `?${qs}` : ""}`, {
      headers: { cookie },
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      total: number;
      items: { id: number; isTransfer: boolean; transferSource: string | null }[];
    };
  };

  it("hides own-account transfers by default", async () => {
    const res = await list("");
    expect(res.total).toBe(1);
    expect(res.items.every((i) => i.isTransfer === false)).toBe(true);
  });

  it("shows transfers with includeTransfers=true", async () => {
    const res = await list("includeTransfers=true");
    expect(res.total).toBe(2);
    const transfer = res.items.find((i) => i.id === transferTxnId)!;
    expect(transfer.isTransfer).toBe(true);
    expect(transfer.transferSource).toBe("match");
  });

  it("lets an explicit isTransfer filter override the default", async () => {
    expect((await list("isTransfer=true")).total).toBe(1);
    expect((await list("isTransfer=false")).total).toBe(1);
  });

  it("PATCH isTransfer marks transfer_source manual", async () => {
    const res = await ctx.app.request(`/transactions/${transferTxnId}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ isTransfer: false }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { isTransfer: boolean; transferSource: string | null };
    expect(body.isTransfer).toBe(false);
    expect(body.transferSource).toBe("manual");
  });
});

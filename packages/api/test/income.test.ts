// Income breakdown route + payer normalisation/interpretation, on pglite with
// the committed migrations. All fixtures are synthetic: no real payer names or
// company numbers appear (the real ones live only in the user's private DB).
import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import { interpretPayer, normalizePayer } from "../src/income.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

describe("normalizePayer", () => {
  it("strips deposit labels and a trailing reference", () => {
    expect(normalizePayer("PAYROLL DEPOSIT ACME PAYROLL REF 00482")).toBe("ACME PAYROLL");
    expect(normalizePayer("E-TRANSFER - AUTODEPOSIT ACME CLINIC INC")).toBe("ACME CLINIC INC");
  });

  it("keeps a leading company number so numbered companies stay distinct", () => {
    expect(normalizePayer("MISC PAYMENT 1111111 CANADA INC")).toBe("1111111 CANADA INC");
    expect(normalizePayer("MISC PAYMENT 2222222 CANADA INC")).toBe("2222222 CANADA INC");
  });

  it("drops a trailing account/transaction id", () => {
    expect(normalizePayer("CANADA INC 99887766")).toBe("CANADA INC");
    expect(normalizePayer("DEPOSIT 889201")).toBe("DEPOSIT");
  });

  it("drops a trailing Interac reference code but keeps real words", () => {
    expect(normalizePayer("DEMO PHYSIO INC. CAJUB9AW")).toBe("DEMO PHYSIO INC.");
    expect(normalizePayer("12345678 CANADA INC. CADAXAXQ")).toBe("12345678 CANADA INC.");
    expect(normalizePayer("DEMO COUNTYCOURT C1AW65UWHGYG")).toBe("DEMO COUNTYCOURT");
    // A plain name with no reference code is untouched.
    expect(normalizePayer("CANADA INC")).toBe("CANADA INC");
  });

  it("prefers the parsed merchant when present", () => {
    expect(normalizePayer("MESSY DESCRIPTION 99", "Acme Payroll")).toBe("ACME PAYROLL");
  });
});

describe("interpretPayer", () => {
  const base = {
    text: "",
    txnTypes: new Set<string>(),
    categoryNames: new Set<string>(),
    categoryKinds: new Set<string>(),
    anyTransfer: false,
    anyManualCategory: false,
    isBusinessAny: false,
    allBusiness: false,
  };

  it("marks already-flagged transfers as own-account transfers", () => {
    expect(interpretPayer({ ...base, anyTransfer: true }).class).toBe("own_transfer");
  });

  it("classifies payroll as salary", () => {
    expect(interpretPayer({ ...base, txnTypes: new Set(["payroll"]) }).class).toBe("salary");
    expect(interpretPayer({ ...base, text: "PAYROLL DEPOSIT ACME" }).class).toBe("salary");
  });

  it("classifies government, interest, insurance, refund and cash", () => {
    expect(interpretPayer({ ...base, text: "CANADA CARBON REBATE" }).class).toBe("government");
    expect(interpretPayer({ ...base, text: "ACCT INTEREST PAID" }).class).toBe(
      "interest_dividends",
    );
    expect(interpretPayer({ ...base, text: "INSURANCE CLAIM REIMBURSEMENT" }).class).toBe(
      "insurance_reimbursement",
    );
    expect(interpretPayer({ ...base, text: "REFUND REVERSAL" }).class).toBe("refund_reversal");
    expect(interpretPayer({ ...base, text: "ABM DEPOSIT" }).class).toBe("cash_deposit");
  });

  it("treats corporate credits as business revenue and personal e-transfers as misc", () => {
    expect(
      interpretPayer({
        ...base,
        text: "1111111 CANADA INC",
        isBusinessAny: true,
        allBusiness: true,
      }).class,
    ).toBe("business_revenue");
    expect(interpretPayer({ ...base, text: "INTERAC E-TRANSFER J DOE" }).class).toBe(
      "miscellaneous",
    );
  });

  it("falls back to needs_review", () => {
    expect(interpretPayer({ ...base, text: "DEPOSIT" }).class).toBe("needs_review");
  });
});

describe("GET /income + payer actions", () => {
  let ctx: TestContext;
  let cookie: string;
  let personalId: number;
  let corpId: number;
  let salaryCatId: number;
  let miscCatId: number;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "user@example.com", password: "correct-horse" });
    cookie = await login(ctx, "user@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Testbank" })
      .returning({ id: schema.institutions.id });
    const [personal] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });
    const [corp] = await ctx.db
      .insert(schema.accounts)
      .values({
        institutionId: inst!.id,
        type: "chequing",
        owner: "corp",
        currency: "CAD",
        isBusiness: true,
      })
      .returning({ id: schema.accounts.id });
    personalId = personal!.id;
    corpId = corp!.id;

    const mkCat = async (name: string, kind: (typeof schema.categoryKind.enumValues)[number]) => {
      const [row] = await ctx.db
        .insert(schema.categories)
        .values({ name, kind })
        .returning({ id: schema.categories.id });
      return row!.id;
    };
    salaryCatId = await mkCat("Salary/Payroll", "income");
    miscCatId = await mkCat("Miscellaneous", "income");
    await mkCat("Transfer", "transfer");

    let seq = 0;
    const tx = (v: {
      accountId: number;
      postedDate: string;
      description: string;
      amountCents: number;
      txnType?: string;
      categoryId?: number | null;
      categorySource?: "rule" | "manual";
      isTransfer?: boolean;
      transferSource?: "rule" | "match" | "manual";
    }) => ({
      accountId: v.accountId,
      postedDate: v.postedDate,
      description: v.description,
      descriptionNorm: v.description.toLowerCase(),
      amountCents: v.amountCents,
      direction: "credit" as const,
      currency: "CAD",
      txnType: (v.txnType ?? null) as never,
      categoryId: v.categoryId ?? null,
      categorySource: v.categorySource ?? null,
      isTransfer: v.isTransfer ?? false,
      transferSource: v.transferSource ?? null,
      dedupeKey: `inc${seq++}`,
    });

    await ctx.db.insert(schema.transactions).values([
      // Salary (two descriptions, same payer once normalised).
      tx({
        accountId: personalId,
        postedDate: "2026-06-25",
        description: "PAYROLL DEPOSIT ACME PAYROLL",
        amountCents: 384500,
        txnType: "payroll",
        categoryId: salaryCatId,
        categorySource: "rule",
      }),
      tx({
        accountId: personalId,
        postedDate: "2026-07-25",
        description: "PAYROLL DEPOSIT ACME PAYROLL REF 00482",
        amountCents: 384500,
        txnType: "payroll",
        categoryId: salaryCatId,
        categorySource: "rule",
      }),
      // Two numbered corporate payers (stay distinct until merged).
      tx({
        accountId: corpId,
        postedDate: "2026-06-10",
        description: "MISC PAYMENT 1111111 CANADA INC",
        amountCents: 120000,
      }),
      tx({
        accountId: corpId,
        postedDate: "2026-07-10",
        description: "MISC PAYMENT 2222222 CANADA INC",
        amountCents: 90000,
      }),
      tx({
        accountId: corpId,
        postedDate: "2026-08-10",
        description: "E-TRANSFER - AUTODEPOSIT ACME CLINIC INC",
        amountCents: 60000,
      }),
      // Government + cash + personal e-transfer.
      tx({
        accountId: personalId,
        postedDate: "2026-07-05",
        description: "CANADA CARBON REBATE",
        amountCents: 12000,
      }),
      tx({
        accountId: personalId,
        postedDate: "2026-09-19",
        description: "ABM DEPOSIT",
        amountCents: 20000,
      }),
      tx({
        accountId: personalId,
        postedDate: "2026-11-02",
        description: "INTERAC E-TRANSFER J DOE",
        amountCents: 6000,
        txnType: "e_transfer",
      }),
      // A payer with one manual + one rule row, to prove manual is preserved.
      tx({
        accountId: personalId,
        postedDate: "2026-05-01",
        description: "RENT TENANT SMITH",
        amountCents: 150000,
        categoryId: miscCatId,
        categorySource: "manual",
      }),
      tx({
        accountId: personalId,
        postedDate: "2026-06-01",
        description: "RENT TENANT SMITH",
        amountCents: 150000,
      }),
    ]);
  });

  type Payer = {
    payer: string;
    aliasId: number | null;
    txnCount: number;
    interpretation: { class: string };
  };
  type IncomeData = {
    payers: Payer[];
    salaryByAccount: {
      owner: string;
      totalCadCents: number;
      payers: { payer: string; cadCents: number }[];
    }[];
  };

  async function fetchIncome(qs = ""): Promise<IncomeData> {
    const res = await ctx.app.request(`/income${qs}`, { headers: { cookie } });
    expect(res.status).toBe(200);
    return (await res.json()) as IncomeData;
  }
  const classOf = (data: IncomeData, payer: string) =>
    data.payers.find((p) => p.payer === payer)?.interpretation.class;

  it("groups credits by normalised payer and interprets each", async () => {
    const data = await fetchIncome();
    const acme = data.payers.find((p) => p.payer === "ACME PAYROLL");
    expect(acme).toBeTruthy();
    expect(acme!.txnCount).toBe(2); // both payroll descriptions collapse
    expect(acme!.interpretation.class).toBe("salary");

    const one = data.payers.find((p) => p.payer === "1111111 CANADA INC");
    const two = data.payers.find((p) => p.payer === "2222222 CANADA INC");
    expect(one).toBeTruthy();
    expect(two).toBeTruthy();
    expect(one!.interpretation.class).toBe("business_revenue");

    expect(classOf(data, "CANADA CARBON REBATE")).toBe("government");
    expect(classOf(data, "ABM DEPOSIT")).toBe("cash_deposit");
    expect(classOf(data, "J DOE")).toBe("miscellaneous");
  });

  it("exposes a salary-by-account view", async () => {
    const data = await fetchIncome();
    const row = data.salaryByAccount.find((r) => r.owner === "person_a");
    expect(row!.totalCadCents).toBe(769000);
    expect(row!.payers[0]!.payer).toBe("ACME PAYROLL");
  });

  it("filters by needs review", async () => {
    const data = await fetchIncome("?needsReview=true");
    expect(data.payers.some((p) => p.payer === "ACME PAYROLL")).toBe(false);
    // Cash deposit is low-confidence-adjacent; the plain RENT payer is needs-review.
    expect(data.payers.length).toBeGreaterThan(0);
  });

  it("merges several payer strings into one named payer", async () => {
    const res = await ctx.app.request("/income/merge", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Acme Clinic Inc.",
        strings: ["1111111 CANADA INC", "2222222 CANADA INC", "ACME CLINIC INC"],
      }),
    });
    expect(res.status).toBe(201);
    const data = await fetchIncome();
    const merged = data.payers.find((p) => p.payer === "Acme Clinic Inc.");
    expect(merged).toBeTruthy();
    expect(merged!.aliasId).not.toBeNull();
    expect(merged!.txnCount).toBe(3); // the three corporate rows now group as one
    expect(data.payers.find((p) => p.payer === "1111111 CANADA INC")).toBeUndefined();
  });

  it("classify never overrides a manual row", async () => {
    const res = await ctx.app.request("/income/classify", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        payerKey: "RENT TENANT SMITH",
        strings: ["RENT TENANT SMITH"],
        categoryId: salaryCatId,
        createRule: false,
      }),
    });
    expect(res.status).toBe(200);
    const result = await res.json();
    expect(result.updated).toBe(1); // only the non-manual row
    expect(result.skippedManual).toBe(1); // the manual row preserved

    const rows = await ctx.db
      .select({
        categoryId: schema.transactions.categoryId,
        source: schema.transactions.categorySource,
      })
      .from(schema.transactions);
    const manual = rows.find((r) => r.source === "manual");
    expect(manual!.categoryId).toBe(miscCatId); // unchanged
  });
});

import { schema } from "@finance/db";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addCadence,
  detectRecurring,
  normalizeMerchant,
  type ChargeEvent,
  type RecurringGroupInput,
} from "../src/recurring-math.js";
import { login, makeContext, seedUser, type TestContext } from "./helpers.js";

// ---------------------------------------------------------------------------
// Pure detection maths
// ---------------------------------------------------------------------------
function monthlyEvents(start: string, count: number, amounts: number[]): ChargeEvent[] {
  const events: ChargeEvent[] = [];
  let date = start;
  for (let i = 0; i < count; i++) {
    events.push({ date, amountCents: amounts[i] ?? amounts[amounts.length - 1]! });
    date = addCadence(date, "monthly");
  }
  return events;
}

describe("recurring detection maths", () => {
  it("normalises a merchant to a stable key (lower-case, no digits/punctuation)", () => {
    expect(normalizeMerchant("NETFLIX.COM")).toBe("netflix com");
    expect(normalizeMerchant("SPOTIFY P2B4C9")).toBe("spotify p b c");
    expect(normalizeMerchant("STARBUCKS #2241")).toBe("starbucks");
  });

  it("advances a date by one cadence period, clamping to month end", () => {
    expect(addCadence("2026-01-15", "weekly")).toBe("2026-01-22");
    expect(addCadence("2026-01-31", "monthly")).toBe("2026-02-28");
    expect(addCadence("2026-01-15", "quarterly")).toBe("2026-04-15");
    expect(addCadence("2026-02-15", "yearly")).toBe("2027-02-15");
  });

  it("detects a monthly subscription with a price-increase alert", () => {
    const events = monthlyEvents("2026-07-15", 6, [2099, 2099, 2099, 2099, 2099, 2399]);
    const group: RecurringGroupInput = {
      key: "txn:streamflix",
      label: "Streamflix",
      source: "transaction",
      currency: "CAD",
      category: "Subscriptions",
      events,
    };
    const [item] = detectRecurring([group], "2026-12-20");
    expect(item).toBeDefined();
    expect(item!.cadence).toBe("monthly");
    expect(item!.typicalAmountCents).toBe(2099);
    expect(item!.lastAmountCents).toBe(2399);
    expect(item!.priceAlert).toBe(true);
    expect(item!.priceChangeCents).toBe(300);
    expect(item!.yearlyCostCents).toBe(2099 * 12);
    expect(item!.nextDate).toBe("2027-01-15");
  });

  it("flags a recently-missed charge as overdue", () => {
    const events = monthlyEvents("2026-01-15", 6, [1500]);
    const [item] = detectRecurring(
      [
        {
          key: "txn:gymclub",
          label: "Gym Club",
          source: "transaction",
          currency: "CAD",
          category: null,
          events,
        },
      ],
      // Last charge 2026-06-15, next expected 2026-07-15; 10 days past it, so
      // overdue (past the 7-day grace) but still within one cadence period.
      "2026-07-25",
    );
    expect(item!.status).toBe("overdue");
    expect(item!.daysUntilNext).toBeLessThan(0);
  });

  it("ages out a long-stopped subscription (more than one period overdue)", () => {
    const events = monthlyEvents("2026-01-15", 6, [1500]);
    // Last charge 2026-06-15; by late December the next expected date is months
    // past, beyond one cadence period + grace, so the group is dropped.
    expect(
      detectRecurring(
        [
          {
            key: "txn:gymclub",
            label: "Gym Club",
            source: "transaction",
            currency: "CAD",
            category: null,
            events,
          },
        ],
        "2026-12-20",
      ),
    ).toHaveLength(0);
  });

  it("ignores too-few occurrences and irregular cadences", () => {
    const twoOnly: RecurringGroupInput = {
      key: "txn:x",
      label: "X",
      source: "transaction",
      currency: "CAD",
      category: null,
      events: [
        { date: "2026-01-10", amountCents: 1000 },
        { date: "2026-02-10", amountCents: 1000 },
      ],
    };
    const irregular: RecurringGroupInput = {
      key: "txn:y",
      label: "Y",
      source: "transaction",
      currency: "CAD",
      category: null,
      events: [
        { date: "2026-01-03", amountCents: 1000 },
        { date: "2026-01-19", amountCents: 1000 },
        { date: "2026-03-28", amountCents: 1000 },
        { date: "2026-04-02", amountCents: 1000 },
      ],
    };
    expect(detectRecurring([twoOnly, irregular], "2026-05-01")).toHaveLength(0);
  });

  it("drops variable-amount transaction spend but keeps variable bills", () => {
    const events: ChargeEvent[] = monthlyEvents(
      "2026-01-05",
      6,
      [5000, 20000, 8000, 32000, 6000, 40000],
    );
    const base = { currency: "CAD", category: null, events } as const;
    const asTxn: RecurringGroupInput = { key: "txn:z", label: "Z", source: "transaction", ...base };
    const asBill: RecurringGroupInput = { key: "bill:Z", label: "Z", source: "bill", ...base };
    expect(detectRecurring([asTxn], "2026-07-01")).toHaveLength(0);
    expect(detectRecurring([asBill], "2026-07-01")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Route: detection over seeded transactions + confirm/ignore/rename
// ---------------------------------------------------------------------------
describe("recurring route", () => {
  let ctx: TestContext;
  let cookie: string;

  beforeAll(async () => {
    ctx = await makeContext();
    await seedUser(ctx.db, { email: "rec@example.com", password: "correct-horse" });
    cookie = await login(ctx, "rec@example.com", "correct-horse");

    const [inst] = await ctx.db
      .insert(schema.institutions)
      .values({ name: "Example Bank" })
      .returning({ id: schema.institutions.id });
    const [acct] = await ctx.db
      .insert(schema.accounts)
      .values({ institutionId: inst!.id, type: "chequing", owner: "person_a", currency: "CAD" })
      .returning({ id: schema.accounts.id });

    // Six monthly debits for one merchant with a price bump on the last one.
    const dates = [
      "2026-07-15",
      "2026-08-15",
      "2026-09-15",
      "2026-10-15",
      "2026-11-15",
      "2026-12-15",
    ];
    const amounts = [2099, 2099, 2099, 2099, 2099, 2399];
    await ctx.db.insert(schema.transactions).values(
      dates.map((d, i) => ({
        accountId: acct!.id,
        postedDate: d,
        description: "STREAMFLIX.COM",
        descriptionNorm: "streamflix com",
        amountCents: amounts[i]!,
        direction: "debit" as const,
        currency: "CAD",
        merchant: "Streamflix",
        dedupeKey: `rec-${i}`,
      })),
    );
  });

  it("detects the seeded monthly subscription", async () => {
    const res = await ctx.app.request("/recurring", { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    const item = body.items.find((i: { key: string }) => i.key === "txn:streamflix");
    expect(item).toBeDefined();
    expect(item.cadence).toBe("monthly");
    expect(item.typicalAmountCents).toBe(2099);
    expect(item.priceAlert).toBe(true);
    expect(item.name).toBe("Streamflix");
  });

  it("confirms, renames and ignores a detected item", async () => {
    const key = "txn:streamflix";

    const confirm = await ctx.app.request("/recurring/override", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ key, decision: "confirmed" }),
    });
    expect(confirm.status).toBe(200);

    const rename = await ctx.app.request("/recurring/override", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ key, displayName: "My Streaming" }),
    });
    expect(rename.status).toBe(200);

    let body = await (await ctx.app.request("/recurring", { headers: { cookie } })).json();
    let item = body.items.find((i: { key: string }) => i.key === key);
    expect(item.decision).toBe("confirmed");
    expect(item.name).toBe("My Streaming");

    const ignore = await ctx.app.request("/recurring/override", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ key, decision: "ignored" }),
    });
    expect(ignore.status).toBe(200);

    body = await (await ctx.app.request("/recurring", { headers: { cookie } })).json();
    item = body.items.find((i: { key: string }) => i.key === key);
    expect(item.decision).toBe("ignored");
    // Ignored items drop out of the upcoming widget list.
    expect(body.upcoming.find((u: { key: string }) => u.key === key)).toBeUndefined();

    // Clearing both the decision and the rename removes the override entirely.
    const clear = await ctx.app.request("/recurring/override", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ key, decision: null, displayName: null }),
    });
    expect(clear.status).toBe(200);
    body = await (await ctx.app.request("/recurring", { headers: { cookie } })).json();
    item = body.items.find((i: { key: string }) => i.key === key);
    expect(item.decision).toBeNull();
    expect(item.name).toBe("Streamflix");
  });
});

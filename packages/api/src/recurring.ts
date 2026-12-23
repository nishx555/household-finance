// Recurring charges & subscriptions (GET /recurring, POST /recurring/override).
//
// Detection is pure (recurring-math.ts): it groups spending by a normalised
// merchant key and by bill provider, then keeps the groups that recur on a
// regular cadence with similar amounts, deriving the typical amount, the last
// and next expected dates, the yearly cost, a price-change alert and a
// missed/late status. Two sources feed it:
//   - transactions: overview_class = 'spending' debits from v_txn_facts (the
//     same classifier the Overview and Spending pages use).
//   - bills: the utility + Rogers statements already shown on the Bills page
//     (one amount per month per provider), via computeBills.
// The user's confirm / ignore / rename decisions are stored in recurring_items
// and overlaid on the detected items. Money is integer cents.
import { eq } from "drizzle-orm";
import { bigint, date, pgView, text } from "drizzle-orm/pg-core";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { computeBills } from "./bills.js";
import { detectRecurring, normalizeMerchant, type RecurringGroupInput } from "./recurring-math.js";
import { overrideRequest, overrideResponse, recurringResponse } from "./recurring-schemas.js";

/** The columns of the existing v_txn_facts view this route reads. */
const txnFacts = pgView("v_txn_facts", {
  postedDate: date("posted_date"),
  amountCents: bigint("amount_cents", { mode: "number" }),
  currency: text("currency"),
  merchant: text("merchant"),
  description: text("description"),
  categoryName: text("category_name"),
  direction: text("direction"),
  overviewClass: text("overview_class"),
}).existing();

/** Accumulator for one merchant/bill group while scanning rows. */
interface GroupAcc {
  key: string;
  source: "transaction" | "bill";
  currency: string;
  category: string | null;
  events: { date: string; amountCents: number }[];
  labelCounts: Map<string, number>;
}

function pickLabel(labelCounts: Map<string, number>): string {
  let best = "";
  let bestCount = -1;
  for (const [label, count] of labelCounts) {
    if (count > bestCount) {
      best = label;
      bestCount = count;
    }
  }
  return best;
}

export async function computeRecurring(db: Database, asOf: Date = new Date()) {
  const asOfIso = asOf.toISOString().slice(0, 10);
  const groups = new Map<string, GroupAcc>();

  // --- Source 1: recurring spending transactions ---------------------------
  const rows = await db
    .select({
      postedDate: txnFacts.postedDate,
      amountCents: txnFacts.amountCents,
      currency: txnFacts.currency,
      merchant: txnFacts.merchant,
      description: txnFacts.description,
      categoryName: txnFacts.categoryName,
      direction: txnFacts.direction,
    })
    .from(txnFacts)
    .where(eq(txnFacts.overviewClass, "spending"));

  for (const r of rows) {
    // Only actual charges (debits); refund / reversal credits are not charges.
    if (r.direction !== "debit") continue;
    if (!r.postedDate) continue;
    const raw = (r.merchant ?? r.description ?? "").trim();
    const norm = normalizeMerchant(raw);
    if (!norm) continue;
    const key = `txn:${norm}`;
    let acc = groups.get(key);
    if (!acc) {
      acc = {
        key,
        source: "transaction",
        currency: r.currency ?? "CAD",
        category: r.categoryName ?? null,
        events: [],
        labelCounts: new Map(),
      };
      groups.set(key, acc);
    }
    acc.events.push({ date: r.postedDate, amountCents: Math.abs(Number(r.amountCents ?? 0)) });
    acc.labelCounts.set(raw, (acc.labelCounts.get(raw) ?? 0) + 1);
    if (r.categoryName) acc.category = r.categoryName;
  }

  // --- Source 2: utilities + bills already shown on the Bills page ----------
  const { bills } = await computeBills(db);
  for (const b of bills) {
    const key = `bill:${b.institution}`;
    let acc = groups.get(key);
    if (!acc) {
      acc = {
        key,
        source: "bill",
        currency: b.currency ?? "CAD",
        category: b.accountType,
        events: [],
        labelCounts: new Map(),
      };
      groups.set(key, acc);
    }
    // One charge per statement month; dated to the first of the month.
    acc.events.push({ date: `${b.month}-01`, amountCents: Math.abs(b.amountCents) });
    acc.labelCounts.set(b.institution, (acc.labelCounts.get(b.institution) ?? 0) + 1);
  }

  const groupInputs: RecurringGroupInput[] = [...groups.values()].map((g) => ({
    key: g.key,
    label: pickLabel(g.labelCounts),
    source: g.source,
    currency: g.currency,
    category: g.category,
    events: g.events,
  }));

  const detections = detectRecurring(groupInputs, asOfIso);

  // --- Overlay the user's stored decisions ----------------------------------
  const overrides = await db.select().from(schema.recurringItems);
  const byKey = new Map(overrides.map((o) => [o.merchantKey, o] as const));

  const items = detections.map((d) => {
    const o = byKey.get(d.key);
    const displayName = o?.displayName ?? null;
    const decision = o?.decision ?? null;
    return { ...d, name: displayName ?? d.label, decision, displayName };
  });

  // Ignored items are excluded from the widget totals and the upcoming list.
  const visible = items.filter((i) => i.decision !== "ignored");

  const upcoming = visible
    .filter((i) => i.daysUntilNext <= 30)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate))
    .map((i) => ({
      key: i.key,
      name: i.name,
      nextDate: i.nextDate,
      amountCents: i.typicalAmountCents,
      currency: i.currency,
      cadence: i.cadence,
      status: i.status,
    }));

  // Headline cost totals cover CAD items only: summing mixed-currency cents
  // would be meaningless, and there is no FX context on this route. Non-CAD
  // items still appear individually (each shown in its own currency); they are
  // only left out of the single CAD headline figure.
  const cad = visible.filter((i) => i.currency === "CAD");
  const summary = {
    monthlyTotalCents: cad.reduce((s, i) => s + Math.round(i.yearlyCostCents / 12), 0),
    yearlyTotalCents: cad.reduce((s, i) => s + i.yearlyCostCents, 0),
    trackedCount: visible.length,
    dueSoonCount: visible.filter((i) => i.status === "due_soon").length,
    overdueCount: visible.filter((i) => i.status === "overdue").length,
  };

  return { items, upcoming, summary };
}

export function createRecurringRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const result = await computeRecurring(db);
    return c.json(recurringResponse.parse(result));
  });

  // Upsert the user's decision / rename for one detected key. A null decision
  // and null/empty display name leaves no effective override, so the row is
  // removed to keep the table to real decisions only.
  app.post("/override", zValidator("json", overrideRequest), async (c) => {
    const body = c.req.valid("json");
    const displayName =
      body.displayName === undefined
        ? undefined
        : body.displayName === null || body.displayName.trim() === ""
          ? null
          : body.displayName.trim();
    const decision = body.decision === undefined ? undefined : body.decision;

    const [existing] = await db
      .select()
      .from(schema.recurringItems)
      .where(eq(schema.recurringItems.merchantKey, body.key))
      .limit(1);

    const nextDecision = decision === undefined ? (existing?.decision ?? null) : decision;
    const nextDisplayName =
      displayName === undefined ? (existing?.displayName ?? null) : displayName;

    if (nextDecision === null && nextDisplayName === null) {
      if (existing) {
        await db
          .delete(schema.recurringItems)
          .where(eq(schema.recurringItems.merchantKey, body.key));
      }
      return c.json(overrideResponse.parse({ key: body.key, decision: null, displayName: null }));
    }

    const [row] = await db
      .insert(schema.recurringItems)
      .values({ merchantKey: body.key, decision: nextDecision, displayName: nextDisplayName })
      .onConflictDoUpdate({
        target: schema.recurringItems.merchantKey,
        set: { decision: nextDecision, displayName: nextDisplayName, updatedAt: new Date() },
      })
      .returning();

    return c.json(
      overrideResponse.parse({
        key: row!.merchantKey,
        decision: row!.decision,
        displayName: row!.displayName,
      }),
    );
  });

  return app;
}

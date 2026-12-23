// Zod schemas for the Recurring page (GET /recurring and POST
// /recurring/override). Kept in their own module so the route is
// self-contained; every response the route returns is parsed through these
// before it leaves the API. Money is integer cents. A detected item carries
// both the detection facts and the user's stored decision (confirm / ignore /
// rename), which is overlaid from the recurring_items table.
import { z } from "zod";

export const cadenceEnum = z.enum(["weekly", "monthly", "quarterly", "yearly"]);
export const recurringSourceEnum = z.enum(["transaction", "bill"]);
export const recurringStatusEnum = z.enum(["active", "due_soon", "overdue"]);
// The user's stored decision. null = detected but not yet confirmed or ignored.
export const userDecisionEnum = z.enum(["confirmed", "ignored"]);

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const recurringItem = z.object({
  key: z.string(),
  // The display name: the user's rename when set, else the detected label.
  name: z.string(),
  label: z.string(),
  source: recurringSourceEnum,
  currency: z.string(),
  category: z.string().nullable(),
  cadence: cadenceEnum,
  typicalAmountCents: z.number().int(),
  lastAmountCents: z.number().int(),
  lastDate: dateString,
  nextDate: dateString,
  yearlyCostCents: z.number().int(),
  occurrenceCount: z.number().int(),
  priceChangeCents: z.number().int(),
  priceAlert: z.boolean(),
  status: recurringStatusEnum,
  daysUntilNext: z.number().int(),
  // User overlay (from recurring_items). displayName is the raw stored rename.
  decision: userDecisionEnum.nullable(),
  displayName: z.string().nullable(),
});

// One upcoming charge for the next-30-days Overview widget.
export const upcomingCharge = z.object({
  key: z.string(),
  name: z.string(),
  nextDate: dateString,
  amountCents: z.number().int(),
  currency: z.string(),
  cadence: cadenceEnum,
  status: recurringStatusEnum,
});

export const recurringResponse = z.object({
  items: z.array(recurringItem),
  upcoming: z.array(upcomingCharge),
  summary: z.object({
    // Monthly-equivalent and yearly cost headline, summed over CAD items only
    // (non-CAD items are excluded from the single total to avoid mixing
    // currencies; the UI still labels it an estimate as it annualises cadence).
    monthlyTotalCents: z.number().int(),
    yearlyTotalCents: z.number().int(),
    // Count of all tracked (non-ignored) items; the due-soon and overdue
    // subsets are broken out separately.
    trackedCount: z.number().int(),
    dueSoonCount: z.number().int(),
    overdueCount: z.number().int(),
  }),
});

// POST /recurring/override: upsert the user's decision / rename for one key.
// A displayName of "" clears the rename; a decision of null clears the decision.
export const overrideRequest = z.object({
  key: z.string().min(1).max(300),
  decision: userDecisionEnum.nullable().optional(),
  displayName: z.string().max(120).nullable().optional(),
});

export const overrideResponse = z.object({
  key: z.string(),
  decision: userDecisionEnum.nullable(),
  displayName: z.string().nullable(),
});

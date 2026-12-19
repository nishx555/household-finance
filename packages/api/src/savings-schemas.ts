// Zod schemas for the Savings goals page (GET/POST/PATCH/DELETE /savings/goals
// and POST /savings/solve). Kept in their own module so the route is
// self-contained; every response the route returns is parsed through these
// before it leaves the API. Money is integer cents; the expected annual return
// is integer basis points.
import { z } from "zod";

export const savingsGoalModeEnum = z.enum(["target_date", "contribution"]);

export const projectionStatusEnum = z.enum(["reached", "feasible", "invalid", "impossible"]);

export const trackingStatusEnum = z.enum(["on_track", "behind"]);

const monthString = z.string().regex(/^\d{4}-\d{2}$/, "expected YYYY-MM");
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

export const projectionRow = z.object({
  index: z.number().int(),
  month: monthString,
  startingBalanceCents: z.number().int(),
  contributionCents: z.number().int(),
  growthCents: z.number().int(),
  endingBalanceCents: z.number().int(),
  cumulativeContributionCents: z.number().int(),
  cumulativeGrowthCents: z.number().int(),
});

export const projection = z.object({
  mode: savingsGoalModeEnum,
  status: projectionStatusEnum,
  targetAmountCents: z.number().int(),
  currentAmountCents: z.number().int(),
  expectedReturnBps: z.number().int(),
  startMonth: monthString,
  monthlyContributionCents: z.number().int().nullable(),
  monthsToGoal: z.number().int().nullable(),
  completionMonth: monthString.nullable(),
  totalContributionCents: z.number().int(),
  totalGrowthCents: z.number().int(),
  finalBalanceCents: z.number().int(),
  rows: z.array(projectionRow),
});

export const linkedAccount = z.object({
  id: z.number().int(),
  label: z.string(),
  type: z.string(),
  balanceCadCents: z.number().int().nullable(),
  asOf: z.string().nullable(),
});

export const savingsGoal = z.object({
  id: z.number().int(),
  name: z.string(),
  targetAmountCents: z.number().int(),
  // The manually-entered current amount (ignored for progress when linked).
  currentAmountCents: z.number().int(),
  // The current amount actually used for the projection: the summed linked
  // account balances when linked, else the manual current amount.
  resolvedCurrentCents: z.number().int(),
  linkedFromAccounts: z.boolean(),
  mode: savingsGoalModeEnum,
  targetDate: dateString.nullable(),
  monthlyContributionCents: z.number().int().nullable(),
  expectedReturnBps: z.number().int(),
  startMonth: monthString,
  currency: z.string(),
  accountIds: z.array(z.number().int()),
  linkedAccounts: z.array(linkedAccount),
  projection,
  trackingStatus: trackingStatusEnum.nullable(),
});

export const savingsGoalsResponse = z.object({
  goals: z.array(savingsGoal),
  accounts: z.array(linkedAccount),
});

// --- Requests --------------------------------------------------------------
// A goal's core, mode-specific input. In "target_date" mode a targetDate is
// required; in "contribution" mode a monthly contribution is required.
const goalBody = z
  .object({
    name: z.string().min(1).max(120),
    targetAmountCents: z.number().int().positive(),
    currentAmountCents: z.number().int().min(0).default(0),
    mode: savingsGoalModeEnum,
    targetDate: dateString.nullable().optional(),
    monthlyContributionCents: z.number().int().min(0).nullable().optional(),
    expectedReturnBps: z.number().int().min(0).max(1_000_000).default(0),
    startMonth: monthString.nullable().optional(),
    currency: z.string().length(3).default("CAD"),
    accountIds: z.array(z.number().int()).default([]),
  })
  .refine((v) => v.mode !== "target_date" || !!v.targetDate, {
    message: "targetDate is required in target_date mode",
    path: ["targetDate"],
  })
  .refine((v) => v.mode !== "contribution" || v.monthlyContributionCents != null, {
    message: "monthlyContributionCents is required in contribution mode",
    path: ["monthlyContributionCents"],
  });

export const createGoalRequest = goalBody;

// PATCH: every field optional, but the mode-consistency refinements still hold
// when mode is supplied. Kept as a separate schema (partial of the raw shape).
export const updateGoalRequest = z.object({
  name: z.string().min(1).max(120).optional(),
  targetAmountCents: z.number().int().positive().optional(),
  currentAmountCents: z.number().int().min(0).optional(),
  mode: savingsGoalModeEnum.optional(),
  targetDate: dateString.nullable().optional(),
  monthlyContributionCents: z.number().int().min(0).nullable().optional(),
  expectedReturnBps: z.number().int().min(0).max(1_000_000).optional(),
  startMonth: monthString.nullable().optional(),
  currency: z.string().length(3).optional(),
  accountIds: z.array(z.number().int()).optional(),
});

// POST /savings/solve: project arbitrary inputs without saving.
export const solveRequest = z
  .object({
    targetAmountCents: z.number().int().positive(),
    currentAmountCents: z.number().int().min(0).default(0),
    mode: savingsGoalModeEnum,
    targetDate: dateString.nullable().optional(),
    monthlyContributionCents: z.number().int().min(0).nullable().optional(),
    expectedReturnBps: z.number().int().min(0).max(1_000_000).default(0),
    startMonth: monthString.nullable().optional(),
  })
  .refine((v) => v.mode !== "target_date" || !!v.targetDate, {
    message: "targetDate is required in target_date mode",
    path: ["targetDate"],
  })
  .refine((v) => v.mode !== "contribution" || v.monthlyContributionCents != null, {
    message: "monthlyContributionCents is required in contribution mode",
    path: ["monthlyContributionCents"],
  });

export const solveResponse = z.object({ projection });

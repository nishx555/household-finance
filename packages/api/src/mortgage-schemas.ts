// Zod schemas for the mortgage calculator route (POST /mortgage/calculate, the
// saved-scenario CRUD and the 'use my mortgage' prefill). The request schema is
// the single source of validation for the calculator input; every response is
// parsed through these before it leaves the API.
import { z } from "zod";

export const paymentFrequencyEnum = z.enum([
  "monthly",
  "semi_monthly",
  "bi_weekly",
  "accelerated_bi_weekly",
  "weekly",
  "accelerated_weekly",
]);

export const rateTypeEnum = z.enum(["fixed", "variable"]);
export const compoundingEnum = z.enum(["semi_annual", "monthly"]);
export const rateChangeModeEnum = z.enum(["recalculate", "hold"]);

export const rateStep = z.object({
  fromYear: z.number().int().min(1),
  annualRatePercent: z.number().min(0).max(100),
});

export const paymentIncrease = z.object({
  type: z.enum(["amount", "percent"]),
  value: z.number().min(0),
});

export const annualLumpSum = z.object({
  amountCents: z.number().int().min(0),
  month: z.number().int().min(1).max(12),
});

export const oneOffLumpSum = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amountCents: z.number().int().min(0),
});

export const prepayments = z.object({
  extraPerPaymentCents: z.number().int().min(0).optional(),
  paymentIncrease: paymentIncrease.optional(),
  annualLumpSum: annualLumpSum.optional(),
  oneOffLumpSums: z.array(oneOffLumpSum).optional(),
});

export const privilegeLimits = z.object({
  annualPrepaymentPercent: z.number().min(0).max(100).optional(),
  paymentIncreasePercent: z.number().min(0).max(1000).optional(),
  originalPrincipalCents: z.number().int().min(0).optional(),
});

export const mortgageInput = z.object({
  principalCents: z.number().int().min(1),
  annualRatePercent: z.number().min(0).max(100),
  rateType: rateTypeEnum,
  compounding: compoundingEnum.default("semi_annual"),
  amortizationYears: z.number().int().min(0).max(50),
  amortizationMonths: z.number().int().min(0).max(11).default(0),
  paymentFrequency: paymentFrequencyEnum,
  termYears: z.number().min(0.5).max(50),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  rateSchedule: z.array(rateStep).optional(),
  rateChangeMode: rateChangeModeEnum.default("recalculate"),
  prepayments: prepayments.optional(),
  privilegeLimits: privilegeLimits.optional(),
});

export type MortgageInputBody = z.infer<typeof mortgageInput>;

// --- Response -------------------------------------------------------------
export const scheduleEntry = z.object({
  index: z.number().int(),
  date: z.string(),
  paymentCents: z.number().int(),
  interestCents: z.number().int(),
  principalCents: z.number().int(),
  prepaymentCents: z.number().int(),
  balanceCents: z.number().int(),
  annualRatePercent: z.number(),
});

export const mortgageRun = z.object({
  regularPaymentCents: z.number().int(),
  paymentFrequency: paymentFrequencyEnum,
  periodsPerYear: z.number().int(),
  numberOfPayments: z.number().int(),
  totalPaidCents: z.number().int(),
  totalInterestCents: z.number().int(),
  totalPrincipalCents: z.number().int(),
  totalPrepaymentCents: z.number().int(),
  payoffDate: z.string(),
  payoffMonths: z.number().int(),
  balanceAtEndOfTermCents: z.number().int(),
  interestToEndOfTermCents: z.number().int(),
  amortizationExceeded: z.boolean(),
  schedule: z.array(scheduleEntry),
});

export const mortgageResult = z.object({
  baseline: mortgageRun,
  withPrepayments: mortgageRun.nullable(),
  comparison: z
    .object({
      interestSavedCents: z.number().int(),
      monthsSaved: z.number().int(),
      newPayoffDate: z.string(),
    })
    .nullable(),
  privilegeWarnings: z.array(
    z.object({
      kind: z.enum(["annual_prepayment", "payment_increase"]),
      message: z.string(),
    }),
  ),
});

// --- Prefill ('use my mortgage') ------------------------------------------
export const mortgagePrefillResponse = z.object({
  available: z.boolean(),
  accountId: z.number().int().nullable(),
  accountLabel: z.string().nullable(),
  remainingBalanceCents: z.number().int().nullable(),
  annualRatePercent: z.number().nullable(),
  paymentAmountCents: z.number().int().nullable(),
  statementDate: z.string().nullable(),
});

// --- Saved scenarios ------------------------------------------------------
export const scenarioItem = z.object({
  id: z.number().int(),
  name: z.string(),
  input: mortgageInput,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const scenariosResponse = z.object({ scenarios: z.array(scenarioItem) });

export const saveScenarioRequest = z.object({
  name: z.string().min(1).max(120),
  input: mortgageInput,
});

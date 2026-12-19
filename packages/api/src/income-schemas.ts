// Zod schemas for the Income breakdown page (GET /income and its payer-level
// actions). Kept in their own module so the route is self-contained; every
// response the route returns is parsed through these before it leaves the API.
import { z } from "zod";
import { accountOwnerEnum, categorySourceEnum, transferSourceEnum } from "./schemas.js";

// The auto-interpretation classes for an incoming credit / payer. Two of them
// (cash_deposit, own_transfer) are explicitly "not income" but are still shown
// so the user can confirm them; needs_review is the low-confidence fallback.
export const incomeClassEnum = z.enum([
  "salary",
  "business_revenue",
  "government",
  "interest_dividends",
  "insurance_reimbursement",
  "refund_reversal",
  "miscellaneous",
  "cash_deposit",
  "own_transfer",
  "needs_review",
]);
export type IncomeClass = z.infer<typeof incomeClassEnum>;

export const confidenceEnum = z.enum(["high", "medium", "low"]);

export const incomeInterpretation = z.object({
  class: incomeClassEnum,
  label: z.string(),
  reason: z.string(),
  confidence: confidenceEnum,
});

export const incomeTxn = z.object({
  id: z.number().int(),
  accountId: z.number().int(),
  accountLabel: z.string(),
  owner: accountOwnerEnum,
  isBusiness: z.boolean(),
  postedDate: z.string(),
  description: z.string(), // raw description (shown on expand)
  amountCents: z.number().int(),
  currency: z.string(),
  txnType: z.string().nullable(),
  categoryId: z.number().int().nullable(),
  categoryName: z.string().nullable(),
  categorySource: categorySourceEnum.nullable(),
  isTransfer: z.boolean(),
  transferSource: transferSourceEnum.nullable(),
});

export const incomeAccountTotal = z.object({
  owner: accountOwnerEnum,
  isBusiness: z.boolean(),
  cadCents: z.number().int(),
  txnCount: z.number().int(),
});

export const incomePayer = z.object({
  key: z.string(), // stable grouping key (alias name or normalised payer)
  payer: z.string(), // display name
  aliasId: z.number().int().nullable(),
  rawStrings: z.array(z.string()), // distinct raw descriptions merged here
  interpretation: incomeInterpretation,
  categoryId: z.number().int().nullable(),
  categoryName: z.string().nullable(),
  needsReview: z.boolean(),
  uncategorised: z.boolean(),
  totalCadCents: z.number().int(),
  txnCount: z.number().int(),
  firstDate: z.string(),
  lastDate: z.string(),
  byAccount: z.array(incomeAccountTotal),
  monthly: z.array(z.object({ month: z.string(), cadCents: z.number().int() })),
  yearly: z.array(z.object({ year: z.number().int(), cadCents: z.number().int() })),
  transactions: z.array(incomeTxn),
});

export const salaryByAccountRow = z.object({
  owner: accountOwnerEnum,
  isBusiness: z.boolean(),
  totalCadCents: z.number().int(),
  payers: z.array(z.object({ payer: z.string(), cadCents: z.number().int() })),
});

export const incomeResponse = z.object({
  payers: z.array(incomePayer),
  salaryByAccount: z.array(salaryByAccountRow),
  years: z.array(z.number().int()),
  classes: z.array(z.object({ class: incomeClassEnum, label: z.string(), count: z.number().int() })),
});

// --- Payer aliases (merge several payer strings into one named payer) -------
export const payerAliasItem = z.object({
  id: z.number().int(),
  name: z.string(),
  notes: z.string().nullable(),
  strings: z.array(z.string()),
});
export const payerAliasesResponse = z.object({ aliases: z.array(payerAliasItem) });

export const mergePayersRequest = z.object({
  name: z.string().min(1),
  strings: z.array(z.string().min(1)).min(1),
  notes: z.string().nullable().optional(),
});

// --- Payer-level classification --------------------------------------------
// Set a category and/or mark-as-transfer for every non-manual transaction in a
// payer group, and (by default) create/update a rule so future imports inherit
// the choice. Rows with transfer_source='manual' are never overridden.
export const classifyPayerRequest = z
  .object({
    payerKey: z.string().min(1),
    strings: z.array(z.string().min(1)).min(1),
    categoryId: z.number().int().nullable().optional(),
    markTransfer: z.boolean().optional(),
    createRule: z.boolean().optional().default(true),
  })
  .refine((v) => v.categoryId !== undefined || v.markTransfer !== undefined, {
    message: "provide categoryId and/or markTransfer",
  });

export const classifyPayerResponse = z.object({
  updated: z.number().int(),
  markedTransfer: z.number().int(),
  skippedManual: z.number().int(),
  ruleId: z.number().int().nullable(),
});

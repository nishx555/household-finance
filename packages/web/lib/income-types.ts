// Types for the Income breakdown page (/income). These mirror the income route
// Zod schemas in packages/api (src/income-schemas.ts). Kept separate from the
// shared lib/types.ts so the feature stays self-contained.
import type { AccountOwner, CategorySource, TransferSource } from "./types";

export type IncomeClass =
  | "salary"
  | "business_revenue"
  | "government"
  | "interest_dividends"
  | "insurance_reimbursement"
  | "refund_reversal"
  | "miscellaneous"
  | "cash_deposit"
  | "own_transfer"
  | "needs_review";

export type Confidence = "high" | "medium" | "low";

export interface IncomeInterpretation {
  class: IncomeClass;
  label: string;
  reason: string;
  confidence: Confidence;
}

export interface IncomeTxn {
  id: number;
  accountId: number;
  accountLabel: string;
  owner: AccountOwner;
  isBusiness: boolean;
  postedDate: string;
  description: string;
  amountCents: number;
  currency: string;
  txnType: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categorySource: CategorySource | null;
  isTransfer: boolean;
  transferSource: TransferSource | null;
}

export interface IncomeAccountTotal {
  owner: AccountOwner;
  isBusiness: boolean;
  cadCents: number;
  txnCount: number;
}

export interface IncomePayer {
  key: string;
  payer: string;
  aliasId: number | null;
  rawStrings: string[];
  interpretation: IncomeInterpretation;
  categoryId: number | null;
  categoryName: string | null;
  needsReview: boolean;
  uncategorised: boolean;
  totalCadCents: number;
  txnCount: number;
  firstDate: string;
  lastDate: string;
  byAccount: IncomeAccountTotal[];
  monthly: { month: string; cadCents: number }[];
  yearly: { year: number; cadCents: number }[];
  transactions: IncomeTxn[];
}

export interface SalaryByAccountRow {
  owner: AccountOwner;
  isBusiness: boolean;
  totalCadCents: number;
  payers: { payer: string; cadCents: number }[];
}

export interface IncomeClassCount {
  class: IncomeClass;
  label: string;
  count: number;
}

export interface IncomeResponse {
  payers: IncomePayer[];
  salaryByAccount: SalaryByAccountRow[];
  years: number[];
  classes: IncomeClassCount[];
}

export interface IncomeFilters {
  year?: number;
  owner?: AccountOwner;
  class?: IncomeClass;
  needsReview?: boolean;
  uncategorised?: boolean;
}

export interface PayerAlias {
  id: number;
  name: string;
  notes: string | null;
  strings: string[];
}

export interface ClassifyPayerInput {
  payerKey: string;
  strings: string[];
  categoryId?: number | null;
  markTransfer?: boolean;
  createRule?: boolean;
}

export interface ClassifyPayerResult {
  updated: number;
  markedTransfer: number;
  skippedManual: number;
  ruleId: number | null;
}

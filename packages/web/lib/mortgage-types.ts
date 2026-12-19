// Types for the Canadian mortgage calculator page (/mortgage). These mirror the
// API contract in packages/api/src/mortgage-schemas.ts; the web sends a
// MortgageInput to POST /mortgage/calculate and renders the MortgageResult.

export type PaymentFrequency =
  | "monthly"
  | "semi_monthly"
  | "bi_weekly"
  | "accelerated_bi_weekly"
  | "weekly"
  | "accelerated_weekly";

export type RateType = "fixed" | "variable";
export type Compounding = "semi_annual" | "monthly";
export type RateChangeMode = "recalculate" | "hold";

export interface RateStep {
  fromYear: number;
  annualRatePercent: number;
}

export interface PaymentIncrease {
  type: "amount" | "percent";
  value: number;
}

export interface AnnualLumpSum {
  amountCents: number;
  month: number;
}

export interface OneOffLumpSum {
  date: string;
  amountCents: number;
}

export interface Prepayments {
  extraPerPaymentCents?: number;
  paymentIncrease?: PaymentIncrease;
  annualLumpSum?: AnnualLumpSum;
  oneOffLumpSums?: OneOffLumpSum[];
}

export interface PrivilegeLimits {
  annualPrepaymentPercent?: number;
  paymentIncreasePercent?: number;
  originalPrincipalCents?: number;
}

export interface MortgageInput {
  principalCents: number;
  annualRatePercent: number;
  rateType: RateType;
  compounding: Compounding;
  amortizationYears: number;
  amortizationMonths: number;
  paymentFrequency: PaymentFrequency;
  termYears: number;
  startDate: string;
  rateSchedule?: RateStep[];
  rateChangeMode?: RateChangeMode;
  prepayments?: Prepayments;
  privilegeLimits?: PrivilegeLimits;
}

export interface ScheduleEntry {
  index: number;
  date: string;
  paymentCents: number;
  interestCents: number;
  principalCents: number;
  prepaymentCents: number;
  balanceCents: number;
  annualRatePercent: number;
}

export interface PrivilegeWarning {
  kind: "annual_prepayment" | "payment_increase";
  message: string;
}

export interface MortgageRun {
  regularPaymentCents: number;
  paymentFrequency: PaymentFrequency;
  periodsPerYear: number;
  numberOfPayments: number;
  totalPaidCents: number;
  totalInterestCents: number;
  totalPrincipalCents: number;
  totalPrepaymentCents: number;
  payoffDate: string;
  payoffMonths: number;
  balanceAtEndOfTermCents: number;
  interestToEndOfTermCents: number;
  amortizationExceeded: boolean;
  schedule: ScheduleEntry[];
}

export interface MortgageComparison {
  interestSavedCents: number;
  monthsSaved: number;
  newPayoffDate: string;
}

export interface MortgageResult {
  baseline: MortgageRun;
  withPrepayments: MortgageRun | null;
  comparison: MortgageComparison | null;
  privilegeWarnings: PrivilegeWarning[];
}

export interface MortgagePrefill {
  available: boolean;
  accountId: number | null;
  accountLabel: string | null;
  remainingBalanceCents: number | null;
  annualRatePercent: number | null;
  paymentAmountCents: number | null;
  statementDate: string | null;
}

export interface MortgageScenario {
  id: number;
  name: string;
  input: MortgageInput;
  createdAt: string;
  updatedAt: string;
}

export const FREQUENCY_LABELS: Record<PaymentFrequency, string> = {
  monthly: "Monthly",
  semi_monthly: "Semi-monthly",
  bi_weekly: "Bi-weekly",
  accelerated_bi_weekly: "Accelerated bi-weekly",
  weekly: "Weekly",
  accelerated_weekly: "Accelerated weekly",
};

// Synthetic, fully redacted sample data + a self-contained amortization used
// when NEXT_PUBLIC_USE_MOCK=1 (the desktop-first Playwright run and local UI
// dev). This is a SEPARATE mock file from lib/mock.ts on purpose. Every figure
// here is invented; none of it is real. The real calculation of record lives in
// the unit-tested API (packages/api/src/mortgage-math.ts); this compact copy
// only needs to make the page interactive without a database.
import type {
  MortgageInput,
  MortgagePrefill,
  MortgageResult,
  MortgageRun,
  PaymentFrequency,
  ScheduleEntry,
} from "./mortgage-types";

function periodsPerYear(freq: PaymentFrequency): number {
  if (freq === "monthly") return 12;
  if (freq === "semi_monthly") return 24;
  if (freq === "bi_weekly" || freq === "accelerated_bi_weekly") return 26;
  return 52;
}

function periodicRate(annualPercent: number, compounding: string, freq: PaymentFrequency): number {
  const annual = annualPercent / 100;
  if (annual === 0) return 0;
  const c = compounding === "monthly" ? 12 : 2;
  return Math.pow(1 + annual / c, c / periodsPerYear(freq)) - 1;
}

function amortizingPaymentCents(principal: number, i: number, n: number): number {
  if (n <= 0) return principal;
  if (i === 0) return Math.round(principal / n);
  return Math.round((principal * i) / (1 - Math.pow(1 + i, -n)));
}

function regularPaymentCents(monthly: number, freq: PaymentFrequency): number {
  switch (freq) {
    case "monthly":
      return monthly;
    case "semi_monthly":
      return Math.round((monthly * 12) / 24);
    case "bi_weekly":
      return Math.round((monthly * 12) / 26);
    case "weekly":
      return Math.round((monthly * 12) / 52);
    case "accelerated_bi_weekly":
      return Math.round(monthly / 2);
    case "accelerated_weekly":
      return Math.round(monthly / 4);
  }
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}
function paymentDate(start: string, index: number, freq: PaymentFrequency): string {
  if (freq === "monthly") return addMonths(start, index);
  if (freq === "semi_monthly") return addDays(start, index * 15);
  if (freq === "bi_weekly" || freq === "accelerated_bi_weekly") return addDays(start, index * 14);
  return addDays(start, index * 7);
}

function simulate(input: MortgageInput, withPrepayments: boolean): MortgageRun {
  const freq = input.paymentFrequency;
  const p = periodsPerYear(freq);
  const compounding = input.rateType === "fixed" ? "semi_annual" : input.compounding;
  const months = Math.round(input.amortizationYears * 12 + input.amortizationMonths);
  const monthly = amortizingPaymentCents(
    input.principalCents,
    periodicRate(input.annualRatePercent, compounding, "monthly"),
    months,
  );
  const regular = regularPaymentCents(monthly, freq);
  let payment = regular;
  const pre = withPrepayments ? input.prepayments : undefined;
  if (pre?.paymentIncrease) {
    payment +=
      pre.paymentIncrease.type === "amount"
        ? pre.paymentIncrease.value
        : Math.round((payment * pre.paymentIncrease.value) / 100);
  }
  const extra = pre?.extraPerPaymentCents ?? 0;
  const i = periodicRate(input.annualRatePercent, compounding, freq);
  const termMonths = Math.round(input.termYears * 12);

  let balance = input.principalCents;
  const schedule: ScheduleEntry[] = [];
  let totalPaid = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalPrepayment = 0;
  let balanceAtEndOfTerm = balance;
  let interestToEndOfTerm = 0;
  let payoffMonths = 0;
  let payoffDate = input.startDate;
  const maxPeriods = Math.ceil((months / 12) * p) + p + 5;
  const annualLumpYears = new Set<string>();

  for (let index = 1; index <= maxPeriods && balance > 0; index++) {
    const date = paymentDate(input.startDate, index, freq);
    const interest = Math.round(balance * i);
    let principal = payment - interest;
    let prepay = extra;
    if (pre?.annualLumpSum && Number(date.slice(5, 7)) === pre.annualLumpSum.month) {
      const year = date.slice(0, 4);
      if (!annualLumpYears.has(year)) {
        prepay += pre.annualLumpSum.amountCents;
        annualLumpYears.add(year);
      }
    }
    for (const l of pre?.oneOffLumpSums ?? []) {
      if (date >= l.date && !schedule.some((e) => e.date >= l.date)) prepay += l.amountCents;
    }

    let applied = principal + prepay;
    let pay = payment;
    if (applied >= balance) {
      if (prepay >= balance) {
        prepay = balance;
        principal = 0;
        pay = interest;
      } else {
        principal = balance - prepay;
        pay = principal + interest;
      }
      applied = principal + prepay;
    }
    balance -= applied;
    totalPaid += pay + prepay;
    totalInterest += interest;
    totalPrincipal += principal;
    totalPrepayment += prepay;
    schedule.push({
      index,
      date,
      paymentCents: pay,
      interestCents: interest,
      principalCents: principal,
      prepaymentCents: prepay,
      balanceCents: balance,
      annualRatePercent: input.annualRatePercent,
    });
    payoffDate = date;
    payoffMonths = Math.round((index / p) * 12);
    if (payoffMonths <= termMonths) {
      balanceAtEndOfTerm = balance;
      interestToEndOfTerm = totalInterest;
    }
  }
  if (balance <= 0 && payoffMonths <= termMonths) {
    balanceAtEndOfTerm = 0;
    interestToEndOfTerm = totalInterest;
  }

  return {
    regularPaymentCents: regular,
    paymentFrequency: freq,
    periodsPerYear: p,
    numberOfPayments: schedule.length,
    totalPaidCents: totalPaid,
    totalInterestCents: totalInterest,
    totalPrincipalCents: totalPrincipal,
    totalPrepaymentCents: totalPrepayment,
    payoffDate,
    payoffMonths,
    balanceAtEndOfTermCents: balanceAtEndOfTerm,
    interestToEndOfTermCents: interestToEndOfTerm,
    amortizationExceeded: false,
    schedule,
  };
}

export function mockCalculate(input: MortgageInput): MortgageResult {
  const baseline = simulate(input, false);
  const hasPrepay =
    !!input.prepayments &&
    ((input.prepayments.extraPerPaymentCents ?? 0) > 0 ||
      !!input.prepayments.paymentIncrease ||
      !!input.prepayments.annualLumpSum ||
      (input.prepayments.oneOffLumpSums?.length ?? 0) > 0);
  const withPrepayments = hasPrepay ? simulate(input, true) : null;
  return {
    baseline,
    withPrepayments,
    comparison: withPrepayments
      ? {
          interestSavedCents: baseline.totalInterestCents - withPrepayments.totalInterestCents,
          monthsSaved: baseline.payoffMonths - withPrepayments.payoffMonths,
          newPayoffDate: withPrepayments.payoffDate,
        }
      : null,
    privilegeWarnings: [],
  };
}

// A synthetic 'use my mortgage' prefill. Invented figures for a fictional
// household; never any real balance, rate or payment.
export const mockPrefill: MortgagePrefill = {
  available: true,
  accountId: 42,
  accountLabel: "Demo Bank Mortgage ····4321",
  remainingBalanceCents: 41_250_000,
  annualRatePercent: 4.79,
  paymentAmountCents: 236500,
  statementDate: "2026-03-31",
};

export const mockDefaultInput: MortgageInput = {
  principalCents: 45_000_000,
  annualRatePercent: 5,
  rateType: "fixed",
  compounding: "semi_annual",
  amortizationYears: 25,
  amortizationMonths: 0,
  paymentFrequency: "monthly",
  termYears: 5,
  startDate: "2026-01-01",
  rateChangeMode: "recalculate",
};

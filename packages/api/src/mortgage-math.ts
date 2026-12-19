// Canadian mortgage calculator maths (Track 2). Pure, dependency-free and
// unit-tested against known reference values. Everything the UI shows is driven
// from here via the /mortgage route.
//
// Money is integer cents everywhere. Payments are computed in dollars and
// rounded to the cent once; the amortization schedule then carries the balance
// as integer cents and derives each period's interest as
// round(balanceCents * periodicRate), so principal = payment - interest is exact
// and the displayed cents never drift.
//
// Canadian rule: a FIXED-rate mortgage's quoted annual rate is compounded
// SEMI-ANNUALLY, not in advance. The per-payment periodic rate is therefore
// derived from a semi-annual compounding base, not from nominal/annual-÷-12.
// Variable-rate mortgages let the caller pick the compounding (default
// semi-annual; lenders vary).

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
export type PaymentFrequency =
  | "monthly"
  | "semi_monthly"
  | "bi_weekly"
  | "accelerated_bi_weekly"
  | "weekly"
  | "accelerated_weekly";

export type RateType = "fixed" | "variable";

// How a fixed/variable rate is compounded. Fixed is always semi-annual (the
// Canadian rule); variable defaults to semi-annual but may be monthly.
export type Compounding = "semi_annual" | "monthly";

// When a variable rate changes, either recompute the payment so the mortgage
// stays on its original amortization, or hold the payment and let the
// amortization stretch (or shorten).
export type RateChangeMode = "recalculate" | "hold";

export interface RateStep {
  // 1-based year of the amortization from which this rate applies.
  fromYear: number;
  annualRatePercent: number;
}

export interface PaymentIncrease {
  type: "amount" | "percent";
  // Dollars in cents for "amount"; whole percent (e.g. 10 for 10%) for "percent".
  value: number;
}

export interface AnnualLumpSum {
  amountCents: number;
  // Calendar month (1-12) the annual lump sum lands in.
  month: number;
}

export interface OneOffLumpSum {
  // ISO date (YYYY-MM-DD); applied at the first scheduled payment on/after it.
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
  // Max prepayment per calendar year as a percent of the original principal.
  annualPrepaymentPercent?: number;
  // Max allowed regular-payment increase, as a percent of the base payment.
  paymentIncreasePercent?: number;
  // The principal the annual-prepayment limit is a percent of (defaults to the
  // scenario principal when omitted).
  originalPrincipalCents?: number;
}

export interface MortgageInput {
  principalCents: number;
  annualRatePercent: number;
  rateType: RateType;
  compounding: Compounding;
  amortizationYears: number;
  amortizationMonths: number; // 0-11, added to the years
  paymentFrequency: PaymentFrequency;
  termYears: number;
  startDate: string; // ISO YYYY-MM-DD
  rateSchedule?: RateStep[]; // variable-rate scenario; overrides annualRatePercent per year
  rateChangeMode?: RateChangeMode; // default "recalculate"
  prepayments?: Prepayments;
  privilegeLimits?: PrivilegeLimits;
}

export interface ScheduleEntry {
  index: number; // 1-based payment number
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
  regularPaymentCents: number; // the base scheduled payment per period
  paymentFrequency: PaymentFrequency;
  periodsPerYear: number;
  numberOfPayments: number;
  totalPaidCents: number;
  totalInterestCents: number;
  totalPrincipalCents: number;
  totalPrepaymentCents: number;
  payoffDate: string;
  payoffMonths: number; // months from start to payoff
  balanceAtEndOfTermCents: number;
  interestToEndOfTermCents: number;
  amortizationExceeded: boolean; // payment never covered interest (hold mode)
  schedule: ScheduleEntry[];
}

export interface MortgageResult {
  baseline: MortgageRun;
  withPrepayments: MortgageRun | null;
  // Present only when prepayments were supplied.
  comparison: {
    interestSavedCents: number;
    monthsSaved: number;
    newPayoffDate: string;
  } | null;
  privilegeWarnings: PrivilegeWarning[];
}

// ---------------------------------------------------------------------------
// Rate maths
// ---------------------------------------------------------------------------
export function periodsPerYear(freq: PaymentFrequency): number {
  switch (freq) {
    case "monthly":
      return 12;
    case "semi_monthly":
      return 24;
    case "bi_weekly":
    case "accelerated_bi_weekly":
      return 26;
    case "weekly":
    case "accelerated_weekly":
      return 52;
  }
}

/**
 * The per-payment periodic interest rate for a given annual rate (percent),
 * compounding and payment frequency. For semi-annual compounding (the Canadian
 * fixed-rate rule) the half-yearly base is (1 + annual/2); the rate is then
 * converted to the payment frequency: (1 + annual/2)^(2/p) - 1.
 */
export function periodicRate(
  annualRatePercent: number,
  compounding: Compounding,
  freq: PaymentFrequency,
): number {
  const annual = annualRatePercent / 100;
  if (annual === 0) return 0;
  const c = compounding === "semi_annual" ? 2 : 12;
  const p = periodsPerYear(freq);
  return Math.pow(1 + annual / c, c / p) - 1;
}

/**
 * The amortizing payment (in cents, rounded) for a principal over `n` periods
 * at periodic rate `i`. With a zero rate it is a straight principal ÷ n.
 */
export function amortizingPaymentCents(principalCents: number, i: number, n: number): number {
  if (n <= 0) return principalCents;
  if (i === 0) return Math.round(principalCents / n);
  const payment = (principalCents * i) / (1 - Math.pow(1 + i, -n));
  return Math.round(payment);
}

/** Total amortization expressed in whole months. */
export function amortizationMonths(input: MortgageInput): number {
  return Math.round(input.amortizationYears * 12 + input.amortizationMonths);
}

/**
 * The regular monthly payment (cents) the Canadian frequency conventions are
 * derived from: amortize the principal at the MONTHLY periodic rate over the
 * amortization in months.
 */
export function monthlyPaymentCents(input: MortgageInput): number {
  const i = periodicRate(input.annualRatePercent, input.compounding, "monthly");
  return amortizingPaymentCents(input.principalCents, i, amortizationMonths(input));
}

/**
 * The regular payment per period for a frequency, derived from the monthly
 * payment the way Canadian lenders quote them:
 *  - monthly            = M
 *  - semi-monthly       = M × 12/24  (= M/2)
 *  - bi-weekly          = M × 12/26
 *  - weekly             = M × 12/52
 *  - accelerated bi-weekly = M / 2   (26×/yr → ~13 monthly payments a year)
 *  - accelerated weekly    = M / 4   (52×/yr → ~13 monthly payments a year)
 */
export function regularPaymentCents(monthlyCents: number, freq: PaymentFrequency): number {
  switch (freq) {
    case "monthly":
      return monthlyCents;
    case "semi_monthly":
      return Math.round((monthlyCents * 12) / 24);
    case "bi_weekly":
      return Math.round((monthlyCents * 12) / 26);
    case "weekly":
      return Math.round((monthlyCents * 12) / 52);
    case "accelerated_bi_weekly":
      return Math.round(monthlyCents / 2);
    case "accelerated_weekly":
      return Math.round(monthlyCents / 4);
  }
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  // Guard month-end roll-over (e.g. Jan 31 + 1 month).
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The date of payment number `index` (1-based) for a frequency. */
function paymentDate(startDate: string, index: number, freq: PaymentFrequency): string {
  switch (freq) {
    case "monthly":
      return addMonths(startDate, index);
    case "semi_monthly":
      // Two payments a calendar month: roughly on the 1st and the 15th.
      return index % 2 === 1
        ? addDays(addMonths(startDate, (index - 1) / 2), 0)
        : addDays(addMonths(startDate, index / 2 - 1), 15);
    case "bi_weekly":
    case "accelerated_bi_weekly":
      return addDays(startDate, index * 14);
    case "weekly":
    case "accelerated_weekly":
      return addDays(startDate, index * 7);
  }
}

function monthsBetween(startDate: string, endDate: string): number {
  const a = new Date(`${startDate}T00:00:00Z`);
  const b = new Date(`${endDate}T00:00:00Z`);
  return (
    (b.getUTCFullYear() - a.getUTCFullYear()) * 12 +
    (b.getUTCMonth() - a.getUTCMonth()) +
    (b.getUTCDate() >= a.getUTCDate() ? 0 : -1)
  );
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------
/** The annual rate (percent) applicable in a given 1-based amortization year. */
function rateForYear(input: MortgageInput, year: number): number {
  const steps = input.rateSchedule;
  if (!steps || steps.length === 0) return input.annualRatePercent;
  const sorted = [...steps].sort((a, b) => a.fromYear - b.fromYear);
  let rate = input.annualRatePercent;
  for (const step of sorted) {
    if (step.fromYear <= year) rate = step.annualRatePercent;
    else break;
  }
  return rate;
}

/**
 * Run the full amortization for a scenario, optionally applying prepayments.
 * Returns the schedule plus the headline totals, payoff date and the balance
 * (and interest) at the end of the mortgage term.
 */
export function simulate(input: MortgageInput, withPrepayments: boolean): MortgageRun {
  const freq = input.paymentFrequency;
  const p = periodsPerYear(freq);
  const compounding = input.rateType === "fixed" ? "semi_annual" : input.compounding;
  const rateMode: RateChangeMode = input.rateChangeMode ?? "recalculate";
  const totalMonths = amortizationMonths(input);

  // Base payment from the initial rate.
  const baseMonthly = monthlyPaymentCents(input);
  let regular = regularPaymentCents(baseMonthly, freq);
  const regularPaymentCentsValue = regular;

  // Payment increase (a one-time step up of the regular payment).
  const pre = withPrepayments ? input.prepayments : undefined;
  if (pre?.paymentIncrease) {
    if (pre.paymentIncrease.type === "amount") regular += pre.paymentIncrease.value;
    else regular += Math.round((regular * pre.paymentIncrease.value) / 100);
  }
  const extraPerPayment = pre?.extraPerPaymentCents ?? 0;

  const termMonths = Math.round(input.termYears * 12);
  // Hard cap so a hold-mode negative amortization can't loop forever.
  const maxPeriods = Math.ceil((totalMonths / 12) * p) * 3 + p * 5;

  let balance = input.principalCents;
  let currentRate = rateForYear(input, 1);
  let currentYear = 1;
  const schedule: ScheduleEntry[] = [];
  let totalPaid = 0;
  let totalInterest = 0;
  let totalPrincipal = 0;
  let totalPrepayment = 0;
  let balanceAtEndOfTerm = balance;
  let interestToEndOfTerm = 0;
  let payoffDate = input.startDate;
  let payoffMonths = 0;
  let amortizationExceeded = false;

  const oneOffs = (pre?.oneOffLumpSums ?? []).map((l) => ({ ...l, applied: false }));
  // Calendar years the annual lump sum has already landed in, so it is applied
  // exactly once per year independently of any other prepayment that year.
  const annualLumpYears = new Set<string>();

  for (let index = 1; index <= maxPeriods && balance > 0; index++) {
    const date = paymentDate(input.startDate, index, freq);
    const year = Math.floor((index - 1) / p) + 1;

    // A new amortization year may bring a new variable rate.
    if (year !== currentYear) {
      currentYear = year;
      const newRate = rateForYear(input, year);
      if (newRate !== currentRate) {
        currentRate = newRate;
        if (rateMode === "recalculate") {
          const monthsElapsed = Math.round(((index - 1) / p) * 12);
          const remMonths = Math.max(1, totalMonths - monthsElapsed);
          const iMonthly = periodicRate(currentRate, compounding, "monthly");
          const reMonthly = amortizingPaymentCents(balance, iMonthly, remMonths);
          regular = regularPaymentCents(reMonthly, freq);
          if (pre?.paymentIncrease) {
            if (pre.paymentIncrease.type === "amount") regular += pre.paymentIncrease.value;
            else regular += Math.round((regular * pre.paymentIncrease.value) / 100);
          }
        }
      }
    }

    const i = periodicRate(currentRate, compounding, freq);
    const interest = Math.round(balance * i);

    // In hold mode a rate rise can push interest above the payment; flag it and
    // stop rather than amortize negatively forever.
    if (regular + extraPerPayment <= interest && balance + interest > regular + extraPerPayment) {
      amortizationExceeded = true;
      break;
    }

    let payment = regular;
    let principal = payment - interest;
    let prepay = extraPerPayment;

    // Lump sums applied to principal this period.
    if (pre?.annualLumpSum) {
      const year = date.slice(0, 4);
      const month = Number(date.slice(5, 7));
      // One hit per calendar year, at the first payment in the chosen month.
      if (month === pre.annualLumpSum.month && !annualLumpYears.has(year)) {
        prepay += pre.annualLumpSum.amountCents;
        annualLumpYears.add(year);
      }
    }
    for (const l of oneOffs) {
      if (!l.applied && date >= l.date) {
        prepay += l.amountCents;
        l.applied = true;
      }
    }

    // Final payment: never overpay the balance.
    let principalApplied = principal + prepay;
    if (principalApplied >= balance) {
      principalApplied = balance;
      // Shrink the components to exactly clear the balance.
      if (prepay >= balance) {
        prepay = balance;
        principal = 0;
        payment = interest; // only interest is actually due as the scheduled part
      } else {
        principal = balance - prepay;
        payment = principal + interest;
      }
    }

    balance -= principalApplied;
    const paidThisPeriod = payment + prepay;
    totalPaid += paidThisPeriod;
    totalInterest += interest;
    totalPrincipal += principal;
    totalPrepayment += prepay;

    schedule.push({
      index,
      date,
      paymentCents: payment,
      interestCents: interest,
      principalCents: principal,
      prepaymentCents: prepay,
      balanceCents: balance,
      annualRatePercent: currentRate,
    });

    payoffDate = date;
    payoffMonths = monthsBetween(input.startDate, date);

    if (monthsBetween(input.startDate, date) <= termMonths) {
      balanceAtEndOfTerm = balance;
      interestToEndOfTerm = totalInterest;
    }
  }

  // If the mortgage is paid off before the term ends, the end-of-term balance is
  // zero and interest-to-term is the full interest paid.
  if (balance <= 0 && payoffMonths <= termMonths) {
    balanceAtEndOfTerm = 0;
    interestToEndOfTerm = totalInterest;
  }

  return {
    regularPaymentCents: regularPaymentCentsValue,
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
    amortizationExceeded,
    schedule,
  };
}

// ---------------------------------------------------------------------------
// Privilege limits
// ---------------------------------------------------------------------------
function checkPrivilege(input: MortgageInput, run: MortgageRun): PrivilegeWarning[] {
  const limits = input.privilegeLimits;
  const pre = input.prepayments;
  if (!limits || !pre) return [];
  const warnings: PrivilegeWarning[] = [];

  // Annual prepayment cap: total of every extra-to-principal dollar per calendar
  // year against a percent of the original principal.
  if (limits.annualPrepaymentPercent && limits.annualPrepaymentPercent > 0) {
    const base = limits.originalPrincipalCents ?? input.principalCents;
    const cap = Math.round((base * limits.annualPrepaymentPercent) / 100);
    const byYear = new Map<string, number>();
    for (const e of run.schedule) {
      if (e.prepaymentCents > 0) {
        const y = e.date.slice(0, 4);
        byYear.set(y, (byYear.get(y) ?? 0) + e.prepaymentCents);
      }
    }
    for (const [year, total] of [...byYear.entries()].sort()) {
      if (total > cap) {
        warnings.push({
          kind: "annual_prepayment",
          message: `${year}: prepayments total exceed the ${limits.annualPrepaymentPercent}% annual privilege (cap applies).`,
        });
      }
    }
  }

  // Payment-increase cap.
  if (limits.paymentIncreasePercent && limits.paymentIncreasePercent > 0 && pre.paymentIncrease) {
    let increasePercent: number;
    if (pre.paymentIncrease.type === "percent") increasePercent = pre.paymentIncrease.value;
    else
      increasePercent =
        run.regularPaymentCents > 0
          ? (pre.paymentIncrease.value / run.regularPaymentCents) * 100
          : 0;
    if (increasePercent > limits.paymentIncreasePercent + 1e-9) {
      warnings.push({
        kind: "payment_increase",
        message: `Payment increase of ${increasePercent.toFixed(1)}% exceeds the ${limits.paymentIncreasePercent}% privilege.`,
      });
    }
  }

  return warnings;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------
export function computeMortgage(input: MortgageInput): MortgageResult {
  const baseline = simulate(input, false);
  const hasPrepayments =
    !!input.prepayments &&
    ((input.prepayments.extraPerPaymentCents ?? 0) > 0 ||
      !!input.prepayments.paymentIncrease ||
      !!input.prepayments.annualLumpSum ||
      (input.prepayments.oneOffLumpSums?.length ?? 0) > 0);

  const withPrepayments = hasPrepayments ? simulate(input, true) : null;
  const comparison = withPrepayments
    ? {
        interestSavedCents: baseline.totalInterestCents - withPrepayments.totalInterestCents,
        monthsSaved: baseline.payoffMonths - withPrepayments.payoffMonths,
        newPayoffDate: withPrepayments.payoffDate,
      }
    : null;

  const privilegeWarnings = withPrepayments ? checkPrivilege(input, withPrepayments) : [];

  return { baseline, withPrepayments, comparison, privilegeWarnings };
}

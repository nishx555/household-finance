// Savings-goal projection maths. Pure, decimal-safe and exported for unit
// tests. Money is integer cents throughout; the expected annual return is an
// integer number of basis points (e.g. 525 = 5.25%). The monthly projection
// compounds month by month on the integer-cents balance, rounding growth to a
// whole cent each month, so displayed cents never drift.
//
// Two solve modes:
//   - "target_date":  given a target date, solve the required monthly contribution.
//   - "contribution": given a monthly contribution, solve the months/years and
//                     the projected completion date.
//
// Contributions are modelled as an ordinary annuity (deposited at the end of
// each month, so a month's contribution earns no growth in the month it lands);
// growth in a month is earned on that month's starting balance.

export type SavingsGoalMode = "target_date" | "contribution";

export type ProjectionStatus = "reached" | "feasible" | "invalid" | "impossible";

export interface GoalMathInput {
  targetAmountCents: number;
  currentAmountCents: number;
  /** Integer basis points; 0 = no growth. */
  expectedReturnBps: number;
  /** "YYYY-MM"; the first contribution month. */
  startMonth: string;
  mode: SavingsGoalMode;
  /** "YYYY-MM-DD"; required for mode = "target_date". */
  targetDate?: string | null;
  /** Integer cents; required for mode = "contribution". */
  monthlyContributionCents?: number | null;
}

export interface ProjectionRow {
  /** 1-based contribution month number. */
  index: number;
  /** "YYYY-MM" of this contribution. */
  month: string;
  startingBalanceCents: number;
  contributionCents: number;
  growthCents: number;
  endingBalanceCents: number;
  cumulativeContributionCents: number;
  cumulativeGrowthCents: number;
}

export interface Projection {
  mode: SavingsGoalMode;
  status: ProjectionStatus;
  targetAmountCents: number;
  currentAmountCents: number;
  expectedReturnBps: number;
  startMonth: string;
  /** Solved (target_date) or echoed (contribution) monthly contribution. */
  monthlyContributionCents: number | null;
  /** Number of contribution months to reach the goal; null when invalid/impossible. */
  monthsToGoal: number | null;
  /** "YYYY-MM" the goal is reached; null when invalid/impossible. */
  completionMonth: string | null;
  totalContributionCents: number;
  totalGrowthCents: number;
  finalBalanceCents: number;
  rows: ProjectionRow[];
}

// Simulating more than this many months (100 years) is treated as "never".
const MAX_MONTHS = 1200;

/** Monthly rate as a plain number from integer basis points. */
export function monthlyRate(expectedReturnBps: number): number {
  return expectedReturnBps / 10000 / 12;
}

/** Parse "YYYY-MM" into a month index (year*12 + monthIndex0). */
function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return (y ?? 0) * 12 + ((m ?? 1) - 1);
}

/** "YYYY-MM" plus n whole months. */
export function addMonths(ym: string, n: number): string {
  const total = monthIndex(ym) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

/** Whole months from month `a` to month `b` ("YYYY-MM"); negative if b precedes a. */
export function monthsBetween(a: string, b: string): number {
  return monthIndex(b) - monthIndex(a);
}

/**
 * Required end-of-month contribution to reach `target` from `current` over `n`
 * months at monthly rate `i`. Rounded up to the whole cent so the simulated
 * balance reaches (or just clears) the target. Returns 0 when growth alone
 * already gets there.
 */
export function solveContribution(current: number, target: number, n: number, i: number): number {
  if (n <= 0) return 0;
  const needed = target - current;
  if (needed <= 0) return 0;
  if (i === 0) return Math.max(0, Math.ceil(needed / n));
  const g = Math.pow(1 + i, n);
  const c = ((target - current * g) * i) / (g - 1);
  return c <= 0 ? 0 : Math.ceil(c);
}

/**
 * Smallest number of end-of-month contributions of `c` that take `current` to
 * `target` at monthly rate `i`, by month-by-month integer-cents simulation.
 * Returns 0 when already reached and null when it never reaches (within the cap).
 */
export function solveMonths(current: number, target: number, c: number, i: number): number | null {
  if (current >= target) return 0;
  let balance = current;
  for (let k = 1; k <= MAX_MONTHS; k++) {
    const growth = i === 0 ? 0 : Math.round(balance * i);
    balance = balance + growth + c;
    if (balance >= target) return k;
  }
  return null;
}

/** Build the month-by-month table by integer-cents simulation. */
function simulate(current: number, c: number, i: number, months: number, startMonth: string) {
  const rows: ProjectionRow[] = [];
  let balance = current;
  let cumulativeContribution = 0;
  let cumulativeGrowth = 0;
  for (let k = 1; k <= months; k++) {
    const startingBalanceCents = balance;
    const growthCents = i === 0 ? 0 : Math.round(balance * i);
    const contributionCents = c;
    const endingBalanceCents = startingBalanceCents + growthCents + contributionCents;
    cumulativeContribution += contributionCents;
    cumulativeGrowth += growthCents;
    balance = endingBalanceCents;
    rows.push({
      index: k,
      month: addMonths(startMonth, k - 1),
      startingBalanceCents,
      contributionCents,
      growthCents,
      endingBalanceCents,
      cumulativeContributionCents: cumulativeContribution,
      cumulativeGrowthCents: cumulativeGrowth,
    });
  }
  return {
    rows,
    totalContributionCents: cumulativeContribution,
    totalGrowthCents: cumulativeGrowth,
    finalBalanceCents: balance,
  };
}

/** Solve and project a savings goal. */
export function computeProjection(input: GoalMathInput): Projection {
  const {
    targetAmountCents: target,
    currentAmountCents: current,
    expectedReturnBps,
    startMonth,
    mode,
  } = input;
  const i = monthlyRate(expectedReturnBps);

  const base = {
    mode,
    targetAmountCents: target,
    currentAmountCents: current,
    expectedReturnBps,
    startMonth,
  };
  const empty = {
    totalContributionCents: 0,
    totalGrowthCents: 0,
    finalBalanceCents: current,
    rows: [] as ProjectionRow[],
  };

  // Already reached: no contributions and no time needed, whichever the mode.
  if (current >= target) {
    return {
      ...base,
      ...empty,
      status: "reached",
      monthlyContributionCents: mode === "contribution" ? (input.monthlyContributionCents ?? 0) : 0,
      monthsToGoal: 0,
      completionMonth: startMonth,
    };
  }

  if (mode === "target_date") {
    const targetMonth = (input.targetDate ?? "").slice(0, 7);
    const span = targetMonth ? monthsBetween(startMonth, targetMonth) : -1;
    // Target date must be in the start month or later.
    if (!targetMonth || span < 0) {
      return {
        ...base,
        ...empty,
        status: "invalid",
        monthlyContributionCents: null,
        monthsToGoal: null,
        completionMonth: null,
      };
    }
    const months = span + 1; // inclusive of both the start and target month
    const c = solveContribution(current, target, months, i);
    const sim = simulate(current, c, i, months, startMonth);
    return {
      ...base,
      status: "feasible",
      monthlyContributionCents: c,
      monthsToGoal: months,
      completionMonth: addMonths(startMonth, months - 1),
      ...sim,
    };
  }

  // mode === "contribution"
  const c = input.monthlyContributionCents ?? 0;
  const months = solveMonths(current, target, c, i);
  if (months === null) {
    return {
      ...base,
      ...empty,
      status: "impossible",
      monthlyContributionCents: c,
      monthsToGoal: null,
      completionMonth: null,
    };
  }
  const sim = simulate(current, c, i, months, startMonth);
  return {
    ...base,
    status: "feasible",
    monthlyContributionCents: c,
    monthsToGoal: months,
    completionMonth: addMonths(startMonth, months - 1),
    ...sim,
  };
}

/**
 * On-track / behind assessment for a goal that is being tracked against actual
 * balances. Compares the actual current balance to the balance the plan expects
 * by `nowMonth`. Returns null when there is nothing to compare yet (plan not
 * started, no projection, or no elapsed month).
 */
export function trackingStatus(
  projection: Projection,
  actualCurrentCents: number,
  nowMonth: string,
): "on_track" | "behind" | null {
  if (projection.status === "reached")
    return actualCurrentCents >= projection.targetAmountCents ? "on_track" : "behind";
  if (projection.rows.length === 0) return null;
  const elapsed = monthsBetween(projection.startMonth, nowMonth);
  if (elapsed <= 0) return null;
  const idx = Math.min(elapsed, projection.rows.length) - 1;
  const plannedByNow = projection.rows[idx]!.endingBalanceCents;
  return actualCurrentCents >= plannedByNow ? "on_track" : "behind";
}

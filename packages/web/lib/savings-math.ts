// Savings-goal projection maths for the Savings page. This mirrors the
// canonical, unit-tested implementation in the API
// (packages/api/src/savings-math.ts) so the live calculator and mock mode
// (NEXT_PUBLIC_USE_MOCK=1) can project without a round-trip, and so the figures
// match the API exactly. Money is integer cents; the expected annual return is
// integer basis points. The monthly projection compounds month by month on the
// integer-cents balance, rounding growth to a whole cent each month, so
// displayed cents never drift. Contributions are an ordinary annuity (deposited
// at month end, earning no growth in the month they land).

export type SavingsGoalMode = "target_date" | "contribution";

export type ProjectionStatus = "reached" | "feasible" | "invalid" | "impossible";

export interface GoalMathInput {
  targetAmountCents: number;
  currentAmountCents: number;
  expectedReturnBps: number;
  startMonth: string;
  mode: SavingsGoalMode;
  targetDate?: string | null;
  monthlyContributionCents?: number | null;
}

export interface ProjectionRow {
  index: number;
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
  monthlyContributionCents: number | null;
  monthsToGoal: number | null;
  completionMonth: string | null;
  totalContributionCents: number;
  totalGrowthCents: number;
  finalBalanceCents: number;
  rows: ProjectionRow[];
}

const MAX_MONTHS = 1200;

export function monthlyRate(expectedReturnBps: number): number {
  return expectedReturnBps / 10000 / 12;
}

function monthIndex(ym: string): number {
  const [y, m] = ym.split("-").map(Number);
  return (y ?? 0) * 12 + ((m ?? 1) - 1);
}

export function addMonths(ym: string, n: number): string {
  const total = monthIndex(ym) + n;
  const y = Math.floor(total / 12);
  const m = total - y * 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}

export function monthsBetween(a: string, b: string): number {
  return monthIndex(b) - monthIndex(a);
}

export function solveContribution(current: number, target: number, n: number, i: number): number {
  if (n <= 0) return 0;
  const needed = target - current;
  if (needed <= 0) return 0;
  if (i === 0) return Math.max(0, Math.ceil(needed / n));
  const g = Math.pow(1 + i, n);
  const c = ((target - current * g) * i) / (g - 1);
  return c <= 0 ? 0 : Math.ceil(c);
}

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
    const months = span + 1;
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

export function trackingStatus(
  projection: Projection,
  actualCurrentCents: number,
  nowMonth: string,
): "on_track" | "behind" | null {
  if (projection.status === "reached") {
    return actualCurrentCents >= projection.targetAmountCents ? "on_track" : "behind";
  }
  if (projection.rows.length === 0) return null;
  const elapsed = monthsBetween(projection.startMonth, nowMonth);
  if (elapsed <= 0) return null;
  const idx = Math.min(elapsed, projection.rows.length) - 1;
  const plannedByNow = projection.rows[idx]!.endingBalanceCents;
  return actualCurrentCents >= plannedByNow ? "on_track" : "behind";
}

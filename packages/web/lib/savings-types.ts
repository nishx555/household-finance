// Types for the Savings goals page (/savings). These mirror the savings route
// Zod schemas in packages/api (src/savings-schemas.ts). Kept separate from the
// shared lib/types.ts so the feature stays self-contained. The projection shape
// is re-exported from lib/savings-math.ts, which the page uses directly for the
// live calculator.
import type { Projection, SavingsGoalMode } from "./savings-math";

export type { Projection, ProjectionRow, SavingsGoalMode } from "./savings-math";

export type TrackingStatus = "on_track" | "behind";

export interface LinkedAccount {
  id: number;
  label: string;
  type: string;
  balanceCadCents: number | null;
  asOf: string | null;
}

export interface SavingsGoal {
  id: number;
  name: string;
  targetAmountCents: number;
  currentAmountCents: number;
  resolvedCurrentCents: number;
  linkedFromAccounts: boolean;
  mode: SavingsGoalMode;
  targetDate: string | null;
  monthlyContributionCents: number | null;
  expectedReturnBps: number;
  startMonth: string;
  currency: string;
  accountIds: number[];
  linkedAccounts: LinkedAccount[];
  projection: Projection;
  trackingStatus: TrackingStatus | null;
}

export interface SavingsGoalsResponse {
  goals: SavingsGoal[];
  accounts: LinkedAccount[];
}

// Create / edit payload. In target_date mode a targetDate is required; in
// contribution mode a monthlyContributionCents is required.
export interface GoalInput {
  name: string;
  targetAmountCents: number;
  currentAmountCents: number;
  mode: SavingsGoalMode;
  targetDate?: string | null;
  monthlyContributionCents?: number | null;
  expectedReturnBps: number;
  startMonth?: string | null;
  currency: string;
  accountIds: number[];
}

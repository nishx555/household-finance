// Types for the Recurring page (/recurring). These mirror the recurring route
// Zod schemas in packages/api (src/recurring-schemas.ts). Kept separate from the
// shared lib/types.ts so the feature stays self-contained. Money is integer
// cents; dates are "YYYY-MM-DD".

export type Cadence = "weekly" | "monthly" | "quarterly" | "yearly";
export type RecurringSource = "transaction" | "bill";
export type RecurringStatus = "active" | "due_soon" | "overdue";
export type UserDecision = "confirmed" | "ignored";

export interface RecurringItem {
  key: string;
  /** Display name: the user's rename when set, else the detected label. */
  name: string;
  label: string;
  source: RecurringSource;
  currency: string;
  category: string | null;
  cadence: Cadence;
  typicalAmountCents: number;
  lastAmountCents: number;
  lastDate: string;
  nextDate: string;
  yearlyCostCents: number;
  occurrenceCount: number;
  /** lastAmount minus the usual amount; signed. */
  priceChangeCents: number;
  priceAlert: boolean;
  status: RecurringStatus;
  /** Whole days to nextDate; negative when overdue. */
  daysUntilNext: number;
  decision: UserDecision | null;
  displayName: string | null;
}

export interface UpcomingCharge {
  key: string;
  name: string;
  nextDate: string;
  amountCents: number;
  currency: string;
  cadence: Cadence;
  status: RecurringStatus;
}

export interface RecurringSummary {
  /** CAD-only cost headline (non-CAD items excluded from the total). */
  monthlyTotalCents: number;
  yearlyTotalCents: number;
  /** All tracked (non-ignored) items. */
  trackedCount: number;
  dueSoonCount: number;
  overdueCount: number;
}

export interface RecurringResponse {
  items: RecurringItem[];
  upcoming: UpcomingCharge[];
  summary: RecurringSummary;
}

// Upsert payload for the user's confirm / ignore / rename decision for one key.
export interface OverrideInput {
  key: string;
  decision?: UserDecision | null;
  displayName?: string | null;
}

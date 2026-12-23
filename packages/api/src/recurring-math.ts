// Recurring-charge / subscription detection. Pure, deterministic and exported
// for unit tests. Given dated charge events grouped by a normalised merchant
// key, it decides whether a group recurs on a regular cadence
// (weekly / monthly / quarterly / yearly) with similar amounts, and derives the
// typical amount, the last and next expected dates, the yearly cost, a
// price-change alert ("up $12 vs usual") and a missed/late status. Money is
// integer cents throughout; dates are "YYYY-MM-DD" handled in UTC so there is no
// timezone drift.

export type Cadence = "weekly" | "monthly" | "quarterly" | "yearly";

export type RecurringSource = "transaction" | "bill";

export type RecurringStatus = "active" | "due_soon" | "overdue";

export interface ChargeEvent {
  /** "YYYY-MM-DD" posting date. */
  date: string;
  /** Positive magnitude in the item's own currency. */
  amountCents: number;
}

export interface RecurringGroupInput {
  key: string;
  label: string;
  source: RecurringSource;
  currency: string;
  category: string | null;
  events: ChargeEvent[];
}

export interface RecurringDetection {
  key: string;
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
  /** lastAmount minus the usual amount (median of prior occurrences); signed. */
  priceChangeCents: number;
  priceAlert: boolean;
  status: RecurringStatus;
  /** Whole days from `asOf` to `nextDate`; negative when the charge is overdue. */
  daysUntilNext: number;
}

interface Band {
  cadence: Cadence;
  minDays: number;
  maxDays: number;
  perYear: number;
  /** Nominal length of one cadence period, in days (for the staleness cutoff). */
  periodDays: number;
  /** Days grace past the expected date before a charge counts as overdue. */
  graceDays: number;
}

// Gap bands (in days) for each cadence. A group's median inter-charge gap must
// fall inside exactly one band for it to be considered recurring.
const BANDS: Band[] = [
  { cadence: "weekly", minDays: 5, maxDays: 10, perYear: 52, periodDays: 7, graceDays: 4 },
  { cadence: "monthly", minDays: 24, maxDays: 38, perYear: 12, periodDays: 30, graceDays: 7 },
  { cadence: "quarterly", minDays: 80, maxDays: 100, perYear: 4, periodDays: 91, graceDays: 20 },
  { cadence: "yearly", minDays: 330, maxDays: 400, perYear: 1, periodDays: 365, graceDays: 45 },
];

const MIN_OCCURRENCES = 3;
// At least this fraction of gaps / amounts must look regular for a match.
const GAP_REGULARITY = 0.5;
const AMOUNT_CONSISTENCY = 0.6;
const DUE_SOON_DAYS = 7;

/** Lower-cased, digit- and punctuation-stripped merchant key for grouping. */
export function normalizeMerchant(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[0-9]+/g, " ")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function median(nums: number[]): number {
  if (nums.length === 0) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Parse "YYYY-MM-DD" to a UTC epoch-day count. */
function toEpochDay(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** `dateIso` advanced by one cadence period, clamping to month end where needed. */
export function addCadence(dateIso: string, cadence: Cadence): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const year = y ?? 1970;
  const month = (m ?? 1) - 1;
  const day = d ?? 1;
  if (cadence === "weekly") {
    return toIso(new Date(Date.UTC(year, month, day + 7)));
  }
  const addMonths = cadence === "monthly" ? 1 : cadence === "quarterly" ? 3 : 12;
  const targetMonthStart = new Date(Date.UTC(year, month + addMonths, 1));
  const daysInTarget = new Date(
    Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTarget);
  return toIso(
    new Date(
      Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth(), clampedDay),
    ),
  );
}

function classifyCadence(medianGapDays: number): Band | null {
  return BANDS.find((b) => medianGapDays >= b.minDays && medianGapDays <= b.maxDays) ?? null;
}

/** Collapse events to one per date (summing the day's amounts), sorted ascending. */
function collapseByDate(events: ChargeEvent[]): ChargeEvent[] {
  const byDate = new Map<string, number>();
  for (const e of events) {
    byDate.set(e.date, (byDate.get(e.date) ?? 0) + Math.abs(e.amountCents));
  }
  return [...byDate.entries()]
    .map(([date, amountCents]) => ({ date, amountCents }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Decide whether one group recurs, and derive its facts. Null when it does not. */
export function detectGroup(
  group: RecurringGroupInput,
  asOfIso: string,
): RecurringDetection | null {
  const events = collapseByDate(group.events);
  if (events.length < MIN_OCCURRENCES) return null;

  const days = events.map((e) => toEpochDay(e.date));
  const gaps: number[] = [];
  for (let i = 1; i < days.length; i++) gaps.push(days[i]! - days[i - 1]!);
  if (gaps.length === 0) return null;

  const medianGap = median(gaps);
  const band = classifyCadence(medianGap);
  if (!band) return null;

  // Enough gaps must sit inside the cadence band (regular, not bursty).
  const regularGaps = gaps.filter((g) => g >= band.minDays && g <= band.maxDays).length;
  if (regularGaps / gaps.length < GAP_REGULARITY) return null;

  const amounts = events.map((e) => e.amountCents);
  const typical = median(amounts);
  if (typical <= 0) return null;

  // Amounts must be similar for a detected subscription, so variable spend at a
  // frequent merchant (e.g. groceries) is not mistaken for a fixed charge. Bills
  // are known recurring by nature and swing seasonally, so they skip this gate.
  if (group.source === "transaction") {
    const amountTol = Math.max(500, Math.round(typical * 0.2));
    const consistent = amounts.filter((a) => Math.abs(a - typical) <= amountTol).length;
    if (consistent / amounts.length < AMOUNT_CONSISTENCY) return null;
  }

  const last = events[events.length - 1]!;
  const prior = amounts.slice(0, -1);
  const usual = prior.length >= 2 ? median(prior) : typical;
  const priceChange = last.amountCents - usual;
  const priceThreshold = Math.max(100, Math.round(usual * 0.05));
  const priceAlert = Math.abs(priceChange) >= priceThreshold;

  const nextDate = addCadence(last.date, band.cadence);
  const daysUntilNext = toEpochDay(nextDate) - toEpochDay(asOfIso);

  // Age out dead subscriptions: once the charge is more than a full cadence
  // period past its grace window (i.e. two consecutive expected charges have
  // been missed), treat it as cancelled and drop it, so a long-stopped
  // subscription does not sit "overdue" forever or linger in the upcoming list.
  if (daysUntilNext < -(band.periodDays + band.graceDays)) return null;

  let status: RecurringStatus;
  if (daysUntilNext < -band.graceDays) status = "overdue";
  else if (daysUntilNext <= DUE_SOON_DAYS) status = "due_soon";
  else status = "active";

  return {
    key: group.key,
    label: group.label,
    source: group.source,
    currency: group.currency,
    category: group.category,
    cadence: band.cadence,
    typicalAmountCents: typical,
    lastAmountCents: last.amountCents,
    lastDate: last.date,
    nextDate,
    yearlyCostCents: typical * band.perYear,
    occurrenceCount: events.length,
    priceChangeCents: priceChange,
    priceAlert,
    status,
    daysUntilNext,
  };
}

/** Detect every recurring group, sorted by the next expected date (soonest first). */
export function detectRecurring(
  groups: RecurringGroupInput[],
  asOfIso: string,
): RecurringDetection[] {
  return groups
    .map((g) => detectGroup(g, asOfIso))
    .filter((d): d is RecurringDetection => d !== null)
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || b.yearlyCostCents - a.yearlyCostCents);
}

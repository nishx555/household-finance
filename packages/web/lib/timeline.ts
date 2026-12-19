// Shared timeline helpers for the Overview and the Accounts charts: grouping a
// month-keyed series into month / quarter / year buckets, applying a range
// preset, and turning a bucket back into a from/to date range for the
// transactions drilldown. Pure functions so pages stay thin.

export type Grouping = "month" | "quarter" | "year";
export type RangePreset = "12m" | "24m" | "all";

/** The bucket a YYYY-MM month falls into for the given grouping. */
export function bucketKey(month: string, grouping: Grouping): string {
  const [year, m] = month.split("-");
  if (grouping === "year") return year!;
  if (grouping === "quarter") return `${year}-Q${Math.floor((Number(m) - 1) / 3) + 1}`;
  return month;
}

/** A short label for a bucket key (e.g. a bar label). */
export function bucketLabel(key: string, grouping: Grouping): string {
  if (grouping === "year") return key;
  if (grouping === "quarter") return key.replace("-", " "); // 2026 Q2
  const [year, m] = key.split("-");
  const date = new Date(Number(year), Number(m) - 1, 1);
  return date.toLocaleDateString("en-CA", { month: "short" });
}

/** A full label including the year (for tooltips). */
export function bucketLabelFull(key: string, grouping: Grouping): string {
  if (grouping === "year") return key;
  if (grouping === "quarter") {
    const [year, q] = key.split("-Q");
    return `Q${q} ${year}`;
  }
  const [year, m] = key.split("-");
  const date = new Date(Number(year), Number(m) - 1, 1);
  return date.toLocaleDateString("en-CA", { month: "short", year: "numeric" });
}

/** The bucket key one year earlier, for the "same period last year" comparison. */
export function keyOneYearEarlier(key: string, grouping: Grouping): string {
  if (grouping === "year") return String(Number(key) - 1);
  if (grouping === "quarter") {
    const [year, q] = key.split("-Q");
    return `${Number(year) - 1}-Q${q}`;
  }
  const [year, m] = key.split("-");
  return `${Number(year) - 1}-${m}`;
}

function lastDay(year: number, month1: number): string {
  const d = new Date(year, month1, 0).getDate(); // month1 is 1-based; day 0 = last of prev
  return String(d).padStart(2, "0");
}

/** Inclusive from/to (YYYY-MM-DD) covered by a bucket, for the drilldown. */
export function bucketDateRange(key: string, grouping: Grouping): { from: string; to: string } {
  if (grouping === "year") {
    return { from: `${key}-01-01`, to: `${key}-12-31` };
  }
  if (grouping === "quarter") {
    const [year, q] = key.split("-Q");
    const startMonth = (Number(q) - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    return {
      from: `${year}-${String(startMonth).padStart(2, "0")}-01`,
      to: `${year}-${String(endMonth).padStart(2, "0")}-${lastDay(Number(year), endMonth)}`,
    };
  }
  const [year, m] = key.split("-");
  return {
    from: `${key}-01`,
    to: `${key}-${lastDay(Number(year), Number(m))}`,
  };
}

/** Keep only the most recent N months of a sorted month list (per preset). */
export function monthsInRange(months: string[], preset: RangePreset): string[] {
  const sorted = [...new Set(months)].sort();
  if (preset === "all" || sorted.length === 0) return sorted;
  const n = preset === "12m" ? 12 : 24;
  return sorted.slice(-n);
}

export interface TimelineBucket<T> {
  key: string;
  label: string;
  /** Inclusive date range for the drilldown. */
  from: string;
  to: string;
  rows: T[];
}

/**
 * Group month-keyed rows into timeline buckets, after trimming to the range
 * preset. Rows keep their original order within a bucket (ascending month).
 */
export function groupByTimeline<T extends { month: string }>(
  rows: T[],
  grouping: Grouping,
  preset: RangePreset,
): TimelineBucket<T>[] {
  const keep = new Set(
    monthsInRange(
      rows.map((r) => r.month),
      preset,
    ),
  );
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    if (!keep.has(row.month)) continue;
    const key = bucketKey(row.month, grouping);
    const list = buckets.get(key);
    if (list) list.push(row);
    else buckets.set(key, [row]);
  }
  return [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([key, list]) => {
      const range = bucketDateRange(key, grouping);
      return { key, label: bucketLabel(key, grouping), from: range.from, to: range.to, rows: list };
    });
}

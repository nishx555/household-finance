"use client";

import type { Grouping, RangePreset } from "@/lib/timeline";
import { cn } from "@/lib/utils";

const GROUPINGS: { value: Grouping; label: string }[] = [
  { value: "month", label: "Month" },
  { value: "quarter", label: "Quarter" },
  { value: "year", label: "Year" },
];

const RANGES: { value: RangePreset; label: string }[] = [
  { value: "12m", label: "12m" },
  { value: "24m", label: "24m" },
  { value: "all", label: "All" },
];

function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div className="flex items-center gap-1" role="group" aria-label={label}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={cn(
            "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
            value === opt.value
              ? "bg-primary text-primary-foreground border-primary"
              : "bg-background text-muted-foreground hover:bg-muted",
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Grouping (month/quarter/year) + range preset control shared by the Overview
 * and the Accounts charts. Collapsing years into single bars is just the "Year"
 * grouping; expanding a year back into months is "Month".
 */
export function TimelineControl({
  grouping,
  range,
  onGrouping,
  onRange,
}: {
  grouping: Grouping;
  /** null = no preset highlighted (e.g. a specific year is chosen instead). */
  range: RangePreset | null;
  onGrouping: (value: Grouping) => void;
  onRange: (value: RangePreset) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Segmented label="Group by" options={GROUPINGS} value={grouping} onChange={onGrouping} />
      <Segmented label="Range" options={RANGES} value={range} onChange={onRange} />
    </div>
  );
}

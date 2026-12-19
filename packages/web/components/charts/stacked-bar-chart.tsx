"use client";
import { useState } from "react";
import { ChartTooltipBox } from "./chart-tooltip";

export interface BarSegment {
  key: string;
  label: string;
  value: number;
}

export interface BarColumn {
  label: string;
  segments: BarSegment[];
}

// A fixed palette so each category keeps a stable colour across the legend and
// every column. Indexed by the segment's position in the legend.
// Sixteen distinguishable hues, so pages with many categories (Spending) don't
// repeat a colour until the 17th series.
const PALETTE = [
  "#2563eb",
  "#16a34a",
  "#f59e0b",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
  "#ea580c",
  "#0d9488",
  "#9333ea",
  "#ca8a04",
  "#4f46e5",
  "#be123c",
  "#0284c7",
  "#a16207",
];

/**
 * Gap between columns, tighter as the column count grows, so long ranges (e.g.
 * "All" months) still fit a phone-width card without overflowing.
 */
export function columnGapClass(count: number): string {
  if (count > 36) return "gap-px";
  if (count > 18) return "gap-0.5";
  return "gap-1.5";
}

/** Show roughly a dozen axis labels at most; the rest stay as blank spacers. */
export function labelStep(count: number): number {
  return Math.max(1, Math.ceil(count / 12));
}

export function colorFor(index: number): string {
  return PALETTE[index % PALETTE.length]!;
}

/**
 * Responsive stacked-bar chart built from flex columns (no chart library).
 * Each column is a month; each segment a category. Columns are flex-1 so the
 * chart fills the container width without horizontal overflow.
 */
export function StackedBarChart({
  columns,
  legend,
  formatValue,
  height = 180,
  renderTooltip,
  activeIndex,
  onSelect,
}: {
  columns: BarColumn[];
  legend: { key: string; label: string; color?: string }[];
  formatValue: (value: number) => string;
  height?: number;
  /** When given, hovering/tapping a column shows this content above the chart. */
  renderTooltip?: (index: number) => React.ReactNode;
  /** Highlighted column (e.g. the one selected for a detail panel). */
  activeIndex?: number | null;
  /** Called when a column is clicked/tapped. */
  onSelect?: (index: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (columns.length === 0) {
    return <p className="text-muted-foreground text-sm">No data yet.</p>;
  }

  const colorByKey = new Map(legend.map((l, i) => [l.key, l.color ?? colorFor(i)]));
  const max = Math.max(...columns.map((c) => c.segments.reduce((s, seg) => s + seg.value, 0)), 1);

  const interactive = Boolean(renderTooltip || onSelect);
  const shown = hover ?? activeIndex ?? null;
  return (
    <div className="flex flex-col gap-3">
      {renderTooltip && (
        <ChartTooltipBox>{shown != null ? renderTooltip(shown) : null}</ChartTooltipBox>
      )}
      <div
        className={`flex min-w-0 items-stretch ${columnGapClass(columns.length)}`}
        style={{ height }}
        onMouseLeave={() => setHover(null)}
      >
        {columns.map((col, index) => {
          const total = col.segments.reduce((s, seg) => s + seg.value, 0);
          const isActive = interactive && shown === index;
          return (
            <div
              key={`${index}-${col.label}`}
              className={
                "flex min-w-0 flex-1 flex-col items-center gap-1 rounded" +
                (interactive ? " hover:bg-muted/60 cursor-pointer" : "") +
                (isActive ? " bg-muted/60" : "")
              }
              role={interactive ? "button" : undefined}
              tabIndex={interactive ? 0 : undefined}
              aria-label={interactive ? `${col.label} details` : undefined}
              onMouseEnter={interactive ? () => setHover(index) : undefined}
              onFocus={interactive ? () => setHover(index) : undefined}
              onClick={
                interactive
                  ? () => {
                      setHover(index);
                      onSelect?.(index);
                    }
                  : undefined
              }
              onKeyDown={
                interactive
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect?.(index);
                      }
                    }
                  : undefined
              }
            >
              <div className="flex min-h-0 w-full flex-1 items-end justify-center">
                <div
                  className="flex w-full max-w-[40px] flex-col justify-end overflow-hidden rounded-t"
                  style={{ height: `${(total / max) * 100}%` }}
                  title={formatValue(total)}
                >
                  {col.segments.map((seg) => (
                    <div
                      key={seg.key}
                      style={{
                        height: `${total > 0 ? (seg.value / total) * 100 : 0}%`,
                        backgroundColor: colorByKey.get(seg.key) ?? "#94a3b8",
                      }}
                      title={`${seg.label}: ${formatValue(seg.value)}`}
                    />
                  ))}
                </div>
              </div>
              <span
                className={
                  "text-muted-foreground w-full text-center text-[10px] " +
                  (labelStep(columns.length) > 1
                    ? "overflow-visible whitespace-nowrap"
                    : "truncate")
                }
              >
                {index % labelStep(columns.length) === 0 ? col.label : "\u00a0"}
              </span>
            </div>
          );
        })}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {legend.map((l, i) => (
          <li key={l.key} className="flex items-center gap-1.5 text-xs">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: l.color ?? colorFor(i) }}
            />
            {l.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

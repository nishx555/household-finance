"use client";

import { useState } from "react";

import { ChartTooltipBox } from "./chart-tooltip";
import { colorFor, columnGapClass, labelStep } from "./stacked-bar-chart";

export interface BarSeriesDef {
  key: string;
  label: string;
  /** Palette index; defaults to the series order. */
  colorIndex?: number;
}

export interface GroupedBarDatum {
  key: string;
  label: string;
  values: Record<string, number>;
}

/**
 * Responsive grouped-bar chart built from flex columns (same visual language as
 * the Bills/Spending charts, no chart library). Each column is a period; within
 * it one bar per series sits side by side. Hover (mouse) or tap (touch) a column
 * to show its tooltip via renderTooltip. Fills the container width, so on a
 * phone it never overflows horizontally.
 */
export function GroupedBarChart({
  data,
  series,
  renderTooltip,
  height = 160,
}: {
  data: GroupedBarDatum[];
  series: BarSeriesDef[];
  renderTooltip?: (index: number) => React.ReactNode;
  height?: number;
}) {
  const [active, setActive] = useState<number | null>(null);

  if (data.length === 0) {
    return <p className="text-muted-foreground text-sm">No data yet.</p>;
  }

  const colorForSeries = (s: BarSeriesDef, i: number) => colorFor(s.colorIndex ?? i);
  const max = Math.max(
    1,
    ...data.flatMap((d) => series.map((s) => Math.abs(d.values[s.key] ?? 0))),
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {renderTooltip && (
        <ChartTooltipBox>{active != null ? renderTooltip(active) : null}</ChartTooltipBox>
      )}
      <div
        className={`flex min-w-0 items-stretch ${columnGapClass(data.length)}`}
        style={{ height }}
      >
        {data.map((datum, index) => (
          <button
            key={datum.key}
            type="button"
            aria-label={`${datum.label} details`}
            onPointerEnter={(e) => {
              if (e.pointerType === "mouse") setActive(index);
            }}
            onPointerDown={() => setActive(index)}
            onFocus={() => setActive(index)}
            className={
              "flex min-w-0 flex-1 cursor-pointer flex-col items-center gap-1 rounded hover:bg-muted/60 " +
              (active === index ? "bg-muted/60" : "")
            }
          >
            <div className="flex min-h-0 w-full flex-1 items-end justify-center gap-0.5">
              {series.map((s, i) => {
                const value = datum.values[s.key] ?? 0;
                return (
                  <div
                    key={s.key}
                    className="min-w-px flex-1 rounded-t"
                    style={{
                      height: `${(Math.abs(value) / max) * 100}%`,
                      backgroundColor: colorForSeries(s, i),
                    }}
                  />
                );
              })}
            </div>
            <span
              className={
                "text-muted-foreground w-full text-center text-[10px] " +
                (labelStep(data.length) > 1 ? "overflow-visible whitespace-nowrap" : "truncate")
              }
            >
              {index % labelStep(data.length) === 0 ? datum.label : "\u00a0"}
            </span>
          </button>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {series.map((s, i) => (
          <li key={s.key} className="flex items-center gap-1.5 text-xs">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: colorForSeries(s, i) }}
            />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

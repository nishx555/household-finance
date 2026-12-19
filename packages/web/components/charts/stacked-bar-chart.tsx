"use client";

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
const PALETTE = [
  "#2563eb",
  "#16a34a",
  "#f59e0b",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#db2777",
  "#65a30d",
];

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
}: {
  columns: BarColumn[];
  legend: { key: string; label: string }[];
  formatValue: (value: number) => string;
  height?: number;
}) {
  if (columns.length === 0) {
    return <p className="text-muted-foreground text-sm">No data yet.</p>;
  }

  const colorByKey = new Map(legend.map((l, i) => [l.key, colorFor(i)]));
  const max = Math.max(...columns.map((c) => c.segments.reduce((s, seg) => s + seg.value, 0)), 1);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-1.5" style={{ height }}>
        {columns.map((col) => {
          const total = col.segments.reduce((s, seg) => s + seg.value, 0);
          return (
            <div key={col.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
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
              <span className="text-muted-foreground truncate text-[10px]">{col.label}</span>
            </div>
          );
        })}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {legend.map((l, i) => (
          <li key={l.key} className="flex items-center gap-1.5 text-xs">
            <span
              className="inline-block h-2.5 w-2.5 rounded-sm"
              style={{ backgroundColor: colorFor(i) }}
            />
            {l.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

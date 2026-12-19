"use client";

import Link from "next/link";

// Standard tooltip body used by every chart: the period (month + year), the
// amount, the change vs the previous period and vs the same period last year,
// an optional provider/account title, and a click-through to the matching
// transactions.
export function ChartTooltipContent({
  title,
  period,
  amount,
  vsPrev,
  vsYear,
  href,
}: {
  title?: string | null;
  period: string;
  amount: string;
  vsPrev?: string | null;
  vsYear?: string | null;
  href?: string;
}) {
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-3">
        <span className="font-medium">{period}</span>
        <span className="font-semibold tabular-nums">{amount}</span>
      </div>
      {title && <div className="text-muted-foreground truncate">{title}</div>}
      <div className="text-muted-foreground">
        vs prev: {vsPrev ?? "—"} · vs last yr: {vsYear ?? "—"}
      </div>
      {href && (
        <Link href={href} className="text-primary inline-block pt-0.5 hover:underline">
          View transactions →
        </Link>
      )}
    </div>
  );
}

/** The bordered panel that holds the active point's tooltip (stable height). */
export function ChartTooltipBox({ children }: { children: React.ReactNode }) {
  return (
    <div
      data-chart-tooltip
      className="bg-muted/50 min-h-[4rem] rounded-md border px-2 py-1.5 text-xs"
    >
      {children ?? <span className="text-muted-foreground">Hover or tap a point for details.</span>}
    </div>
  );
}

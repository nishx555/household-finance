"use client";

import { useMemo } from "react";

import { compactMoney, formatMoney } from "@/lib/format";
import {
  bucketLabelFull,
  groupByTimeline,
  keyOneYearEarlier,
  type Grouping,
  type RangePreset,
} from "@/lib/timeline";
import { ChartTooltipContent } from "@/components/charts/chart-tooltip";
import { GroupedBarChart } from "@/components/charts/grouped-bar-chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export interface MonthlySeries {
  key: string;
  label: string;
  categoryId: number | null;
  search: string | null;
  points: { month: string; amountCents: number }[];
}

function drillHref(
  series: MonthlySeries,
  from: string,
  to: string,
  extra?: Record<string, string>,
): string {
  const params = new URLSearchParams({ from, to, ...extra });
  if (series.categoryId !== null) params.set("categoryId", String(series.categoryId));
  else if (series.search) params.set("q", series.search);
  return `/transactions?${params.toString()}`;
}

/**
 * One provider / category / income-source as a month-by-month bar chart in the
 * shared Bills style, with hover/tap tooltips (month + year, amount, change vs
 * previous period and vs the same period last year) and a click-through to the
 * matching transactions. `colorIndex` keeps related sections visually distinct.
 */
export function SeriesChartCard({
  series,
  grouping,
  range,
  currency = "CAD",
  colorIndex = 3,
  drillExtra,
  height = 150,
}: {
  series: MonthlySeries;
  grouping: Grouping;
  range: RangePreset;
  currency?: string;
  colorIndex?: number;
  drillExtra?: Record<string, string>;
  height?: number;
}) {
  const buckets = useMemo(
    () =>
      groupByTimeline(
        series.points.map((p) => ({ month: p.month, amountCents: p.amountCents })),
        grouping,
        range,
      ).map((bucket) => ({
        key: bucket.key,
        label: bucket.label,
        from: bucket.from,
        to: bucket.to,
        values: { amount: bucket.rows.reduce((s, r) => s + r.amountCents, 0) },
      })),
    [series.points, grouping, range],
  );

  const total = buckets.reduce((s, b) => s + b.values.amount, 0);

  function renderTooltip(index: number) {
    const b = buckets[index];
    if (!b) return null;
    const prev = buckets[index - 1];
    const yearAgo = buckets.find((x) => x.key === keyOneYearEarlier(b.key, grouping));
    const cur = b.values.amount;
    const signed = (v: number) => `${v < 0 ? "-" : "+"}${compactMoney(Math.abs(v), currency)}`;
    return (
      <ChartTooltipContent
        title={series.label}
        period={bucketLabelFull(b.key, grouping)}
        amount={formatMoney(cur, currency)}
        vsPrev={prev ? signed(cur - prev.values.amount) : null}
        vsYear={yearAgo ? signed(cur - yearAgo.values.amount) : null}
        href={drillHref(series, b.from, b.to, drillExtra)}
      />
    );
  }

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 p-3">
        <CardTitle className="truncate text-sm" title={series.label}>
          {series.label}
        </CardTitle>
        <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
          {compactMoney(total, currency)}
        </span>
      </CardHeader>
      <CardContent className="p-3 pt-0">
        <GroupedBarChart
          data={buckets}
          series={[{ key: "amount", label: series.label, colorIndex }]}
          renderTooltip={renderTooltip}
          height={height}
        />
      </CardContent>
    </Card>
  );
}

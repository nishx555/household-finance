"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { getMonthlySpending } from "@/lib/api";
import { formatMoney } from "@/lib/format";
import {
  bucketDateRange,
  bucketKey,
  bucketLabel,
  bucketLabelFull,
  keyOneYearEarlier,
  monthsInRange,
  type Grouping,
  type RangePreset,
} from "@/lib/timeline";
import type { MonthlySpendingBucket } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { StackedBarChart, colorFor, type BarColumn } from "@/components/charts/stacked-bar-chart";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { TimelineControl } from "@/components/timeline-control";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function SpendingPage() {
  const query = useQuery(getMonthlySpending, []);
  return (
    <>
      <PageHeading
        title="Spending"
        subtitle="By category over time. Transfers between your own accounts are excluded."
      />
      <QueryBoundary query={query}>{(buckets) => <SpendingView buckets={buckets} />}</QueryBoundary>
    </>
  );
}

function compactCad(cents: number): string {
  const abs = Math.abs(cents) / 100;
  if (abs >= 1000) return `$${(abs / 1000).toFixed(1)}k`;
  return `$${Math.round(abs)}`;
}

/** getMonthlySpending maps uncategorised rows to categoryId 0. */
const UNCATEGORIZED = 0;
const UNCATEGORIZED_COLOR = "#94a3b8";

function changeText(current: number, previous: number | undefined): string | null {
  if (previous === undefined) return null;
  const diff = current - previous;
  const sign = diff > 0 ? "+" : diff < 0 ? "−" : "";
  return `${sign}${compactCad(diff)}`;
}

interface Period {
  key: string;
  totalCents: number;
  byCategory: Map<number, { name: string; cents: number }>;
}

/** Sum monthly buckets into month / quarter / year periods (all history). */
function groupPeriods(buckets: MonthlySpendingBucket[], grouping: Grouping): Map<string, Period> {
  const periods = new Map<string, Period>();
  for (const bucket of buckets) {
    const key = bucketKey(bucket.month, grouping);
    let period = periods.get(key);
    if (!period) {
      period = { key, totalCents: 0, byCategory: new Map() };
      periods.set(key, period);
    }
    for (const cat of bucket.categories) {
      period.totalCents += cat.amountCents;
      const entry = period.byCategory.get(cat.categoryId) ?? { name: cat.categoryName, cents: 0 };
      entry.cents += cat.amountCents;
      period.byCategory.set(cat.categoryId, entry);
    }
  }
  return periods;
}

function SpendingView({ buckets }: { buckets: MonthlySpendingBucket[] }) {
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [range, setRange] = useState<RangePreset>("12m");
  // A calendar year (e.g. "2025") overrides the 12m/24m/All preset when set.
  const [year, setYear] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const years = useMemo(
    () => [...new Set(buckets.map((b) => b.month.slice(0, 4)))].sort().reverse(),
    [buckets],
  );

  const view = useMemo(() => {
    // A chosen year keeps its 12 calendar months; otherwise the range preset
    // picks the most recent months. Grouping then sums them.
    const allMonths = buckets.map((b) => b.month);
    const months = new Set(
      year ? allMonths.filter((m) => m.startsWith(`${year}-`)) : monthsInRange(allMonths, range),
    );
    const inRange = buckets.filter((b) => months.has(b.month));
    const periods = [...groupPeriods(inRange, grouping).values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );
    // Comparisons look at the full history so the first bar still has a "vs".
    const allPeriods = groupPeriods(buckets, grouping);

    const legendMap = new Map<number, string>();
    const rangeTotals = new Map<number, { name: string; cents: number }>();
    for (const p of periods) {
      for (const [id, c] of p.byCategory) {
        legendMap.set(id, c.name);
        const t = rangeTotals.get(id) ?? { name: c.name, cents: 0 };
        t.cents += c.cents;
        rangeTotals.set(id, t);
      }
    }
    // Biggest categories first, so the top of the legend matches the tallest
    // segments; uncategorised spending (id 0) is always grey and listed last.
    const legend = [...legendMap.entries()]
      .sort((a, b) =>
        a[0] === UNCATEGORIZED
          ? 1
          : b[0] === UNCATEGORIZED
            ? -1
            : (rangeTotals.get(b[0])?.cents ?? 0) - (rangeTotals.get(a[0])?.cents ?? 0),
      )
      .map(([id, label], i) => ({
        key: String(id),
        label,
        color: id === UNCATEGORIZED ? UNCATEGORIZED_COLOR : colorFor(i),
      }));
    const columns: BarColumn[] = periods.map((p) => ({
      label: bucketLabel(p.key, grouping),
      // A category with more refunds than purchases nets negative; it can't be
      // stacked, so it draws as zero while totals and the breakdown stay net.
      segments: [...p.byCategory.entries()].map(([id, c]) => ({
        key: String(id),
        label: c.name,
        value: Math.max(0, c.cents),
      })),
    }));
    const rangeTotal = periods.reduce((s, p) => s + p.totalCents, 0);
    return { periods, allPeriods, legend, columns, rangeTotals, rangeTotal };
  }, [buckets, grouping, range, year]);

  if (buckets.length === 0) {
    return <p className="text-muted-foreground text-sm">No spending recorded yet.</p>;
  }

  const { periods, allPeriods, legend, columns, rangeTotals, rangeTotal } = view;
  const colorByKey = new Map(legend.map((l) => [l.key, l.color]));
  const activeIndex = selected != null && selected < periods.length ? selected : null;
  const detail = activeIndex != null ? periods[activeIndex] : null;

  function previousKey(index: number): string | undefined {
    const keys = [...allPeriods.keys()].sort();
    const at = keys.indexOf(periods[index]!.key);
    return at > 0 ? keys[at - 1] : undefined;
  }

  function drillHref(key: string, categoryId?: number, toKey: string = key): string {
    const { from } = bucketDateRange(key, grouping);
    const { to } = bucketDateRange(toKey, grouping);
    const params = new URLSearchParams({ from, to, includeTransfers: "false" });
    if (categoryId != null) params.set("categoryId", String(categoryId));
    return `/transactions?${params.toString()}`;
  }

  function renderTooltip(index: number) {
    const p = periods[index]!;
    const prevKey = previousKey(index);
    const prev = prevKey ? allPeriods.get(prevKey)?.totalCents : undefined;
    const lastYear = allPeriods.get(keyOneYearEarlier(p.key, grouping))?.totalCents;
    const top = [...p.byCategory.entries()].sort((a, b) => b[1].cents - a[1].cents).slice(0, 4);
    return (
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium">{bucketLabelFull(p.key, grouping)}</span>
          <span className="font-semibold tabular-nums">{formatMoney(p.totalCents)}</span>
        </div>
        <div className="text-muted-foreground">
          vs prev: {changeText(p.totalCents, prev) ?? "—"} · vs last yr:{" "}
          {grouping === "year"
            ? (changeText(p.totalCents, prev) ?? "—")
            : (changeText(p.totalCents, lastYear) ?? "—")}
        </div>
        <div className="flex flex-wrap gap-x-3 gap-y-0.5">
          {top.map(([id, c]) => (
            <span key={id} className="flex items-center gap-1">
              <span
                className="inline-block h-2 w-2 rounded-sm"
                style={{ backgroundColor: colorByKey.get(String(id)) ?? "#94a3b8" }}
              />
              {c.name} {compactCad(c.cents)}
            </span>
          ))}
        </div>
        <Link href={drillHref(p.key)} className="text-primary inline-block hover:underline">
          View transactions →
        </Link>
      </div>
    );
  }

  const breakdownTitle = detail
    ? bucketLabelFull(detail.key, grouping)
    : year
      ? year
      : range === "all"
        ? "All time"
        : `Last ${range === "12m" ? "12" : "24"} months`;
  const breakdownRows = [...(detail ? detail.byCategory : rangeTotals).entries()].sort(
    (a, b) => b[1].cents - a[1].cents,
  );
  const breakdownTotal = detail ? detail.totalCents : rangeTotal;
  const periodCount = Math.max(periods.length, 1);
  const unit = grouping === "month" ? "month" : grouping === "quarter" ? "quarter" : "year";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <TimelineControl
            grouping={grouping}
            range={year ? null : range}
            onGrouping={(g) => {
              setGrouping(g);
              setSelected(null);
            }}
            onRange={(r) => {
              setRange(r);
              setYear(null);
              setSelected(null);
            }}
          />
        </div>
        <label className="text-muted-foreground flex items-center gap-1.5 text-xs">
          Year
          <select
            aria-label="Year"
            className="bg-background text-foreground rounded-md border px-2 py-1 text-xs font-medium"
            value={year ?? ""}
            onChange={(e) => {
              setYear(e.target.value || null);
              setSelected(null);
            }}
          >
            <option value="">—</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Card>
        <CardHeader className="flex flex-row items-baseline justify-between gap-2">
          <CardTitle className="text-base">Spending by {unit}</CardTitle>
          <span className="text-muted-foreground text-sm tabular-nums">
            {formatMoney(rangeTotal)} total · {formatMoney(Math.round(rangeTotal / periodCount))}{" "}
            avg per {unit}
          </span>
        </CardHeader>
        <CardContent>
          <StackedBarChart
            columns={columns}
            legend={legend}
            formatValue={compactCad}
            height={240}
            renderTooltip={renderTooltip}
            activeIndex={activeIndex}
            onSelect={(i) => setSelected(i === selected ? null : i)}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex flex-row items-baseline justify-between gap-2">
          <CardTitle className="text-base">{breakdownTitle} by category</CardTitle>
          {detail ? (
            <button
              type="button"
              className="text-primary text-xs hover:underline"
              onClick={() => setSelected(null)}
            >
              Show whole range
            </button>
          ) : (
            <span className="text-muted-foreground text-xs">Click a bar to see one {unit}</span>
          )}
        </CardHeader>
        <CardContent className="space-y-2">
          {breakdownRows.map(([id, c]) => {
            const share = breakdownTotal > 0 ? c.cents / breakdownTotal : 0;
            return (
              <div key={id} className="space-y-1 text-sm">
                <div className="flex items-center justify-between gap-3">
                  <Link
                    href={
                      detail
                        ? drillHref(detail.key, id)
                        : drillHref(periods[0]!.key, id, periods[periods.length - 1]!.key)
                    }
                    className="flex items-center gap-2 hover:underline"
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-sm"
                      style={{ backgroundColor: colorByKey.get(String(id)) ?? "#94a3b8" }}
                    />
                    {c.name}
                  </Link>
                  <span className="tabular-nums">
                    {formatMoney(c.cents)}{" "}
                    <span className="text-muted-foreground text-xs">
                      {Math.round(share * 100)}%
                    </span>
                  </span>
                </div>
                <div className="bg-muted h-1.5 w-full overflow-hidden rounded">
                  <div
                    className="h-full rounded"
                    style={{
                      width: `${share * 100}%`,
                      backgroundColor: colorByKey.get(String(id)) ?? "#94a3b8",
                    }}
                  />
                </div>
              </div>
            );
          })}
          <div className="flex items-center justify-between border-t pt-2 text-sm font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatMoney(breakdownTotal)}</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

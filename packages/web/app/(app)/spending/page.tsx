"use client";

import { getMonthlySpending } from "@/lib/api";
import { formatMonth, formatMoney } from "@/lib/format";
import type { MonthlySpendingBucket } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { StackedBarChart, type BarColumn } from "@/components/charts/stacked-bar-chart";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function SpendingPage() {
  const query = useQuery(getMonthlySpending, []);
  return (
    <>
      <PageHeading title="Spending" subtitle="By category each month. Transfers excluded." />
      <QueryBoundary query={query}>{(buckets) => <SpendingView buckets={buckets} />}</QueryBoundary>
    </>
  );
}

function compactCad(cents: number): string {
  const abs = Math.abs(cents) / 100;
  if (abs >= 1000) return `$${(abs / 1000).toFixed(1)}k`;
  return `$${Math.round(abs)}`;
}

function SpendingView({ buckets }: { buckets: MonthlySpendingBucket[] }) {
  if (buckets.length === 0) {
    return <p className="text-muted-foreground text-sm">No spending recorded yet.</p>;
  }

  // Build a stable legend from every category that appears in any month.
  const legendMap = new Map<number, string>();
  for (const bucket of buckets) {
    for (const cat of bucket.categories) legendMap.set(cat.categoryId, cat.categoryName);
  }
  const legend = [...legendMap.entries()].map(([id, label]) => ({ key: String(id), label }));

  const columns: BarColumn[] = buckets.map((bucket) => ({
    label: formatMonth(bucket.month).replace(/ \d{4}$/, ""),
    segments: bucket.categories.map((cat) => ({
      key: String(cat.categoryId),
      label: cat.categoryName,
      value: cat.amountCents,
    })),
  }));

  const latest = buckets[buckets.length - 1]!;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Monthly spending</CardTitle>
        </CardHeader>
        <CardContent>
          <StackedBarChart columns={columns} legend={legend} formatValue={compactCad} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{formatMonth(latest.month)}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {latest.categories
            .slice()
            .sort((a, b) => b.amountCents - a.amountCents)
            .map((cat) => (
              <div key={cat.categoryId} className="flex items-center justify-between text-sm">
                <span>{cat.categoryName}</span>
                <span className="tabular-nums">{formatMoney(cat.amountCents)}</span>
              </div>
            ))}
          <div className="flex items-center justify-between border-t pt-2 text-sm font-semibold">
            <span>Total</span>
            <span className="tabular-nums">{formatMoney(latest.totalCents)}</span>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

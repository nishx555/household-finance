"use client";

import { getNetWorth } from "@/lib/api";
import { formatMoney, formatSignedMoney } from "@/lib/format";
import type { NetWorthPoint } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { LineChart } from "@/components/charts/line-chart";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export default function NetWorthPage() {
  const query = useQuery(getNetWorth, []);

  return (
    <>
      <PageHeading title="Net worth" subtitle="CAD, from statement closing balances." />
      <QueryBoundary query={query}>{(points) => <NetWorthView points={points} />}</QueryBoundary>
    </>
  );
}

function compactCad(cents: number): string {
  const abs = Math.abs(cents) / 100;
  const sign = cents < 0 ? "-" : "";
  if (abs >= 1000) return `${sign}$${Math.round(abs / 1000)}k`;
  return `${sign}$${Math.round(abs)}`;
}

function NetWorthView({ points }: { points: NetWorthPoint[] }) {
  const latest = points[points.length - 1];
  const previous = points.length > 1 ? points[points.length - 2] : undefined;
  const delta = latest && previous ? latest.netWorthCents - previous.netWorthCents : 0;

  const linePoints = points.map((p) => ({
    label: p.date.slice(0, 7),
    value: p.netWorthCents,
  }));

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="p-4">
          <p className="text-muted-foreground text-sm">Current net worth</p>
          <p
            className={cn(
              "text-2xl font-semibold tabular-nums",
              latest && latest.netWorthCents < 0 && "text-destructive",
            )}
          >
            {formatMoney(latest?.netWorthCents ?? 0)}
          </p>
          {previous && (
            <p
              className={cn(
                "text-sm tabular-nums",
                delta < 0 ? "text-destructive" : "text-emerald-600",
              )}
            >
              {formatSignedMoney(delta)} vs. previous month
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Trend</CardTitle>
        </CardHeader>
        <CardContent>
          <LineChart points={linePoints} formatValue={compactCad} />
        </CardContent>
      </Card>

      {latest && (
        <div className="grid grid-cols-2 gap-3">
          <Card>
            <CardContent className="p-4">
              <p className="text-muted-foreground text-sm">Assets</p>
              <p className="font-semibold tabular-nums text-emerald-600">
                {formatMoney(latest.assetsCents)}
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-muted-foreground text-sm">Liabilities</p>
              <p className="text-destructive font-semibold tabular-nums">
                {formatMoney(latest.liabilitiesCents)}
              </p>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

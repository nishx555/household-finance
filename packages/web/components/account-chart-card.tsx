"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";

import {
  accountName,
  accountTypeLabel,
  compactMoney,
  formatMoney,
  maskedLabel,
} from "@/lib/format";
import type { AccountSeries, AccountType } from "@/lib/types";
import {
  bucketLabelFull,
  groupByTimeline,
  keyOneYearEarlier,
  type Grouping,
  type RangePreset,
} from "@/lib/timeline";
import { GroupedBarChart, type BarSeriesDef } from "@/components/charts/grouped-bar-chart";
import { LineChart } from "@/components/charts/line-chart";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const INVESTMENT_TYPES = ["investment", "tfsa", "fhsa", "rrsp", "crypto"];

function seriesFor(type: AccountType): BarSeriesDef[] {
  if (type === "credit_card" || type === "loc") {
    return [
      { key: "spending", label: "Purchases", colorIndex: 3 },
      { key: "payments", label: "Payments", colorIndex: 1 },
    ];
  }
  return [
    { key: "moneyIn", label: "Money in", colorIndex: 1 },
    { key: "moneyOut", label: "Money out", colorIndex: 3 },
  ];
}

function signedCompact(cents: number, currency: string): string {
  return `${cents < 0 ? "-" : "+"}${compactMoney(Math.abs(cents), currency)}`;
}

/** One account or alias group (reissued card etc.) as a chart card. */
export function AccountChartCard({
  account,
  grouping,
  range,
  open,
  onToggle,
}: {
  account: AccountSeries;
  grouping: Grouping;
  range: RangePreset;
  open: boolean;
  onToggle: () => void;
}) {
  const liability = account.isLiability;
  const barSeries = seriesFor(account.type);
  const metricKey: "spending" | "moneyOut" =
    account.type === "credit_card" || account.type === "loc" ? "spending" : "moneyOut";
  const masked = maskedLabel({
    institution: account.institution,
    product: account.product,
    accountLast4: account.last4,
  });
  const label = accountName({
    aliasName: account.aliasName,
    displayName: account.displayName,
    institution: account.institution,
    product: account.product,
    accountLast4: account.last4,
  });
  // Show the masked default underneath when a custom name (alias or own) is set.
  const subLabel = label !== masked ? masked : null;

  // Most recent known balance for the header.
  const currentBalance =
    [...account.months].reverse().find((m) => m.balanceCents !== null)?.balanceCents ?? null;

  const drillBase = () => {
    const p = new URLSearchParams();
    if (account.aliasId !== null) p.set("aliasId", String(account.aliasId));
    else p.set("accountId", String(account.id));
    return p;
  };

  const buckets = useMemo(
    () =>
      groupByTimeline(account.months, grouping, range).map((bucket) => {
        const last = bucket.rows[bucket.rows.length - 1];
        return {
          key: bucket.key,
          label: bucket.label,
          from: bucket.from,
          to: bucket.to,
          values: {
            moneyIn: bucket.rows.reduce((s, r) => s + r.moneyInCents, 0),
            moneyOut: bucket.rows.reduce((s, r) => s + r.moneyOutCents, 0),
            spending: bucket.rows.reduce((s, r) => s + r.spendingCents, 0),
            payments: bucket.rows.reduce((s, r) => s + r.transferInCents, 0),
          },
          balance: last?.balanceCents ?? null,
        };
      }),
    [account.months, grouping, range],
  );

  const balanceLine = buckets
    .filter((b) => b.balance !== null)
    .map((b) => ({ label: b.label, value: b.balance as number }));

  function renderTooltip(index: number) {
    const b = buckets[index];
    if (!b) return null;
    const prev = buckets[index - 1];
    const yearAgo = buckets.find((x) => x.key === keyOneYearEarlier(b.key, grouping));
    const cur = b.values[metricKey] ?? 0;
    const vsPrev = prev
      ? signedCompact(cur - (prev.values[metricKey] ?? 0), account.currency)
      : null;
    const vsYear = yearAgo
      ? signedCompact(cur - (yearAgo.values[metricKey] ?? 0), account.currency)
      : null;
    const params = drillBase();
    params.set("from", b.from);
    params.set("to", b.to);
    return (
      <div className="space-y-0.5">
        <div className="flex items-center justify-between gap-3">
          <span className="font-medium">{bucketLabelFull(b.key, grouping)}</span>
          <span className="text-muted-foreground truncate">{label}</span>
        </div>
        {barSeries.map((s) => (
          <div key={s.key} className="flex items-center justify-between">
            <span>{s.label}</span>
            <span className="tabular-nums">
              {formatMoney((b.values as Record<string, number>)[s.key] ?? 0, account.currency)}
            </span>
          </div>
        ))}
        {b.balance !== null && (
          <div className="flex items-center justify-between">
            <span>Balance</span>
            <span className="tabular-nums">{formatMoney(b.balance, account.currency)}</span>
          </div>
        )}
        <div className="text-muted-foreground">
          vs prev: {vsPrev ?? "—"} · vs last yr: {vsYear ?? "—"}
        </div>
        <Link
          href={`/transactions?${params.toString()}`}
          className="text-primary inline-block pt-0.5 hover:underline"
        >
          View transactions →
        </Link>
      </div>
    );
  }

  return (
    <Card>
      <CardContent className="p-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-2 text-left"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {open ? (
              <ChevronDown className="h-4 w-4 shrink-0" />
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="truncate text-sm font-medium" title={subLabel ?? label}>
                {label}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1">
                <Badge variant="secondary">{accountTypeLabel(account.type)}</Badge>
                <Badge variant="outline">{account.currency}</Badge>
                {account.isBusiness && <Badge variant="outline">Business</Badge>}
                {account.accountIds.length > 1 && (
                  <Badge variant="outline">{account.accountIds.length} accounts</Badge>
                )}
              </div>
            </div>
          </div>
          <span
            className={cn(
              "shrink-0 text-sm font-semibold tabular-nums",
              liability && "text-destructive",
            )}
          >
            {formatMoney(currentBalance, account.currency)}
          </span>
        </button>

        {open && (
          <div className="mt-3 space-y-3">
            {buckets.length === 0 ? (
              <p className="text-muted-foreground text-sm">No activity in this range.</p>
            ) : (
              <>
                <GroupedBarChart
                  data={buckets}
                  series={barSeries}
                  renderTooltip={renderTooltip}
                  height={130}
                />
                {balanceLine.length > 1 && (
                  <div>
                    <p className="text-muted-foreground mb-1 text-xs">
                      {INVESTMENT_TYPES.includes(account.type)
                        ? "Balance / market value"
                        : "End-of-period balance"}
                    </p>
                    <LineChart
                      points={balanceLine}
                      formatValue={(v) => compactMoney(v, account.currency)}
                      height={110}
                    />
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

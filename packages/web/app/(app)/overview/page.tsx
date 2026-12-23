"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import Link from "next/link";

import { getOverview, getReports } from "@/lib/api";
import { getBudgets } from "@/lib/budgets";
import type { BudgetLine, BudgetStatus, BudgetsResponse } from "@/lib/budgets-types";
import { compactMoney, formatMonth, formatMoney, formatPercent } from "@/lib/format";
import type {
  Overview,
  OverviewByClass,
  OverviewClassKey,
  OverviewFigures,
  OverviewPeriod,
  ReportsSections,
} from "@/lib/types";
import {
  bucketLabelFull,
  groupByTimeline,
  keyOneYearEarlier,
  type Grouping,
  type RangePreset,
} from "@/lib/timeline";
import { useQuery } from "@/lib/use-query";
import { GroupedBarChart, type GroupedBarDatum } from "@/components/charts/grouped-bar-chart";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { RecurringUpcomingWidget } from "@/components/recurring-upcoming-widget";
import { TimelineControl } from "@/components/timeline-control";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ColGroup, ResizeHandle, useResizableColumns } from "@/components/ui/resizable-table";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const ZERO: OverviewFigures = {
  incomeCents: 0,
  spendingCents: 0,
  savingsCents: 0,
  savingsRate: null,
};

// A "view" picks which figures to show: CAD for a personal/business/all segment,
// or a single currency in its own native units.
type View =
  | { kind: "cad"; segment: "all" | "personal" | "business" }
  | { kind: "currency"; currency: string };

function parseView(value: string): View {
  if (value.startsWith("cad:")) {
    return { kind: "cad", segment: value.slice(4) as "all" | "personal" | "business" };
  }
  return { kind: "currency", currency: value.slice(4) };
}

function figuresFor(period: OverviewPeriod, view: View): OverviewFigures {
  if (view.kind === "cad") return period[view.segment];
  return period.byCurrency.find((b) => b.currency === view.currency)?.native ?? ZERO;
}

function viewCurrency(view: View): string {
  return view.kind === "currency" ? view.currency : "CAD";
}

export default function OverviewPage() {
  const query = useQuery(() => Promise.all([getOverview(), getReports(), getBudgets()]), []);
  return (
    <>
      <PageHeading title="Overview" subtitle="Income, spending and savings over time." />
      <QueryBoundary query={query}>
        {([data, reports, budgets]) => (
          <OverviewView data={data} reports={reports} budgets={budgets} />
        )}
      </QueryBoundary>
    </>
  );
}

// The Overview breakdown lines, in display order. Spending is now "Living
// expenses" only; Investments / Debt / One-off / FX are their own non-spending,
// non-income classes. `transfer` is handled separately (hidden by default).
const CLASS_LINES: { key: OverviewClassKey; label: string }[] = [
  { key: "salary", label: "Salary" },
  { key: "otherIncome", label: "Other income" },
  { key: "livingExpenses", label: "Living expenses" },
  { key: "investment", label: "Investments" },
  { key: "debt", label: "Debt payments" },
  { key: "oneoff", label: "One-off" },
  { key: "fx", label: "FX conversion" },
];

type ClassSegment = "allCents" | "personalCents" | "businessCents";

function classSegmentFor(view: View): ClassSegment {
  if (view.kind === "cad" && view.segment === "personal") return "personalCents";
  if (view.kind === "cad" && view.segment === "business") return "businessCents";
  return "allCents";
}

function classCents(byClass: OverviewByClass, key: OverviewClassKey, seg: ClassSegment): number {
  return byClass[key][seg];
}

const COLUMNS = [
  { key: "period", defaultWidth: 92, minWidth: 72 },
  { key: "income", defaultWidth: 78, minWidth: 60 },
  { key: "spending", defaultWidth: 78, minWidth: 60 },
  { key: "savings", defaultWidth: 78, minWidth: 60 },
  { key: "rate", defaultWidth: 56, minWidth: 48 },
];

function OverviewView({
  data,
  reports,
  budgets,
}: {
  data: Overview;
  reports: ReportsSections;
  budgets: BudgetsResponse;
}) {
  const router = useRouter();
  const [viewValue, setViewValue] = useState("cad:all");
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [range, setRange] = useState<RangePreset>("12m");
  const [showTransfers, setShowTransfers] = useState(false);
  const view = parseView(viewValue);
  const currency = viewCurrency(view);

  const { widths, totalWidth, onResizeStart } = useResizableColumns("overview", COLUMNS);

  function drillHref(from: string, to: string): string {
    const params = new URLSearchParams({ from, to });
    if (view.kind === "cad" && view.segment !== "all") {
      params.set("isBusiness", String(view.segment === "business"));
    }
    if (view.kind === "currency") params.set("currency", view.currency);
    // Expense/income drilldowns exclude own-account transfers (API default).
    params.set("includeTransfers", "false");
    return `/transactions?${params.toString()}`;
  }
  function drilldown(from: string, to: string) {
    router.push(drillHref(from, to));
  }

  function renderChartTooltip(index: number) {
    const b = chartData[index];
    if (!b) return null;
    const prev = chartData[index - 1];
    const yearAgo = chartData.find((x) => x.key === keyOneYearEarlier(b.key, grouping));
    const income = b.values.income;
    const spending = b.values.spending;
    const savings = income - spending;
    const savingsOf = (x?: { values: Record<string, number> }) =>
      x ? (x.values.income ?? 0) - (x.values.spending ?? 0) : null;
    const prevSav = savingsOf(prev);
    const yearSav = savingsOf(yearAgo);
    const signed = (v: number) => `${v < 0 ? "-" : "+"}${compactMoney(Math.abs(v), currency)}`;
    return (
      <div className="space-y-0.5">
        <div className="font-medium">{bucketLabelFull(b.key, grouping)}</div>
        <div className="flex items-center justify-between">
          <span>Income</span>
          <span className="tabular-nums">{formatMoney(income, currency)}</span>
        </div>
        <div className="flex items-center justify-between">
          <span>Spending</span>
          <span className="tabular-nums">{formatMoney(spending, currency)}</span>
        </div>
        <div className="flex items-center justify-between font-medium">
          <span>Savings</span>
          <span className="tabular-nums">{formatMoney(savings, currency)}</span>
        </div>
        <div className="text-muted-foreground">
          vs prev: {prevSav === null ? "—" : signed(savings - prevSav)} · vs last yr:{" "}
          {yearSav === null ? "—" : signed(savings - yearSav)}
        </div>
        <Link
          href={drillHref(b.from, b.to)}
          className="text-primary inline-block pt-0.5 hover:underline"
        >
          View transactions →
        </Link>
      </div>
    );
  }

  // Trend chart: income vs spending per timeline bucket, for the selected view.
  const chartData: (GroupedBarDatum & { from: string; to: string })[] = useMemo(() => {
    const monthRows = data.months.map((m) => {
      const f = figuresFor(m, view);
      return { month: m.period, income: f.incomeCents, spending: f.spendingCents };
    });
    return groupByTimeline(monthRows, grouping, range).map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      from: bucket.from,
      to: bucket.to,
      values: {
        income: bucket.rows.reduce((s, r) => s + r.income, 0),
        spending: bucket.rows.reduce((s, r) => s + r.spending, 0),
      },
    }));
  }, [data.months, view, grouping, range]);

  // Table: months grouped under their year, most recent first, with year totals.
  const years = [...data.years].sort((a, b) => b.period.localeCompare(a.period));
  const monthsByYear = new Map<string, OverviewPeriod[]>();
  for (const m of data.months) {
    const y = m.period.slice(0, 4);
    const list = monthsByYear.get(y);
    if (list) list.push(m);
    else monthsByYear.set(y, [m]);
  }

  const allTime = figuresFor(data.allTime, view);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Select
          aria-label="View"
          value={viewValue}
          onChange={(e) => setViewValue(e.target.value)}
          className="w-auto"
        >
          <option value="cad:all">CAD · All</option>
          <option value="cad:personal">CAD · Personal</option>
          <option value="cad:business">CAD · Business</option>
          {data.currencies.map((c) => (
            <option key={c} value={`cur:${c}`}>
              {c} · native
            </option>
          ))}
        </Select>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <StatCard label="Income" value={compactMoney(allTime.incomeCents, currency)} />
        <StatCard label="Spending" value={compactMoney(allTime.spendingCents, currency)} />
        <StatCard
          label="Savings"
          value={compactMoney(allTime.savingsCents, currency)}
          sub={formatPercent(allTime.savingsRate)}
          negative={allTime.savingsCents < 0}
        />
      </div>

      <BreakdownCard
        byClass={data.allTime.byClass}
        segment={classSegmentFor(view)}
        showTransfers={showTransfers}
        onToggleTransfers={() => setShowTransfers((s) => !s)}
      />

      <BudgetsWidget budgets={budgets} />

      <RecurringUpcomingWidget />

      <IncomeBreakdownCard reports={reports} />

      <Card>
        <CardHeader className="gap-2">
          <CardTitle className="text-base">Income vs spending</CardTitle>
          <TimelineControl
            grouping={grouping}
            range={range}
            onGrouping={setGrouping}
            onRange={setRange}
          />
        </CardHeader>
        <CardContent>
          <GroupedBarChart
            data={chartData}
            series={[
              { key: "income", label: "Income", colorIndex: 1 },
              { key: "spending", label: "Spending", colorIndex: 3 },
            ]}
            renderTooltip={renderChartTooltip}
            height={220}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Month by month</CardTitle>
        </CardHeader>
        <CardContent className="px-0">
          <div className="w-full overflow-x-auto">
            <table className="table-fixed text-sm" style={{ width: totalWidth }}>
              <ColGroup columns={COLUMNS} widths={widths} />
              <thead className="text-muted-foreground border-b text-left text-xs">
                <tr>
                  <HeadCell onResize={onResizeStart("period")}>Period</HeadCell>
                  <HeadCell onResize={onResizeStart("income")} align="right">
                    Income
                  </HeadCell>
                  <HeadCell onResize={onResizeStart("spending")} align="right">
                    Spending
                  </HeadCell>
                  <HeadCell onResize={onResizeStart("savings")} align="right">
                    Savings
                  </HeadCell>
                  <HeadCell onResize={onResizeStart("rate")} align="right">
                    Rate
                  </HeadCell>
                </tr>
              </thead>
              <tbody>
                {years.map((year) => {
                  const yf = figuresFor(year, view);
                  const months = [...(monthsByYear.get(year.period) ?? [])].sort((a, b) =>
                    b.period.localeCompare(a.period),
                  );
                  return (
                    <PeriodRows
                      key={year.period}
                      year={year.period}
                      yearFigures={yf}
                      months={months}
                      view={view}
                      currency={currency}
                      onDrill={drilldown}
                    />
                  );
                })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function HeadCell({
  children,
  onResize,
  align,
}: {
  children: React.ReactNode;
  onResize: (e: React.PointerEvent<HTMLElement>) => void;
  align?: "right";
}) {
  return (
    <th className={cn("relative h-9 px-2 font-medium", align === "right" && "text-right")}>
      {children}
      <ResizeHandle onPointerDown={onResize} />
    </th>
  );
}

function PeriodRows({
  year,
  yearFigures,
  months,
  view,
  currency,
  onDrill,
}: {
  year: string;
  yearFigures: OverviewFigures;
  months: OverviewPeriod[];
  view: View;
  currency: string;
  onDrill: (from: string, to: string) => void;
}) {
  return (
    <>
      <tr
        className="bg-muted/40 cursor-pointer border-b font-semibold"
        onClick={() => onDrill(`${year}-01-01`, `${year}-12-31`)}
      >
        <td className="px-2 py-2">{year}</td>
        <Amount cents={yearFigures.incomeCents} currency={currency} />
        <Amount cents={yearFigures.spendingCents} currency={currency} />
        <Amount cents={yearFigures.savingsCents} currency={currency} signed />
        <td className="px-2 py-2 text-right tabular-nums">
          {formatPercent(yearFigures.savingsRate)}
        </td>
      </tr>
      {months.map((m) => {
        const f = figuresFor(m, view);
        const [y, mm] = m.period.split("-");
        const from = `${m.period}-01`;
        const to = `${m.period}-${new Date(Number(y), Number(mm), 0).getDate()}`;
        return (
          <tr
            key={m.period}
            className="hover:bg-muted/50 cursor-pointer border-b"
            onClick={() => onDrill(from, to)}
          >
            <td className="text-muted-foreground px-2 py-2">
              {formatMonth(m.period).replace(/ \d{4}$/, "")}
            </td>
            <Amount cents={f.incomeCents} currency={currency} />
            <Amount cents={f.spendingCents} currency={currency} />
            <Amount cents={f.savingsCents} currency={currency} signed />
            <td className="px-2 py-2 text-right tabular-nums">{formatPercent(f.savingsRate)}</td>
          </tr>
        );
      })}
    </>
  );
}

function Amount({
  cents,
  currency,
  signed,
}: {
  cents: number;
  currency: string;
  signed?: boolean;
}) {
  return (
    <td
      className={cn(
        "truncate px-2 py-2 text-right tabular-nums",
        signed && cents < 0 && "text-destructive",
        signed && cents > 0 && "text-emerald-600",
      )}
      title={formatMoney(cents, currency)}
    >
      {compactMoney(cents, currency)}
    </td>
  );
}

// All-time breakdown across the real classes. Spending == Living expenses;
// Investments / Debt / One-off / FX stand on their own. Own-account transfers
// are hidden by default behind a "Show transfers" affordance; the business
// portion of transfers is shown as owner transfers (owner draws / contributions).
function BreakdownCard({
  byClass,
  segment,
  showTransfers,
  onToggleTransfers,
}: {
  byClass: OverviewByClass;
  segment: ClassSegment;
  showTransfers: boolean;
  onToggleTransfers: () => void;
}) {
  const transferCents = classCents(byClass, "transfer", segment);
  const ownerTransferCents = byClass.transfer.businessCents;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Breakdown (CAD)</CardTitle>
      </CardHeader>
      <CardContent className="px-0">
        <dl className="divide-y" data-overview-breakdown>
          {CLASS_LINES.map(({ key, label }) => (
            <div key={key} className="flex items-center justify-between px-4 py-2 text-sm">
              <dt>{label}</dt>
              <dd className="tabular-nums">
                {formatMoney(classCents(byClass, key, segment), "CAD")}
              </dd>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
            <dt className="text-muted-foreground flex items-center gap-2">
              Transfers hidden
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-pressed={showTransfers}
                onClick={onToggleTransfers}
              >
                {showTransfers ? "Hide transfers" : "Show transfers"}
              </Button>
            </dt>
            {showTransfers && (
              <dd className="text-muted-foreground tabular-nums">
                {formatMoney(transferCents, "CAD")}
              </dd>
            )}
          </div>
          {showTransfers && ownerTransferCents !== 0 && (
            <div className="flex items-center justify-between px-4 py-2 text-sm">
              <dt className="text-muted-foreground pl-4">Owner transfers (business)</dt>
              <dd className="text-muted-foreground tabular-nums">
                {formatMoney(ownerTransferCents, "CAD")}
              </dd>
            </div>
          )}
        </dl>
      </CardContent>
    </Card>
  );
}

// Income breakdown by source: Salary/payroll (by employer), tax refunds /
// benefits, interest / dividends, refunds and other. Source series come from the
// reports endpoint; the labels are driven by the data, never hard-coded names.
function IncomeBreakdownCard({ reports }: { reports: ReportsSections }) {
  const sources = reports.incomeBySource;
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Income breakdown</CardTitle>
        <Link href="/income" className="text-primary text-sm font-normal hover:underline">
          View all income →
        </Link>
      </CardHeader>
      <CardContent className="px-0">
        {sources.length === 0 ? (
          <p className="text-muted-foreground px-4 py-2 text-sm">No income sources.</p>
        ) : (
          <dl className="divide-y">
            {sources.map((s) => (
              <Link
                key={s.key}
                href="/income"
                className="hover:bg-muted/50 flex items-center justify-between px-4 py-2 text-sm"
              >
                <dt className="truncate" title={s.label}>
                  {s.label}
                </dt>
                <dd className="tabular-nums">{formatMoney(s.totalCents, "CAD")}</dd>
              </Link>
            ))}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

// Compact Budgets widget: the overall month-to-date progress plus the categories
// that are over or at risk, linking through to the full Budgets page.
const BUDGET_BAR_COLOR: Record<BudgetStatus, string> = {
  over: "bg-destructive",
  at_risk: "bg-amber-500",
  on_track: "bg-primary",
  none: "bg-muted-foreground/40",
};

function BudgetMiniBar({ line }: { line: BudgetLine }) {
  if (line.budgetCents == null || line.budgetCents <= 0) return null;
  const pct = Math.min(100, Math.max(0, (line.spentCents / line.budgetCents) * 100));
  return (
    <div className="bg-muted h-2 w-full overflow-hidden rounded-full">
      <div
        className={`${BUDGET_BAR_COLOR[line.status]} h-full rounded-full`}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function BudgetsWidget({ budgets }: { budgets: BudgetsResponse }) {
  const overall = budgets.overall;
  const flagged = budgets.categories
    .filter((c) => c.budgetCents != null && (c.status === "over" || c.status === "at_risk"))
    .slice(0, 3);
  const anyBudget =
    overall.budgetCents != null || budgets.categories.some((c) => c.budgetCents != null);

  return (
    <Card data-overview-budgets>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Budgets · {formatMonth(budgets.month)}</CardTitle>
        <Link href="/budgets" className="text-primary text-sm font-normal hover:underline">
          View budgets →
        </Link>
      </CardHeader>
      <CardContent className="space-y-3">
        {!anyBudget ? (
          <p className="text-muted-foreground text-sm">
            No budgets set yet. Set monthly budgets to track your spending.
          </p>
        ) : (
          <>
            {overall.budgetCents != null && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Overall</span>
                  <span className="tabular-nums">
                    {formatMoney(overall.spentCents, budgets.currency)} /{" "}
                    {formatMoney(overall.budgetCents, budgets.currency)}
                  </span>
                </div>
                <BudgetMiniBar line={overall} />
              </div>
            )}
            {flagged.length > 0 ? (
              <ul className="space-y-1.5">
                {flagged.map((c) => (
                  <li key={c.categoryId} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="truncate">{c.categoryName}</span>
                      <span className="text-muted-foreground tabular-nums">
                        {formatMoney(c.spentCents, budgets.currency)} /{" "}
                        {formatMoney(c.budgetCents ?? 0, budgets.currency)}
                      </span>
                    </div>
                    <BudgetMiniBar line={c} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-xs">All budgeted categories are on track.</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function StatCard({
  label,
  value,
  sub,
  negative,
}: {
  label: string;
  value: string;
  sub?: string;
  negative?: boolean;
}) {
  return (
    <Card>
      <CardContent className="p-3">
        <p className="text-muted-foreground text-xs">{label}</p>
        <p className={cn("text-base font-semibold tabular-nums", negative && "text-destructive")}>
          {value}
        </p>
        {sub && <p className="text-muted-foreground text-xs tabular-nums">{sub}</p>}
      </CardContent>
    </Card>
  );
}

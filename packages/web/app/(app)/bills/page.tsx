"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { getAccountSeries, getBills, getOwnerLabels, getReports } from "@/lib/api";
import { ownerLabel } from "@/lib/format";
import type {
  AccountOwner,
  AccountSeries,
  BillSeries,
  OwnerLabels,
  ReportSeries,
  ReportsSections,
} from "@/lib/types";
import { type Grouping, type RangePreset } from "@/lib/timeline";
import { useQuery } from "@/lib/use-query";
import { AccountChartCard } from "@/components/account-chart-card";
import { SeriesChartCard, type MonthlySeries } from "@/components/series-chart-card";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { TimelineControl } from "@/components/timeline-control";

const OWNER_ORDER: AccountOwner[] = ["person_a", "person_b", "joint", "corp", "unknown"];

export default function BillsPage() {
  const query = useQuery(
    () => Promise.all([getBills(), getReports(), getAccountSeries(), getOwnerLabels()]),
    [],
  );
  return (
    <>
      <PageHeading
        title="Bills"
        subtitle="Every bill, income source and account — month by month."
      />
      <QueryBoundary query={query}>
        {([bills, reports, series, ownerLabels]) => (
          <BillsView bills={bills} reports={reports} series={series} ownerLabels={ownerLabels} />
        )}
      </QueryBoundary>
    </>
  );
}

function billsToSeries(bills: BillSeries[]): MonthlySeries[] {
  return bills.map((b) => ({
    key: `bill:${b.provider}`,
    label: b.provider,
    categoryId: null,
    search: b.provider,
    points: b.points.map((p) => ({ month: p.month, amountCents: p.amountCents })),
  }));
}

function BillsView({
  bills,
  reports,
  series,
  ownerLabels,
}: {
  bills: BillSeries[];
  reports: ReportsSections;
  series: AccountSeries[];
  ownerLabels: OwnerLabels;
}) {
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [range, setRange] = useState<RangePreset>("all");

  const billSeries = billsToSeries(bills);

  return (
    <div className="space-y-4">
      <div className="bg-background sticky top-12 z-[5] -mx-4 border-b px-4 py-2 md:top-0 md:mx-0 md:rounded-md md:border md:px-3">
        <TimelineControl
          grouping={grouping}
          range={range}
          onGrouping={setGrouping}
          onRange={setRange}
        />
      </div>

      <Section title="Utilities & bills" count={billSeries.length} defaultOpen>
        <ChartGrid>
          {billSeries.map((s) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={3}
            />
          ))}
        </ChartGrid>
      </Section>

      <Section title="Other recurring bills" count={reports.recurring.length} defaultOpen>
        <ChartGrid>
          {reports.recurring.map((s) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={5}
            />
          ))}
        </ChartGrid>
      </Section>

      <Section title="Income by source" count={reports.incomeBySource.length} defaultOpen>
        <ChartGrid>
          {reports.incomeBySource.map((s) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={1}
            />
          ))}
        </ChartGrid>
      </Section>

      <Section title="Expenses by category" count={reports.expensesByCategory.length} defaultOpen>
        <ChartGrid>
          {reports.expensesByCategory.map((s) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={3}
            />
          ))}
        </ChartGrid>
      </Section>

      <Section title="Travel" count={reports.travel.length} defaultOpen>
        <ChartGrid>
          {reports.travel.map((s) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={4}
            />
          ))}
        </ChartGrid>
      </Section>

      <Section title="Shopping & electronics" count={reports.shopping.length} defaultOpen>
        <ChartGrid>
          {reports.shopping.map((s: ReportSeries) => (
            <SeriesChartCard
              key={s.key}
              series={s}
              grouping={grouping}
              range={range}
              colorIndex={0}
            />
          ))}
        </ChartGrid>
      </Section>

      <AccountsSection
        series={series}
        grouping={grouping}
        range={range}
        ownerLabels={ownerLabels}
      />
    </div>
  );
}

function AccountsSection({
  series,
  grouping,
  range,
  ownerLabels,
}: {
  series: AccountSeries[];
  grouping: Grouping;
  range: RangePreset;
  ownerLabels: OwnerLabels;
}) {
  const [openAccounts, setOpenAccounts] = useState<Record<number, boolean>>({});
  const groups = OWNER_ORDER.map((owner) => ({
    owner,
    series: series
      .filter((s) => s.owner === owner)
      .sort((a, b) => a.type.localeCompare(b.type) || a.institution.localeCompare(b.institution)),
  })).filter((g) => g.series.length > 0);

  return (
    <Section title="Accounts" count={series.length}>
      <div className="space-y-4">
        {groups.map((group) => (
          <div key={group.owner}>
            <h3 className="text-muted-foreground mb-2 text-xs font-medium uppercase tracking-wide">
              {ownerLabel(group.owner, ownerLabels)}
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-3">
              {group.series.map((s) => (
                <AccountChartCard
                  key={s.aliasId !== null ? `alias-${s.aliasId}` : `acct-${s.id}`}
                  account={s}
                  grouping={grouping}
                  range={range}
                  open={openAccounts[s.id] ?? false}
                  onToggle={() =>
                    setOpenAccounts((st) => ({ ...st, [s.id]: !(st[s.id] ?? false) }))
                  }
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

function ChartGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-3 2xl:grid-cols-4">
      {children}
    </div>
  );
}

function Section({
  title,
  count,
  defaultOpen = false,
  children,
}: {
  title: string;
  count: number;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="mb-2 flex w-full items-center gap-1.5 text-base font-semibold"
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {title}
        <span className="text-muted-foreground text-sm font-normal">({count})</span>
      </button>
      {open && (count > 0 ? children : <p className="text-muted-foreground text-sm">No data.</p>)}
    </section>
  );
}

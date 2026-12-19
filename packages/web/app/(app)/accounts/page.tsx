"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { getAccountSeries, getAccounts, getOwnerLabels } from "@/lib/api";
import { formatMoney, ownerLabel } from "@/lib/format";
import type { Account, AccountOwner, AccountSeries, OwnerLabels } from "@/lib/types";
import { type Grouping, type RangePreset } from "@/lib/timeline";
import { useQuery } from "@/lib/use-query";
import { AccountChartCard } from "@/components/account-chart-card";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { TimelineControl } from "@/components/timeline-control";
import { Card, CardContent } from "@/components/ui/card";

const OWNER_ORDER: AccountOwner[] = ["person_a", "person_b", "joint", "corp", "unknown"];

export default function AccountsPage() {
  const query = useQuery(
    () => Promise.all([getAccounts(), getAccountSeries(), getOwnerLabels()]),
    [],
  );
  return (
    <>
      <PageHeading title="Accounts" subtitle="Balances and month-by-month activity." />
      <QueryBoundary query={query}>
        {([accounts, series, ownerLabels]) => (
          <AccountsView accounts={accounts} series={series} ownerLabels={ownerLabels} />
        )}
      </QueryBoundary>
    </>
  );
}

function AccountsView({
  accounts,
  series,
  ownerLabels,
}: {
  accounts: Account[];
  series: AccountSeries[];
  ownerLabels: OwnerLabels;
}) {
  const [grouping, setGrouping] = useState<Grouping>("month");
  const [range, setRange] = useState<RangePreset>("12m");
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ person_a: true });
  const [openAccounts, setOpenAccounts] = useState<Record<number, boolean>>({});

  // Total across raw accounts (each counted once, converted to CAD).
  const totalCad = accounts.reduce((sum, a) => sum + (a.balanceCadCents ?? 0), 0);

  const groups = OWNER_ORDER.map((owner) => ({
    owner,
    series: series
      .filter((s) => s.owner === owner)
      .sort((a, b) => a.type.localeCompare(b.type) || a.institution.localeCompare(b.institution)),
  })).filter((g) => g.series.length > 0);

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex items-center justify-between p-4">
          <span className="text-muted-foreground text-sm">Total (CAD)</span>
          <span className="text-lg font-semibold tabular-nums">{formatMoney(totalCad)}</span>
        </CardContent>
      </Card>

      <TimelineControl
        grouping={grouping}
        range={range}
        onGrouping={setGrouping}
        onRange={setRange}
      />

      {groups.map((group) => {
        const open = openGroups[group.owner] ?? false;
        return (
          <section key={group.owner}>
            <button
              type="button"
              onClick={() => setOpenGroups((s) => ({ ...s, [group.owner]: !open }))}
              aria-expanded={open}
              className="mb-2 flex w-full items-center gap-1.5 text-sm font-medium"
            >
              {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
              {ownerLabel(group.owner, ownerLabels)}
              <span className="text-muted-foreground">({group.series.length})</span>
            </button>
            {open && (
              <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-3 2xl:grid-cols-4">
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
            )}
          </section>
        );
      })}
    </div>
  );
}

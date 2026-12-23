"use client";

import { useState } from "react";
import { AlertTriangle, Check, Clock, Pencil, X } from "lucide-react";

import { getRecurring, setRecurringOverride } from "@/lib/recurring";
import type { Cadence, RecurringItem, RecurringResponse } from "@/lib/recurring-types";
import { compactMoney, formatDate, formatMoney } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const CADENCE_LABEL: Record<Cadence, string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

function priceAlertText(item: RecurringItem): string {
  const dir = item.priceChangeCents > 0 ? "up" : "down";
  return `${dir} ${formatMoney(Math.abs(item.priceChangeCents), item.currency)} vs usual`;
}

function statusText(item: RecurringItem): string {
  const d = item.daysUntilNext;
  if (item.status === "overdue") return `Overdue by ${Math.abs(d)} days`;
  if (item.status === "due_soon") {
    if (d < 0) return `Late by ${Math.abs(d)} day${Math.abs(d) === 1 ? "" : "s"}`;
    if (d === 0) return "Due today";
    return `Due in ${d} day${d === 1 ? "" : "s"}`;
  }
  return `Next ${formatDate(item.nextDate)}`;
}

export default function RecurringPage() {
  const query = useQuery(() => getRecurring(), []);
  return (
    <>
      <PageHeading
        title="Recurring"
        subtitle="Subscriptions and bills detected from your transactions — cadence, typical amount, next charge and price changes."
      />
      <QueryBoundary query={query}>
        {(data) => <RecurringView data={data} onChanged={query.reload} />}
      </QueryBoundary>
    </>
  );
}

function RecurringView({ data, onChanged }: { data: RecurringResponse; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  function startRename(item: RecurringItem) {
    setEditingKey(item.key);
    setDraftName(item.displayName ?? item.name);
  }
  async function saveRename(item: RecurringItem) {
    const name = draftName.trim();
    setEditingKey(null);
    await run(() =>
      setRecurringOverride({ key: item.key, displayName: name === item.label ? null : name }),
    );
  }

  const active = data.items.filter((i) => i.decision !== "ignored");
  const ignored = data.items.filter((i) => i.decision === "ignored");

  return (
    <div className="space-y-4">
      <SummaryCards data={data} />

      <UpcomingCard data={data} />

      <section data-recurring-list className="space-y-3">
        <h2 className="text-base font-semibold">Detected ({active.length})</h2>
        {active.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No recurring charges detected yet. They appear once a merchant or bill shows a regular
            cadence.
          </p>
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {active.map((item) => (
              <ItemCard
                key={item.key}
                item={item}
                busy={busy}
                isEditing={editingKey === item.key}
                draftName={draftName}
                onDraftName={setDraftName}
                onStartRename={() => startRename(item)}
                onCancelRename={() => setEditingKey(null)}
                onSaveRename={() => saveRename(item)}
                onConfirm={() =>
                  run(() =>
                    setRecurringOverride({
                      key: item.key,
                      decision: item.decision === "confirmed" ? null : "confirmed",
                    }),
                  )
                }
                onIgnore={() =>
                  run(() => setRecurringOverride({ key: item.key, decision: "ignored" }))
                }
              />
            ))}
          </ul>
        )}
      </section>

      {ignored.length > 0 && (
        <section data-recurring-ignored className="space-y-3">
          <h2 className="text-muted-foreground text-base font-semibold">
            Ignored ({ignored.length})
          </h2>
          <ul className="grid gap-2 sm:grid-cols-2">
            {ignored.map((item) => (
              <li
                key={item.key}
                className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
              >
                <span className="text-muted-foreground truncate">{item.name}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => run(() => setRecurringOverride({ key: item.key, decision: null }))}
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function SummaryCards({ data }: { data: RecurringResponse }) {
  const s = data.summary;
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      <StatCard label="Monthly (est., CAD)" value={compactMoney(s.monthlyTotalCents, "CAD")} />
      <StatCard label="Yearly (est., CAD)" value={compactMoney(s.yearlyTotalCents, "CAD")} />
      <StatCard label="Due soon" value={String(s.dueSoonCount)} />
      <StatCard label="Overdue" value={String(s.overdueCount)} negative={s.overdueCount > 0} />
    </div>
  );
}

function StatCard({
  label,
  value,
  negative,
}: {
  label: string;
  value: string;
  negative?: boolean;
}) {
  return (
    <Card>
      <CardContent className="p-3">
        <p className="text-muted-foreground text-xs">{label}</p>
        <p className={`text-base font-semibold tabular-nums ${negative ? "text-destructive" : ""}`}>
          {value}
        </p>
      </CardContent>
    </Card>
  );
}

// Upcoming charges in the next 30 days. The same list is surfaced as an Overview
// widget; here it leads the page so the next expected charges are front and centre.
function UpcomingCard({ data }: { data: RecurringResponse }) {
  return (
    <Card data-recurring-upcoming>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">Upcoming &amp; overdue (next 30 days)</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2">
        {data.upcoming.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No upcoming or overdue charges in the next 30 days.
          </p>
        ) : (
          <ul className="divide-y">
            {data.upcoming.map((u) => (
              <li key={u.key} className="flex items-center justify-between gap-2 py-2 text-sm">
                <div className="min-w-0">
                  <div className="truncate font-medium">{u.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {formatDate(u.nextDate)}
                    {u.status === "overdue" ? " · overdue" : ""}
                  </div>
                </div>
                <span className="tabular-nums">{formatMoney(u.amountCents, u.currency)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function statusBadge(item: RecurringItem) {
  if (item.status === "overdue")
    return (
      <Badge variant="destructive">
        <AlertTriangle className="mr-1 h-3 w-3" aria-hidden />
        {statusText(item)}
      </Badge>
    );
  if (item.status === "due_soon")
    return (
      <Badge variant="warning">
        <Clock className="mr-1 h-3 w-3" aria-hidden />
        {statusText(item)}
      </Badge>
    );
  return <Badge variant="outline">{statusText(item)}</Badge>;
}

function ItemCard({
  item,
  busy,
  isEditing,
  draftName,
  onDraftName,
  onStartRename,
  onCancelRename,
  onSaveRename,
  onConfirm,
  onIgnore,
}: {
  item: RecurringItem;
  busy: boolean;
  isEditing: boolean;
  draftName: string;
  onDraftName: (v: string) => void;
  onStartRename: () => void;
  onCancelRename: () => void;
  onSaveRename: () => void;
  onConfirm: () => void;
  onIgnore: () => void;
}) {
  return (
    <li>
      <Card className="h-full">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              {isEditing ? (
                <div className="flex items-center gap-1">
                  <Input
                    aria-label={`Rename ${item.name}`}
                    value={draftName}
                    onChange={(e) => onDraftName(e.target.value)}
                    className="h-8 w-44"
                  />
                  <Button size="sm" variant="ghost" aria-label="Save name" onClick={onSaveRename}>
                    <Check className="h-4 w-4" />
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="Cancel rename"
                    onClick={onCancelRename}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium" title={item.name}>
                    {item.name}
                  </span>
                  {item.decision === "confirmed" && <Badge variant="success">Confirmed</Badge>}
                  {item.priceAlert && <Badge variant="warning">{priceAlertText(item)}</Badge>}
                </div>
              )}
              <div className="text-muted-foreground mt-0.5 flex flex-wrap items-center gap-2 text-xs">
                <span>{CADENCE_LABEL[item.cadence]}</span>
                <span>·</span>
                <span>{formatMoney(item.typicalAmountCents, item.currency)} typical</span>
                {item.category && (
                  <>
                    <span>·</span>
                    <span className="capitalize">{item.category}</span>
                  </>
                )}
              </div>
            </div>
            {!isEditing && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Rename ${item.name}`}
                disabled={busy}
                onClick={onStartRename}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
            <Stat label="Last charge" value={formatMoney(item.lastAmountCents, item.currency)} />
            <Stat label="Last date" value={formatDate(item.lastDate)} />
            <Stat label="Next date" value={formatDate(item.nextDate)} />
            <Stat label="Yearly cost" value={formatMoney(item.yearlyCostCents, item.currency)} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            {statusBadge(item)}
            <div className="flex gap-1">
              <Button
                size="sm"
                variant={item.decision === "confirmed" ? "default" : "outline"}
                disabled={busy}
                onClick={onConfirm}
              >
                {item.decision === "confirmed" ? "Unconfirm" : "Confirm"}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={onIgnore}>
                Ignore
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="truncate font-medium tabular-nums">{value}</div>
    </div>
  );
}

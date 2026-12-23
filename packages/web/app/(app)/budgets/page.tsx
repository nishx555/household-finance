"use client";

import { useMemo, useState } from "react";
import { Check, Pencil, X } from "lucide-react";

import { getBudgets, setBudget } from "@/lib/budgets";
import type { BudgetLine, BudgetStatus, BudgetsResponse } from "@/lib/budgets-types";
import { formatMoney, formatMonth } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { ChartTooltipContent } from "@/components/charts/chart-tooltip";
import { GroupedBarChart, type GroupedBarDatum } from "@/components/charts/grouped-bar-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

// --- Money parsing (decimal-safe: integer cents, no float drift) ---
function dollarsToCents(input: string): number {
  const cleaned = input.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  const [whole, frac = ""] = cleaned.split(".");
  const cents = `${frac}00`.slice(0, 2);
  return Number(whole || "0") * 100 + Number(cents || "0");
}
function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2);
}

export default function BudgetsPage() {
  const query = useQuery(() => getBudgets(), []);
  return (
    <>
      <PageHeading
        title="Budgets"
        subtitle="Set a monthly limit per category and track this month's spend against it."
      />
      <QueryBoundary query={query}>
        {(data) => <BudgetsView data={data} onChanged={query.reload} />}
      </QueryBoundary>
    </>
  );
}

function BudgetsView({ data, onChanged }: { data: BudgetsResponse; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);

  async function save(categoryId: number | null, amountCents: number) {
    setBusy(true);
    try {
      await setBudget({ categoryId, amountCents, currency: data.currency });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Spent so far in <span className="font-medium">{formatMonth(data.month)}</span>, against each
        monthly budget. Spend uses the same living-expense figures as the Overview (transfers, card
        payments and investments are excluded).
      </p>

      <OverallCard line={data.overall} currency={data.currency} busy={busy} onSave={save} />

      <section data-budgets-categories className="space-y-3">
        <h2 className="text-base font-semibold">By category</h2>
        {data.categories.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            No spending categories yet. Add a budget below once you have categorised spending.
          </p>
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {data.categories.map((line) => (
              <CategoryCard
                key={line.categoryId}
                line={line}
                currency={data.currency}
                busy={busy}
                onSave={save}
              />
            ))}
          </ul>
        )}
      </section>

      <AddBudget data={data} busy={busy} onSave={save} />

      <HistoryCard data={data} />
    </div>
  );
}

// --- Status helpers --------------------------------------------------------
function statusBadge(status: BudgetStatus) {
  switch (status) {
    case "over":
      return <Badge variant="destructive">Over budget</Badge>;
    case "at_risk":
      return <Badge variant="warning">At risk</Badge>;
    case "on_track":
      return <Badge variant="success">On track</Badge>;
    default:
      return null;
  }
}

const BAR_COLOR: Record<BudgetStatus, string> = {
  over: "bg-destructive",
  at_risk: "bg-amber-500",
  on_track: "bg-primary",
  none: "bg-muted-foreground/40",
};

// A progress bar that also marks the projected month-end as a lighter overlay.
function ProgressBar({ line }: { line: BudgetLine }) {
  if (line.budgetCents == null || line.budgetCents <= 0) return null;
  const pct = (cents: number) => Math.min(100, Math.max(0, (cents / line.budgetCents!) * 100));
  const spentPct = pct(line.spentCents);
  const projectedPct = pct(line.projectedCents);
  return (
    <div
      className="bg-muted relative h-2.5 w-full overflow-hidden rounded-full"
      aria-label={`${Math.round((line.spentCents / line.budgetCents) * 100)}% of budget spent`}
    >
      {line.projectedCents > line.spentCents && (
        <div
          className={`${BAR_COLOR[line.status]} absolute inset-y-0 left-0 rounded-full opacity-30`}
          style={{ width: `${projectedPct}%` }}
        />
      )}
      <div
        className={`${BAR_COLOR[line.status]} absolute inset-y-0 left-0 rounded-full`}
        style={{ width: `${spentPct}%` }}
      />
    </div>
  );
}

function Stat({ label, value, negative }: { label: string; value: string; negative?: boolean }) {
  return (
    <div>
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className={"font-medium tabular-nums" + (negative ? " text-destructive" : "")}>
        {value}
      </div>
    </div>
  );
}

// --- Budget editor (inline set / clear) ------------------------------------
function BudgetEditor({
  line,
  currency,
  busy,
  onSave,
  onCancel,
}: {
  line: BudgetLine;
  currency: string;
  busy: boolean;
  onSave: (categoryId: number | null, amountCents: number) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(
    line.budgetCents != null ? centsToDollars(line.budgetCents) : "",
  );
  const label = line.categoryName ?? "overall";

  const applySuggestion = (cents: number) => setValue(centsToDollars(cents));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label={`Monthly budget for ${label}`}
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="0.00"
          className="w-32"
        />
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={() => onSave(line.categoryId, dollarsToCents(value))}
        >
          <Check className="mr-1 h-4 w-4" /> Save
        </Button>
        {line.budgetCents != null && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => onSave(line.categoryId, 0)}
          >
            Remove
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-muted-foreground text-xs">Suggested:</span>
        {(
          [
            ["3-mo avg", line.suggested.m3],
            ["6-mo avg", line.suggested.m6],
            ["12-mo avg", line.suggested.m12],
          ] as const
        ).map(([label2, cents]) => (
          <Button
            key={label2}
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || cents <= 0}
            onClick={() => applySuggestion(cents)}
          >
            {label2}: {formatMoney(cents, currency)}
          </Button>
        ))}
      </div>
    </div>
  );
}

function OverallCard({
  line,
  currency,
  busy,
  onSave,
}: {
  line: BudgetLine;
  currency: string;
  busy: boolean;
  onSave: (categoryId: number | null, amountCents: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <Card data-budgets-overall>
      <CardHeader className="flex-row items-center justify-between gap-2 p-4 pb-2">
        <CardTitle className="text-base">Overall monthly budget</CardTitle>
        {statusBadge(line.status)}
      </CardHeader>
      <CardContent className="space-y-3 p-4 pt-2">
        <div className="text-muted-foreground text-sm">
          {formatMoney(line.spentCents, currency)} spent
          {line.budgetCents != null ? ` of ${formatMoney(line.budgetCents, currency)}` : ""}
        </div>
        <ProgressBar line={line} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Spent" value={formatMoney(line.spentCents, currency)} />
          <Stat
            label="Budget"
            value={line.budgetCents != null ? formatMoney(line.budgetCents, currency) : "—"}
          />
          <Stat label="Projected" value={formatMoney(line.projectedCents, currency)} />
          <Stat
            label="Remaining"
            value={line.remainingCents != null ? formatMoney(line.remainingCents, currency) : "—"}
            negative={line.remainingCents != null && line.remainingCents < 0}
          />
        </div>
        {editing ? (
          <BudgetEditor
            line={line}
            currency={currency}
            busy={busy}
            onSave={(id, cents) => {
              onSave(id, cents);
              setEditing(false);
            }}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
            <Pencil className="mr-1 h-4 w-4" />
            {line.budgetCents != null ? "Edit overall budget" : "Set an overall budget"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function CategoryCard({
  line,
  currency,
  busy,
  onSave,
}: {
  line: BudgetLine;
  currency: string;
  busy: boolean;
  onSave: (categoryId: number | null, amountCents: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <li>
      <Card className="h-full">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-medium">{line.categoryName}</span>
                {statusBadge(line.status)}
              </div>
              <div className="text-muted-foreground mt-0.5 text-xs">
                {formatMoney(line.spentCents, currency)} spent
                {line.budgetCents != null ? ` of ${formatMoney(line.budgetCents, currency)}` : ""}
              </div>
            </div>
            {!editing && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`Edit budget for ${line.categoryName}`}
                disabled={busy}
                onClick={() => setEditing(true)}
              >
                <Pencil className="h-4 w-4" />
              </Button>
            )}
          </div>

          <ProgressBar line={line} />

          <div className="grid grid-cols-3 gap-2 text-sm">
            <Stat label="Projected" value={formatMoney(line.projectedCents, currency)} />
            <Stat
              label="Budget"
              value={line.budgetCents != null ? formatMoney(line.budgetCents, currency) : "—"}
            />
            <Stat
              label="Remaining"
              value={line.remainingCents != null ? formatMoney(line.remainingCents, currency) : "—"}
              negative={line.remainingCents != null && line.remainingCents < 0}
            />
          </div>

          {editing && (
            <BudgetEditor
              line={line}
              currency={currency}
              busy={busy}
              onSave={(id, cents) => {
                onSave(id, cents);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          )}
        </CardContent>
      </Card>
    </li>
  );
}

function AddBudget({
  data,
  busy,
  onSave,
}: {
  data: BudgetsResponse;
  busy: boolean;
  onSave: (categoryId: number | null, amountCents: number) => void;
}) {
  const [categoryId, setCategoryId] = useState<string>("");
  const [value, setValue] = useState("");
  if (data.availableCategories.length === 0) return null;

  function add() {
    const id = Number(categoryId);
    const cents = dollarsToCents(value);
    if (!Number.isInteger(id) || id <= 0 || cents <= 0) return;
    onSave(id, cents);
    setCategoryId("");
    setValue("");
  }

  return (
    <Card data-budgets-add>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">Add a budget</CardTitle>
      </CardHeader>
      <CardContent className="p-4 pt-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground text-xs">Category</span>
            <Select
              aria-label="Category to budget"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-auto"
            >
              <option value="">Choose a category…</option>
              {data.availableCategories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground text-xs">Monthly budget</span>
            <Input
              aria-label="New monthly budget amount"
              inputMode="decimal"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="0.00"
              className="w-32"
            />
          </label>
          <Button type="button" disabled={busy || !categoryId || !value} onClick={add}>
            Add budget
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// History: monthly spend vs budget, overall or for one chosen category, in the
// Overview/Bills chart style with a hover/tap tooltip.
function HistoryCard({ data }: { data: BudgetsResponse }) {
  const [selected, setSelected] = useState<string>("overall");
  const line: BudgetLine =
    selected === "overall"
      ? data.overall
      : (data.categories.find((l) => String(l.categoryId) === selected) ?? data.overall);

  const chartData: GroupedBarDatum[] = useMemo(
    () =>
      line.history.map((h) => ({
        key: h.month,
        label: formatMonth(h.month).replace(" ", "\n"),
        values: {
          spent: h.spentCents,
          budget: line.budgetCents ?? 0,
        },
      })),
    [line],
  );

  const series = [
    { key: "spent", label: "Spent", colorIndex: 3 },
    ...(line.budgetCents != null ? [{ key: "budget", label: "Budget", colorIndex: 1 }] : []),
  ];

  function renderTooltip(index: number) {
    const h = line.history[index];
    if (!h) return null;
    return (
      <ChartTooltipContent
        title={line.categoryName ?? "All living expenses"}
        period={formatMonth(h.month)}
        amount={formatMoney(h.spentCents, data.currency)}
        vsPrev={
          line.budgetCents != null ? `Budget ${formatMoney(line.budgetCents, data.currency)}` : null
        }
      />
    );
  }

  return (
    <Card data-budgets-history>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">History</CardTitle>
        <Select
          aria-label="Budget history category"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          className="w-auto"
        >
          <option value="overall">All living expenses</option>
          {data.categories.map((l) => (
            <option key={l.categoryId} value={String(l.categoryId)}>
              {l.categoryName}
            </option>
          ))}
        </Select>
      </CardHeader>
      <CardContent>
        <GroupedBarChart
          data={chartData}
          series={series}
          renderTooltip={renderTooltip}
          height={200}
        />
      </CardContent>
    </Card>
  );
}

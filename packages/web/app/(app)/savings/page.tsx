"use client";

import { useMemo, useState } from "react";
import { Info, Pencil, Trash2 } from "lucide-react";

import {
  createSavingsGoal,
  deleteSavingsGoal,
  getSavingsGoals,
  solveSavings,
  updateSavingsGoal,
} from "@/lib/savings";
import type {
  GoalInput,
  LinkedAccount,
  Projection,
  SavingsGoal,
  SavingsGoalMode,
} from "@/lib/savings-types";
import { compactMoney, formatMoney, formatMonth } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { ChartTooltipContent } from "@/components/charts/chart-tooltip";
import { GroupedBarChart, type GroupedBarDatum } from "@/components/charts/grouped-bar-chart";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// --- Money / percent parsing (decimal-safe: integer cents, no float drift) ---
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
function percentToBps(input: string): number {
  const cleaned = input.replace(/[^0-9.]/g, "");
  if (!cleaned) return 0;
  return Math.round(Number(cleaned) * 100);
}
function bpsToPercent(bps: number): string {
  return String(bps / 100);
}
function thisMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

interface FormState {
  name: string;
  targetDollars: string;
  currentDollars: string;
  mode: SavingsGoalMode;
  targetDate: string;
  monthlyDollars: string;
  returnPercent: string;
  startMonth: string;
  accountIds: number[];
}

function emptyForm(): FormState {
  return {
    name: "",
    targetDollars: "",
    currentDollars: "",
    mode: "target_date",
    targetDate: "",
    monthlyDollars: "",
    returnPercent: "",
    startMonth: thisMonth(),
    accountIds: [],
  };
}

function formFromGoal(g: SavingsGoal): FormState {
  return {
    name: g.name,
    targetDollars: centsToDollars(g.targetAmountCents),
    currentDollars: centsToDollars(g.currentAmountCents),
    mode: g.mode,
    targetDate: g.targetDate ?? "",
    monthlyDollars:
      g.monthlyContributionCents != null ? centsToDollars(g.monthlyContributionCents) : "",
    returnPercent: g.expectedReturnBps ? bpsToPercent(g.expectedReturnBps) : "",
    startMonth: g.startMonth || thisMonth(),
    accountIds: [...g.accountIds],
  };
}

// Build the create/edit payload. currentAmountCents is the typed amount; when
// accounts are linked the API (and the mock) resolve the current amount from
// their balances instead, so the typed value is simply ignored there.
function formToInput(f: FormState): GoalInput {
  return {
    name: f.name.trim() || "Untitled goal",
    targetAmountCents: dollarsToCents(f.targetDollars),
    currentAmountCents: dollarsToCents(f.currentDollars),
    mode: f.mode,
    targetDate: f.mode === "target_date" ? f.targetDate || null : null,
    monthlyContributionCents: f.mode === "contribution" ? dollarsToCents(f.monthlyDollars) : null,
    expectedReturnBps: percentToBps(f.returnPercent),
    startMonth: f.startMonth || null,
    currency: "CAD",
    accountIds: f.accountIds,
  };
}

export default function SavingsPage() {
  const query = useQuery(() => getSavingsGoals(), []);
  return (
    <>
      <PageHeading
        title="Savings goals"
        subtitle="Plan a goal two ways — a target date or a monthly contribution — and track progress."
      />
      <QueryBoundary query={query}>
        {(data) => (
          <SavingsView goals={data.goals} accounts={data.accounts} onChanged={query.reload} />
        )}
      </QueryBoundary>
    </>
  );
}

function SavingsView({
  goals,
  accounts,
  onChanged,
}: {
  goals: SavingsGoal[];
  accounts: LinkedAccount[];
  onChanged: () => void;
}) {
  const [form, setForm] = useState<FormState>(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  // Current amount for the live preview: summed linked balances when linked,
  // else the typed amount.
  const linked = accounts.filter((a) => form.accountIds.includes(a.id));
  const resolvedCurrentCents = linked.length
    ? linked.reduce((s, a) => s + (a.balanceCadCents ?? 0), 0)
    : dollarsToCents(form.currentDollars);

  const preview = useMemo<Projection>(
    () =>
      solveSavings({
        targetAmountCents: dollarsToCents(form.targetDollars),
        currentAmountCents: resolvedCurrentCents,
        expectedReturnBps: percentToBps(form.returnPercent),
        startMonth: form.startMonth || thisMonth(),
        mode: form.mode,
        targetDate: form.mode === "target_date" ? form.targetDate || null : null,
        monthlyContributionCents:
          form.mode === "contribution" ? dollarsToCents(form.monthlyDollars) : null,
      }),
    [form, resolvedCurrentCents],
  );

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function onSave() {
    const input = formToInput(form);
    if (input.targetAmountCents <= 0) return;
    if (input.mode === "target_date" && !input.targetDate) return;
    await run(async () => {
      if (editingId != null) await updateSavingsGoal(editingId, input);
      else await createSavingsGoal(input);
    });
    setForm(emptyForm());
    setEditingId(null);
  }

  function onEdit(goal: SavingsGoal) {
    setForm(formFromGoal(goal));
    setEditingId(goal.id);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function onCancelEdit() {
    setForm(emptyForm());
    setEditingId(null);
  }

  return (
    <div className="space-y-4">
      <CanadaNote />

      <Calculator
        form={form}
        setForm={setForm}
        accounts={accounts}
        preview={preview}
        resolvedCurrentCents={resolvedCurrentCents}
        linkedFromAccounts={linked.length > 0}
        editingId={editingId}
        busy={busy}
        onSave={onSave}
        onCancelEdit={onCancelEdit}
      />

      <SavedGoals
        goals={goals}
        busy={busy}
        onEdit={onEdit}
        onDelete={(id) => run(() => deleteSavingsGoal(id))}
      />
    </div>
  );
}

function CanadaNote() {
  return (
    <div
      data-savings-canada-note
      className="bg-muted/50 text-muted-foreground flex items-start gap-2 rounded-md border px-3 py-2 text-xs"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <p>
        In Canada a goal can be held in a TFSA, FHSA or RRSP, each with its own rules and limits.
        This planner is for information only and is not tax or financial advice.
      </p>
    </div>
  );
}

const MODES: { value: SavingsGoalMode; label: string }[] = [
  { value: "target_date", label: "Set a target date" },
  { value: "contribution", label: "Set a monthly contribution" },
];

function Calculator({
  form,
  setForm,
  accounts,
  preview,
  resolvedCurrentCents,
  linkedFromAccounts,
  editingId,
  busy,
  onSave,
  onCancelEdit,
}: {
  form: FormState;
  setForm: (f: FormState) => void;
  accounts: LinkedAccount[];
  preview: Projection;
  resolvedCurrentCents: number;
  linkedFromAccounts: boolean;
  editingId: number | null;
  busy: boolean;
  onSave: () => void;
  onCancelEdit: () => void;
}) {
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm({ ...form, [key]: value });

  function toggleAccount(id: number) {
    const next = form.accountIds.includes(id)
      ? form.accountIds.filter((x) => x !== id)
      : [...form.accountIds, id];
    setForm({ ...form, accountIds: next });
  }

  const targetCents = dollarsToCents(form.targetDollars);
  const canSave = targetCents > 0 && (form.mode !== "target_date" || !!form.targetDate) && !busy;

  return (
    <Card data-savings-calculator>
      <CardHeader className="p-4 pb-2">
        <CardTitle className="text-base">
          {editingId != null ? "Edit goal" : "Plan a goal"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 p-4 pt-2">
        {/* Mode toggle: solve either way. */}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Solve mode">
          {MODES.map((m) => (
            <Button
              key={m.value}
              type="button"
              size="sm"
              variant={form.mode === m.value ? "default" : "outline"}
              aria-pressed={form.mode === m.value}
              onClick={() => set("mode", m.value)}
            >
              {m.label}
            </Button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-3">
          <Field label="Goal name">
            <Input
              aria-label="Goal name"
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              placeholder="e.g. Home down payment"
            />
          </Field>
          <Field label="Target amount">
            <Input
              aria-label="Target amount"
              inputMode="decimal"
              value={form.targetDollars}
              onChange={(e) => set("targetDollars", e.target.value)}
              placeholder="100000.00"
            />
          </Field>
          <Field
            label={linkedFromAccounts ? "Current saved (from accounts)" : "Current amount saved"}
          >
            <Input
              aria-label="Current amount saved"
              inputMode="decimal"
              value={
                linkedFromAccounts ? centsToDollars(resolvedCurrentCents) : form.currentDollars
              }
              onChange={(e) => set("currentDollars", e.target.value)}
              placeholder="0.00"
              disabled={linkedFromAccounts}
            />
          </Field>

          {form.mode === "target_date" ? (
            <Field label="Target date">
              <Input
                aria-label="Target date"
                type="date"
                value={form.targetDate}
                onChange={(e) => set("targetDate", e.target.value)}
              />
            </Field>
          ) : (
            <Field label="Monthly contribution">
              <Input
                aria-label="Monthly contribution"
                inputMode="decimal"
                value={form.monthlyDollars}
                onChange={(e) => set("monthlyDollars", e.target.value)}
                placeholder="500.00"
              />
            </Field>
          )}

          <Field label="Expected annual return %">
            <Input
              aria-label="Expected annual return percent"
              inputMode="decimal"
              value={form.returnPercent}
              onChange={(e) => set("returnPercent", e.target.value)}
              placeholder="0"
            />
          </Field>
          <Field label="Starting month">
            <Input
              aria-label="Starting month"
              type="month"
              value={form.startMonth}
              onChange={(e) => set("startMonth", e.target.value)}
            />
          </Field>
        </div>

        {accounts.length > 0 && (
          <div>
            <p className="text-muted-foreground mb-1 text-xs font-medium uppercase tracking-wide">
              Link accounts (optional)
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {accounts.map((a) => (
                <label key={a.id} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="checkbox"
                    checked={form.accountIds.includes(a.id)}
                    onChange={() => toggleAccount(a.id)}
                    aria-label={`Link ${a.label}`}
                  />
                  <span className="truncate">{a.label}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {formatMoney(a.balanceCadCents, "CAD")}
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        <ResultSummary preview={preview} />

        <ProjectionChart projection={preview} />

        <ProjectionTable projection={preview} />

        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!canSave} onClick={onSave}>
            {editingId != null ? "Update goal" : "Save goal"}
          </Button>
          {editingId != null && (
            <Button type="button" variant="ghost" onClick={onCancelEdit}>
              Cancel
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <Label className="text-muted-foreground text-xs">{label}</Label>
      {children}
    </label>
  );
}

function statusBadge(projection: Projection) {
  switch (projection.status) {
    case "reached":
      return <Badge variant="success">Goal reached</Badge>;
    case "invalid":
      return <Badge variant="warning">Pick a date on or after the start month</Badge>;
    case "impossible":
      return <Badge variant="destructive">Never reached at this contribution</Badge>;
    default:
      return null;
  }
}

function monthsLabel(months: number | null): string {
  if (months == null) return "—";
  const years = Math.floor(months / 12);
  const rem = months % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} yr${years === 1 ? "" : "s"}`);
  if (rem > 0) parts.push(`${rem} mo${rem === 1 ? "" : "s"}`);
  return parts.join(" ") || "0 mos";
}

function ResultSummary({ preview }: { preview: Projection }) {
  const badge = statusBadge(preview);
  return (
    <div data-savings-result className="bg-muted/40 rounded-md border p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">
          {preview.mode === "target_date" ? "Required monthly contribution" : "Time to reach goal"}
        </span>
        {badge}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-4">
        {preview.mode === "target_date" ? (
          <Stat
            label="Monthly contribution"
            value={formatMoney(preview.monthlyContributionCents ?? 0, "CAD")}
            emphasis
          />
        ) : (
          <>
            <Stat label="Time needed" value={monthsLabel(preview.monthsToGoal)} emphasis />
            <Stat
              label="Completion"
              value={preview.completionMonth ? formatMonth(preview.completionMonth) : "—"}
            />
          </>
        )}
        {preview.mode === "target_date" && (
          <Stat label="Months" value={monthsLabel(preview.monthsToGoal)} />
        )}
        <Stat
          label="Total contributions"
          value={formatMoney(preview.totalContributionCents, "CAD")}
        />
        <Stat label="Growth" value={formatMoney(preview.totalGrowthCents, "CAD")} />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  emphasis = false,
}: {
  label: string;
  value: string;
  emphasis?: boolean;
}) {
  return (
    <div>
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className={emphasis ? "text-lg font-semibold tabular-nums" : "font-medium tabular-nums"}>
        {value}
      </div>
    </div>
  );
}

// Projection chart: cumulative contributions (incl. the starting amount) vs
// cumulative growth vs the target line, month by month, in the Bills chart style
// with hover/tap tooltips. Downsampled to keep the columns readable.
function ProjectionChart({ projection }: { projection: Projection }) {
  const sampled = useMemo(() => {
    const rows = projection.rows;
    if (rows.length === 0) return [];
    const stride = Math.max(1, Math.ceil(rows.length / 48));
    const picked = rows.filter((_, idx) => idx % stride === 0);
    if (picked[picked.length - 1] !== rows[rows.length - 1]) picked.push(rows[rows.length - 1]!);
    return picked;
  }, [projection.rows]);

  if (sampled.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        Enter a target and a {projection.mode === "target_date" ? "date" : "contribution"} to see
        the projection.
      </p>
    );
  }

  const principalBase = projection.currentAmountCents;
  const data: GroupedBarDatum[] = sampled.map((r) => ({
    key: r.month,
    label: formatMonth(r.month).replace(" ", "\n"),
    values: {
      contrib: principalBase + r.cumulativeContributionCents,
      growth: r.cumulativeGrowthCents,
      target: projection.targetAmountCents,
    },
  }));

  function renderTooltip(index: number) {
    const r = sampled[index];
    if (!r) return null;
    return (
      <ChartTooltipContent
        title={`Contributions ${formatMoney(principalBase + r.cumulativeContributionCents, "CAD")} · Growth ${formatMoney(r.cumulativeGrowthCents, "CAD")}`}
        period={formatMonth(r.month)}
        amount={formatMoney(r.endingBalanceCents, "CAD")}
        vsPrev={`Target ${formatMoney(projection.targetAmountCents, "CAD")}`}
      />
    );
  }

  return (
    <div>
      <p className="text-muted-foreground mb-1 text-xs font-medium uppercase tracking-wide">
        Projection — contributions vs growth vs target
      </p>
      <GroupedBarChart
        data={data}
        series={[
          { key: "contrib", label: "Contributions", colorIndex: 1 },
          { key: "growth", label: "Growth", colorIndex: 4 },
          { key: "target", label: "Target", colorIndex: 3 },
        ]}
        renderTooltip={renderTooltip}
      />
    </div>
  );
}

function ProjectionTable({ projection }: { projection: Projection }) {
  if (projection.rows.length === 0) return null;
  return (
    <div>
      <p className="text-muted-foreground mb-1 text-xs font-medium uppercase tracking-wide">
        Month by month
      </p>
      <div className="max-h-80 w-full overflow-auto rounded-md border">
        <table className="w-full min-w-[34rem] text-sm">
          <thead className="bg-muted/50 text-muted-foreground sticky top-0 text-left text-xs">
            <tr>
              <th className="px-2 py-1 font-medium">Month</th>
              <th className="px-2 py-1 text-right font-medium">Contribution</th>
              <th className="px-2 py-1 text-right font-medium">Growth</th>
              <th className="px-2 py-1 text-right font-medium">Balance</th>
            </tr>
          </thead>
          <tbody>
            {projection.rows.map((r) => (
              <tr key={r.index} className="border-t">
                <td className="px-2 py-1 tabular-nums">{formatMonth(r.month)}</td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {formatMoney(r.contributionCents, "CAD")}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {formatMoney(r.growthCents, "CAD")}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {formatMoney(r.endingBalanceCents, "CAD")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SavedGoals({
  goals,
  busy,
  onEdit,
  onDelete,
}: {
  goals: SavingsGoal[];
  busy: boolean;
  onEdit: (g: SavingsGoal) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <section data-savings-goals className="space-y-3">
      <h2 className="text-base font-semibold">Saved goals ({goals.length})</h2>
      {goals.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          No saved goals yet. Plan one above and save it to track it here.
        </p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {goals.map((g) => (
            <GoalCard key={g.id} goal={g} busy={busy} onEdit={onEdit} onDelete={onDelete} />
          ))}
        </ul>
      )}
    </section>
  );
}

function trackingBadge(goal: SavingsGoal) {
  if (goal.trackingStatus === "on_track") return <Badge variant="success">On track</Badge>;
  if (goal.trackingStatus === "behind") return <Badge variant="warning">Behind plan</Badge>;
  return null;
}

function GoalCard({
  goal,
  busy,
  onEdit,
  onDelete,
}: {
  goal: SavingsGoal;
  busy: boolean;
  onEdit: (g: SavingsGoal) => void;
  onDelete: (id: number) => void;
}) {
  const pct = goal.targetAmountCents
    ? Math.min(100, Math.round((goal.resolvedCurrentCents / goal.targetAmountCents) * 100))
    : 0;
  const p = goal.projection;

  return (
    <li>
      <Card className="h-full">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="truncate font-medium" title={goal.name}>
                  {goal.name}
                </span>
                {statusBadge(p)}
                {trackingBadge(goal)}
              </div>
              <div className="text-muted-foreground mt-0.5 text-xs">
                {formatMoney(goal.resolvedCurrentCents, goal.currency)} of{" "}
                {formatMoney(goal.targetAmountCents, goal.currency)}
                {goal.linkedFromAccounts ? " · from linked accounts" : ""}
              </div>
            </div>
            <div className="flex gap-1">
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Edit ${goal.name}`}
                disabled={busy}
                onClick={() => onEdit(goal)}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Delete ${goal.name}`}
                disabled={busy}
                onClick={() => onDelete(goal.id)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>

          <div className="bg-muted h-2 w-full overflow-hidden rounded-full">
            <div
              className="bg-primary h-full rounded-full"
              style={{ width: `${pct}%` }}
              aria-label={`${pct}% of target`}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
            {goal.mode === "target_date" ? (
              <Stat
                label="Monthly needed"
                value={formatMoney(p.monthlyContributionCents ?? 0, goal.currency)}
              />
            ) : (
              <Stat
                label="Monthly"
                value={formatMoney(goal.monthlyContributionCents ?? 0, goal.currency)}
              />
            )}
            <Stat label="Time left" value={monthsLabel(p.monthsToGoal)} />
            <Stat
              label="Completion"
              value={p.completionMonth ? formatMonth(p.completionMonth) : "—"}
            />
          </div>

          {goal.linkedAccounts.length > 0 && (
            <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {goal.linkedAccounts.map((a) => (
                <span key={a.id} className="truncate">
                  {a.label}: {compactMoney(a.balanceCadCents ?? 0, "CAD")}
                </span>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </li>
  );
}

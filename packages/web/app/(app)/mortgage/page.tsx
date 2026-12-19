"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

import {
  calculateMortgage,
  deleteScenario,
  getMortgagePrefill,
  getScenarios,
  saveScenario,
} from "@/lib/mortgage";
import {
  FREQUENCY_LABELS,
  type MortgageInput,
  type MortgagePrefill,
  type MortgageResult,
  type MortgageRun,
  type MortgageScenario,
  type PaymentFrequency,
  type RateStep,
} from "@/lib/mortgage-types";
import { compactMoney, formatDate, formatMoney } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { LineChart, type LinePoint } from "@/components/charts/line-chart";
import { ChartTooltipContent } from "@/components/charts/chart-tooltip";
import { StackedBarChart, colorFor } from "@/components/charts/stacked-bar-chart";

// ---------------------------------------------------------------------------
// Form state: dollars / percents as the user types them; converted to the
// cents-based MortgageInput for the API.
// ---------------------------------------------------------------------------
interface FormState {
  principal: string; // dollars
  annualRatePercent: string;
  rateType: "fixed" | "variable";
  compounding: "semi_annual" | "monthly";
  amortizationYears: string;
  amortizationMonths: string;
  paymentFrequency: PaymentFrequency;
  termYears: string;
  startDate: string;
  rateChangeMode: "recalculate" | "hold";
  rateSchedule: RateStep[];
  // Prepayments
  extraPerPayment: string; // dollars
  paymentIncreaseType: "amount" | "percent";
  paymentIncreaseValue: string;
  annualLumpAmount: string; // dollars
  annualLumpMonth: string;
  oneOffs: { date: string; amount: string }[];
  // Privilege limits
  annualPrepaymentPercent: string;
  paymentIncreaseLimitPercent: string;
}

const DEFAULT_FORM: FormState = {
  principal: "450000",
  annualRatePercent: "5",
  rateType: "fixed",
  compounding: "semi_annual",
  amortizationYears: "25",
  amortizationMonths: "0",
  paymentFrequency: "monthly",
  termYears: "5",
  startDate: "2026-01-01",
  rateChangeMode: "recalculate",
  rateSchedule: [],
  extraPerPayment: "",
  paymentIncreaseType: "amount",
  paymentIncreaseValue: "",
  annualLumpAmount: "",
  annualLumpMonth: "1",
  oneOffs: [],
  annualPrepaymentPercent: "",
  paymentIncreaseLimitPercent: "",
};

const dollarsToCents = (s: string): number => Math.round((Number(s) || 0) * 100);
const num = (s: string): number => Number(s) || 0;

function buildInput(f: FormState): MortgageInput {
  const prepayments: MortgageInput["prepayments"] = {};
  if (dollarsToCents(f.extraPerPayment) > 0)
    prepayments.extraPerPaymentCents = dollarsToCents(f.extraPerPayment);
  if (num(f.paymentIncreaseValue) > 0)
    prepayments.paymentIncrease = {
      type: f.paymentIncreaseType,
      value:
        f.paymentIncreaseType === "amount"
          ? dollarsToCents(f.paymentIncreaseValue)
          : num(f.paymentIncreaseValue),
    };
  if (dollarsToCents(f.annualLumpAmount) > 0)
    prepayments.annualLumpSum = {
      amountCents: dollarsToCents(f.annualLumpAmount),
      month: Number(f.annualLumpMonth) || 1,
    };
  const oneOffs = f.oneOffs
    .filter((o) => o.date && dollarsToCents(o.amount) > 0)
    .map((o) => ({ date: o.date, amountCents: dollarsToCents(o.amount) }));
  if (oneOffs.length > 0) prepayments.oneOffLumpSums = oneOffs;

  const privilegeLimits: MortgageInput["privilegeLimits"] = {};
  if (num(f.annualPrepaymentPercent) > 0)
    privilegeLimits.annualPrepaymentPercent = num(f.annualPrepaymentPercent);
  if (num(f.paymentIncreaseLimitPercent) > 0)
    privilegeLimits.paymentIncreasePercent = num(f.paymentIncreaseLimitPercent);

  return {
    principalCents: dollarsToCents(f.principal),
    annualRatePercent: num(f.annualRatePercent),
    rateType: f.rateType,
    compounding: f.rateType === "fixed" ? "semi_annual" : f.compounding,
    amortizationYears: Math.round(num(f.amortizationYears)),
    amortizationMonths: Math.round(num(f.amortizationMonths)),
    paymentFrequency: f.paymentFrequency,
    termYears: num(f.termYears) || 5,
    startDate: f.startDate,
    rateSchedule:
      f.rateType === "variable" && f.rateSchedule.length > 0 ? f.rateSchedule : undefined,
    rateChangeMode: f.rateChangeMode,
    prepayments: Object.keys(prepayments).length > 0 ? prepayments : undefined,
    privilegeLimits: Object.keys(privilegeLimits).length > 0 ? privilegeLimits : undefined,
  };
}

function formFromInput(input: MortgageInput): FormState {
  return {
    ...DEFAULT_FORM,
    principal: String(Math.round(input.principalCents / 100)),
    annualRatePercent: String(input.annualRatePercent),
    rateType: input.rateType,
    compounding: input.compounding,
    amortizationYears: String(input.amortizationYears),
    amortizationMonths: String(input.amortizationMonths),
    paymentFrequency: input.paymentFrequency,
    termYears: String(input.termYears),
    startDate: input.startDate,
    rateChangeMode: input.rateChangeMode ?? "recalculate",
    rateSchedule: input.rateSchedule ?? [],
  };
}

const MONTHS_PER_YEAR = 12;

export default function MortgagePage() {
  const refs = useQuery(() => Promise.all([getMortgagePrefill(), getScenarios()]), []);
  return (
    <>
      <PageHeading
        title="Mortgage calculator"
        subtitle="Canadian amortization — fixed rates compound semi-annually. Model variable-rate schedules and prepayments, and compare scenarios."
      />
      <QueryBoundary query={refs}>
        {([prefill, scenarios]) => <MortgageView prefill={prefill} initialScenarios={scenarios} />}
      </QueryBoundary>
    </>
  );
}

function MortgageView({
  prefill,
  initialScenarios,
}: {
  prefill: MortgagePrefill;
  initialScenarios: MortgageScenario[];
}) {
  const [form, setForm] = useState<FormState>(DEFAULT_FORM);
  const [scenarios, setScenarios] = useState<MortgageScenario[]>(initialScenarios);
  const [scenarioName, setScenarioName] = useState("");

  // Debounce the serialized input so typing doesn't hammer the API.
  const input = useMemo(() => buildInput(form), [form]);
  const [applied, setApplied] = useState<MortgageInput>(input);
  useEffect(() => {
    const t = setTimeout(() => setApplied(input), 250);
    return () => clearTimeout(t);
  }, [input]);

  const calc = useQuery(() => calculateMortgage(applied), [JSON.stringify(applied)]);

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  function usePrefill() {
    if (!prefill.available) return;
    set({
      principal:
        prefill.remainingBalanceCents != null
          ? String(Math.round(prefill.remainingBalanceCents / 100))
          : form.principal,
      annualRatePercent:
        prefill.annualRatePercent != null
          ? String(prefill.annualRatePercent)
          : form.annualRatePercent,
    });
  }

  async function onSave() {
    const name = scenarioName.trim();
    if (!name) return;
    const saved = await saveScenario(name, input);
    setScenarios((s) => [saved, ...s]);
    setScenarioName("");
  }

  async function onDelete(id: number) {
    await deleteScenario(id);
    setScenarios((s) => s.filter((x) => x.id !== id));
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
      <InputsPanel
        form={form}
        set={set}
        prefill={prefill}
        onUsePrefill={usePrefill}
        scenarios={scenarios}
        scenarioName={scenarioName}
        onScenarioName={setScenarioName}
        onSave={onSave}
        onLoad={(s) => setForm(formFromInput(s.input))}
        onDelete={onDelete}
      />
      <div className="min-w-0">
        <QueryBoundary query={calc}>
          {(result) => <Results result={result} form={form} />}
        </QueryBoundary>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function InputsPanel({
  form,
  set,
  prefill,
  onUsePrefill,
  scenarios,
  scenarioName,
  onScenarioName,
  onSave,
  onLoad,
  onDelete,
}: {
  form: FormState;
  set: (patch: Partial<FormState>) => void;
  prefill: MortgagePrefill;
  onUsePrefill: () => void;
  scenarios: MortgageScenario[];
  scenarioName: string;
  onScenarioName: (v: string) => void;
  onSave: () => void;
  onLoad: (s: MortgageScenario) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <div className="space-y-4 lg:sticky lg:top-4 lg:self-start">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Mortgage</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {prefill.available && (
            <div className="bg-muted/50 flex flex-col gap-2 rounded-md border p-2 text-xs">
              <span className="text-muted-foreground">
                Found a mortgage account{prefill.accountLabel ? ` (${prefill.accountLabel})` : ""}.
              </span>
              <Button size="sm" variant="outline" onClick={onUsePrefill}>
                Use my mortgage
              </Button>
            </div>
          )}
          <Field label="Principal / balance ($)">
            <Input
              type="number"
              inputMode="decimal"
              value={form.principal}
              onChange={(e) => set({ principal: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Annual rate (%)">
              <Input
                type="number"
                step="0.01"
                value={form.annualRatePercent}
                onChange={(e) => set({ annualRatePercent: e.target.value })}
              />
            </Field>
            <Field label="Rate type">
              <Select
                value={form.rateType}
                onChange={(e) => set({ rateType: e.target.value as FormState["rateType"] })}
              >
                <option value="fixed">Fixed</option>
                <option value="variable">Variable</option>
              </Select>
            </Field>
          </div>
          {form.rateType === "fixed" ? (
            <p className="text-muted-foreground text-[11px]">
              Fixed rates compound semi-annually (Canadian rule).
            </p>
          ) : (
            <Field label="Compounding">
              <Select
                value={form.compounding}
                onChange={(e) => set({ compounding: e.target.value as FormState["compounding"] })}
              >
                <option value="semi_annual">Semi-annual (default)</option>
                <option value="monthly">Monthly</option>
              </Select>
              <span className="text-muted-foreground text-[11px]">
                Lenders vary; most use semi-annual.
              </span>
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Amortization (years)">
              <Input
                type="number"
                value={form.amortizationYears}
                onChange={(e) => set({ amortizationYears: e.target.value })}
              />
            </Field>
            <Field label="+ months">
              <Input
                type="number"
                min="0"
                max="11"
                value={form.amortizationMonths}
                onChange={(e) => set({ amortizationMonths: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Payment frequency">
            <Select
              value={form.paymentFrequency}
              onChange={(e) => set({ paymentFrequency: e.target.value as PaymentFrequency })}
            >
              {(Object.keys(FREQUENCY_LABELS) as PaymentFrequency[]).map((f) => (
                <option key={f} value={f}>
                  {FREQUENCY_LABELS[f]}
                </option>
              ))}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Term (years)">
              <Input
                type="number"
                value={form.termYears}
                onChange={(e) => set({ termYears: e.target.value })}
              />
            </Field>
            <Field label="Start date">
              <Input
                type="date"
                value={form.startDate}
                onChange={(e) => set({ startDate: e.target.value })}
              />
            </Field>
          </div>
        </CardContent>
      </Card>

      {form.rateType === "variable" && <RateScheduleCard form={form} set={set} />}

      <PrepaymentsCard form={form} set={set} />
      <PrivilegeCard form={form} set={set} />
      <ScenariosCard
        scenarios={scenarios}
        scenarioName={scenarioName}
        onScenarioName={onScenarioName}
        onSave={onSave}
        onLoad={onLoad}
        onDelete={onDelete}
      />
    </div>
  );
}

function RateScheduleCard({
  form,
  set,
}: {
  form: FormState;
  set: (patch: Partial<FormState>) => void;
}) {
  const steps = form.rateSchedule;
  const update = (i: number, patch: Partial<RateStep>) =>
    set({ rateSchedule: steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s)) });
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Rate schedule</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <p className="text-muted-foreground text-[11px]">
          Set the rate from a given amortization year (e.g. 5.2% yr 1, 4.7% yr 2, 4.2% yr 3+).
        </p>
        {steps.map((s, i) => (
          <div key={i} className="flex items-end gap-2">
            <Field label="From year">
              <Input
                type="number"
                min="1"
                className="w-20"
                value={String(s.fromYear)}
                onChange={(e) => update(i, { fromYear: Number(e.target.value) || 1 })}
              />
            </Field>
            <Field label="Rate (%)">
              <Input
                type="number"
                step="0.01"
                className="w-24"
                value={String(s.annualRatePercent)}
                onChange={(e) => update(i, { annualRatePercent: Number(e.target.value) || 0 })}
              />
            </Field>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove rate step ${i + 1}`}
              onClick={() => set({ rateSchedule: steps.filter((_, idx) => idx !== i) })}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              set({
                rateSchedule: [
                  ...steps,
                  {
                    fromYear: steps.length + 1,
                    annualRatePercent: num(form.annualRatePercent),
                  },
                ],
              })
            }
          >
            <Plus className="mr-1 h-4 w-4" /> Add rate step
          </Button>
          <Field label="On change">
            <Select
              value={form.rateChangeMode}
              onChange={(e) =>
                set({ rateChangeMode: e.target.value as FormState["rateChangeMode"] })
              }
            >
              <option value="recalculate">Recalculate payment</option>
              <option value="hold">Hold payment (stretch)</option>
            </Select>
          </Field>
        </div>
      </CardContent>
    </Card>
  );
}

function PrepaymentsCard({
  form,
  set,
}: {
  form: FormState;
  set: (patch: Partial<FormState>) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Prepayments / pay faster</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Field label="Extra per payment ($)">
          <Input
            type="number"
            value={form.extraPerPayment}
            onChange={(e) => set({ extraPerPayment: e.target.value })}
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Increase payment by">
            <Select
              value={form.paymentIncreaseType}
              onChange={(e) =>
                set({ paymentIncreaseType: e.target.value as FormState["paymentIncreaseType"] })
              }
            >
              <option value="amount">$ amount</option>
              <option value="percent">% percent</option>
            </Select>
          </Field>
          <Field label={form.paymentIncreaseType === "amount" ? "Amount ($)" : "Percent (%)"}>
            <Input
              type="number"
              value={form.paymentIncreaseValue}
              onChange={(e) => set({ paymentIncreaseValue: e.target.value })}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Annual lump sum ($)">
            <Input
              type="number"
              value={form.annualLumpAmount}
              onChange={(e) => set({ annualLumpAmount: e.target.value })}
            />
          </Field>
          <Field label="In month">
            <Select
              value={form.annualLumpMonth}
              onChange={(e) => set({ annualLumpMonth: e.target.value })}
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                <option key={m} value={m}>
                  {new Date(2000, m - 1, 1).toLocaleDateString("en-CA", { month: "short" })}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="space-y-2">
          <span className="text-muted-foreground text-xs">One-off lump sums</span>
          {form.oneOffs.map((o, i) => (
            <div key={i} className="flex items-end gap-2">
              <Field label="Date">
                <Input
                  type="date"
                  value={o.date}
                  onChange={(e) =>
                    set({
                      oneOffs: form.oneOffs.map((x, idx) =>
                        idx === i ? { ...x, date: e.target.value } : x,
                      ),
                    })
                  }
                />
              </Field>
              <Field label="Amount ($)">
                <Input
                  type="number"
                  className="w-28"
                  value={o.amount}
                  onChange={(e) =>
                    set({
                      oneOffs: form.oneOffs.map((x, idx) =>
                        idx === i ? { ...x, amount: e.target.value } : x,
                      ),
                    })
                  }
                />
              </Field>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove lump sum ${i + 1}`}
                onClick={() => set({ oneOffs: form.oneOffs.filter((_, idx) => idx !== i) })}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              set({ oneOffs: [...form.oneOffs, { date: form.startDate, amount: "" }] })
            }
          >
            <Plus className="mr-1 h-4 w-4" /> Add lump sum
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function PrivilegeCard({
  form,
  set,
}: {
  form: FormState;
  set: (patch: Partial<FormState>) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Prepayment privilege (optional)</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-2">
        <Field label="Annual prepayment (% of original)">
          <Input
            type="number"
            placeholder="e.g. 15"
            value={form.annualPrepaymentPercent}
            onChange={(e) => set({ annualPrepaymentPercent: e.target.value })}
          />
        </Field>
        <Field label="Payment increase limit (%)">
          <Input
            type="number"
            placeholder="e.g. 20"
            value={form.paymentIncreaseLimitPercent}
            onChange={(e) => set({ paymentIncreaseLimitPercent: e.target.value })}
          />
        </Field>
      </CardContent>
    </Card>
  );
}

function ScenariosCard({
  scenarios,
  scenarioName,
  onScenarioName,
  onSave,
  onLoad,
  onDelete,
}: {
  scenarios: MortgageScenario[];
  scenarioName: string;
  onScenarioName: (v: string) => void;
  onSave: () => void;
  onLoad: (s: MortgageScenario) => void;
  onDelete: (id: number) => void;
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Saved scenarios</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex items-center gap-2">
          <Input
            aria-label="Scenario name"
            placeholder="Name this scenario"
            className="h-9"
            value={scenarioName}
            onChange={(e) => onScenarioName(e.target.value)}
          />
          <Button size="sm" disabled={!scenarioName.trim()} onClick={onSave}>
            Save
          </Button>
        </div>
        {scenarios.length === 0 ? (
          <p className="text-muted-foreground text-xs">No saved scenarios yet.</p>
        ) : (
          <ul className="space-y-1">
            {scenarios.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-2 text-sm">
                <button
                  type="button"
                  className="truncate text-left hover:underline"
                  onClick={() => onLoad(s)}
                >
                  {s.name}
                </button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Delete ${s.name}`}
                  onClick={() => onDelete(s.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------
function monthsToSpan(months: number): string {
  const y = Math.floor(months / MONTHS_PER_YEAR);
  const m = months % MONTHS_PER_YEAR;
  const parts: string[] = [];
  if (y > 0) parts.push(`${y} yr${y === 1 ? "" : "s"}`);
  if (m > 0) parts.push(`${m} mo`);
  return parts.length ? parts.join(" ") : "0 mo";
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border p-3">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="text-muted-foreground text-xs">{sub}</div>}
    </div>
  );
}

function Results({ result, form }: { result: MortgageResult; form: FormState }) {
  const active = result.withPrepayments ?? result.baseline;
  const termYears = num(form.termYears) || 5;

  return (
    <div className="space-y-4" data-mortgage-results>
      <div className="grid gap-3 sm:grid-cols-2 [&>*]:min-w-0 xl:grid-cols-3">
        <Stat
          label={`Regular payment (${FREQUENCY_LABELS[result.baseline.paymentFrequency]})`}
          value={formatMoney(result.baseline.regularPaymentCents)}
          sub={`${result.baseline.periodsPerYear}×/year`}
        />
        <Stat
          label="Total paid"
          value={formatMoney(result.baseline.totalPaidCents)}
          sub={`${result.baseline.numberOfPayments} payments`}
        />
        <Stat label="Total interest" value={formatMoney(result.baseline.totalInterestCents)} />
        <Stat
          label="Payoff date"
          value={formatDate(result.baseline.payoffDate)}
          sub={monthsToSpan(result.baseline.payoffMonths)}
        />
        <Stat
          label={`Balance at end of term (${termYears} yr)`}
          value={formatMoney(result.baseline.balanceAtEndOfTermCents)}
        />
        <Stat
          label={`Interest over term (${termYears} yr)`}
          value={formatMoney(result.baseline.interestToEndOfTermCents)}
        />
      </div>

      {result.baseline.amortizationExceeded && (
        <Card>
          <CardContent className="p-3 text-sm text-amber-600">
            The held payment no longer covers the interest at the higher rate; the balance would not
            amortize. Increase the payment or switch to “Recalculate payment”.
          </CardContent>
        </Card>
      )}

      {result.privilegeWarnings.length > 0 && (
        <Card className="border-amber-400">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-amber-600">
              Prepayment privilege exceeded
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {result.privilegeWarnings.map((w, i) => (
              <p key={i} className="text-sm text-amber-700">
                {w.message}
              </p>
            ))}
          </CardContent>
        </Card>
      )}

      {result.withPrepayments && result.comparison && <ComparisonCard result={result} />}

      <BalanceChartCard run={active} />
      <PrincipalInterestCard run={active} />
      <ScheduleCard run={active} />
    </div>
  );
}

function ComparisonCard({ result }: { result: MortgageResult }) {
  const { baseline, withPrepayments: wp, comparison: c } = result;
  if (!wp || !c) return null;
  const rows: { label: string; base: string; prepay: string }[] = [
    {
      label: "Total interest",
      base: formatMoney(baseline.totalInterestCents),
      prepay: formatMoney(wp.totalInterestCents),
    },
    {
      label: "Total paid",
      base: formatMoney(baseline.totalPaidCents),
      prepay: formatMoney(wp.totalPaidCents),
    },
    {
      label: "Payoff date",
      base: formatDate(baseline.payoffDate),
      prepay: formatDate(wp.payoffDate),
    },
    {
      label: "Payments",
      base: String(baseline.numberOfPayments),
      prepay: String(wp.numberOfPayments),
    },
  ];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Baseline vs with prepayments</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Stat label="Interest saved" value={formatMoney(c.interestSavedCents)} />
          <Stat label="Time saved" value={monthsToSpan(Math.max(0, c.monthsSaved))} />
          <Stat label="New payoff date" value={formatDate(c.newPayoffDate)} />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[28rem] text-sm">
            <thead className="text-muted-foreground border-b text-left text-xs">
              <tr>
                <th className="py-1 pr-2 font-medium">Metric</th>
                <th className="py-1 pr-2 text-right font-medium">Baseline</th>
                <th className="py-1 text-right font-medium">With prepayments</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-b last:border-0">
                  <td className="py-1 pr-2">{r.label}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">{r.base}</td>
                  <td className="py-1 text-right tabular-nums">{r.prepay}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

// Year-end balance points for the trend line.
function yearEndPoints(run: MortgageRun): LinePoint[] {
  const byYear = new Map<string, number>();
  for (const e of run.schedule) byYear.set(e.date.slice(0, 4), e.balanceCents);
  return [...byYear.entries()].map(([year, balance]) => ({
    label: year,
    value: Math.round(balance / 100),
  }));
}

function BalanceChartCard({ run }: { run: MortgageRun }) {
  const points = yearEndPoints(run);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Balance over time</CardTitle>
      </CardHeader>
      <CardContent>
        <LineChart
          points={points}
          formatValue={(v) => formatMoney(v * 100)}
          renderTooltip={(i) => (
            <ChartTooltipContent
              period={points[i]!.label}
              amount={formatMoney(points[i]!.value * 100)}
            />
          )}
        />
      </CardContent>
    </Card>
  );
}

// Principal vs interest paid per year (stacked bars).
function PrincipalInterestCard({ run }: { run: MortgageRun }) {
  const byYear = new Map<string, { principal: number; interest: number }>();
  for (const e of run.schedule) {
    const y = e.date.slice(0, 4);
    const acc = byYear.get(y) ?? { principal: 0, interest: 0 };
    acc.principal += e.principalCents + e.prepaymentCents;
    acc.interest += e.interestCents;
    byYear.set(y, acc);
  }
  const columns = [...byYear.entries()].map(([year, v]) => ({
    label: year,
    segments: [
      { key: "principal", label: "Principal", value: Math.round(v.principal / 100) },
      { key: "interest", label: "Interest", value: Math.round(v.interest / 100) },
    ],
  }));
  const legend = [
    { key: "principal", label: "Principal" },
    { key: "interest", label: "Interest" },
  ];
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Principal vs interest by year</CardTitle>
      </CardHeader>
      <CardContent>
        <StackedBarChart
          columns={columns}
          legend={legend}
          formatValue={(v) => compactMoney(v * 100)}
        />
        <span className="sr-only" style={{ color: colorFor(0) }} />
      </CardContent>
    </Card>
  );
}

function ScheduleCard({ run }: { run: MortgageRun }) {
  const [showAll, setShowAll] = useState(false);
  const rows = showAll ? run.schedule : run.schedule.slice(0, 24);
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between pb-2">
        <CardTitle className="text-base">Amortization schedule</CardTitle>
        <Button size="sm" variant="outline" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Show first 24" : `Show all ${run.schedule.length}`}
        </Button>
      </CardHeader>
      <CardContent>
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full min-w-[40rem] text-sm">
            <thead className="bg-background text-muted-foreground sticky top-0 border-b text-left text-xs">
              <tr>
                <th className="py-1 pr-2 font-medium">#</th>
                <th className="py-1 pr-2 font-medium">Date</th>
                <th className="py-1 pr-2 text-right font-medium">Payment</th>
                <th className="py-1 pr-2 text-right font-medium">Interest</th>
                <th className="py-1 pr-2 text-right font-medium">Principal</th>
                <th className="py-1 pr-2 text-right font-medium">Prepay</th>
                <th className="py-1 text-right font-medium">Balance</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.index} className="border-b last:border-0">
                  <td className="py-1 pr-2 tabular-nums">{e.index}</td>
                  <td className="py-1 pr-2 tabular-nums">{e.date}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {formatMoney(e.paymentCents)}
                  </td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {formatMoney(e.interestCents)}
                  </td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {formatMoney(e.principalCents)}
                  </td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {e.prepaymentCents > 0 ? formatMoney(e.prepaymentCents) : "—"}
                  </td>
                  <td className="py-1 text-right tabular-nums">{formatMoney(e.balanceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}

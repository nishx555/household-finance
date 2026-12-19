"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { getCategories, getOwnerLabels, patchTransaction } from "@/lib/api";
import {
  classifyPayer,
  deletePayerAlias,
  getIncome,
  getPayerAliases,
  mergePayers,
} from "@/lib/income";
import type { Category, OwnerLabels } from "@/lib/types";
import type {
  IncomeClass,
  IncomeFilters,
  IncomePayer,
  IncomeResponse,
  PayerAlias,
  SalaryByAccountRow,
} from "@/lib/income-types";
import { compactMoney, formatDate, formatMoney, ownerLabel } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { SeriesChartCard } from "@/components/series-chart-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

const ALL_CLASSES: { value: IncomeClass; label: string }[] = [
  { value: "salary", label: "Salary/Payroll" },
  { value: "business_revenue", label: "Business revenue" },
  { value: "government", label: "Government" },
  { value: "interest_dividends", label: "Interest/Dividends" },
  { value: "insurance_reimbursement", label: "Insurance/benefit reimbursement" },
  { value: "refund_reversal", label: "Refund/reversal" },
  { value: "miscellaneous", label: "Miscellaneous" },
  { value: "cash_deposit", label: "Cash deposit" },
  { value: "own_transfer", label: "Own-account transfer" },
  { value: "needs_review", label: "Needs review" },
];

export default function IncomePage() {
  const [filters, setFilters] = useState<IncomeFilters>({});
  const query = useQuery(
    () => Promise.all([getIncome(filters), getCategories(), getOwnerLabels(), getPayerAliases()]),
    [JSON.stringify(filters)],
  );

  return (
    <>
      <PageHeading
        title="Income breakdown"
        subtitle="Every incoming credit, grouped by payer, with an auto-interpretation you can confirm."
      />
      <QueryBoundary query={query}>
        {([income, categories, ownerLabels, aliases]) => (
          <IncomeView
            income={income}
            categories={categories}
            ownerLabels={ownerLabels}
            aliases={aliases}
            filters={filters}
            onFilters={setFilters}
            onChanged={query.reload}
          />
        )}
      </QueryBoundary>
    </>
  );
}

function confidenceVariant(c: string): "success" | "secondary" | "warning" {
  if (c === "high") return "success";
  if (c === "medium") return "secondary";
  return "warning";
}

function IncomeView({
  income,
  categories,
  ownerLabels,
  aliases,
  filters,
  onFilters,
  onChanged,
}: {
  income: IncomeResponse;
  categories: Category[];
  ownerLabels: OwnerLabels;
  aliases: PayerAlias[];
  filters: IncomeFilters;
  onFilters: (f: IncomeFilters) => void;
  onChanged: () => void;
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [mergeName, setMergeName] = useState("");
  const [busy, setBusy] = useState(false);

  const aliasById = useMemo(() => new Map(aliases.map((a) => [a.id, a])), [aliases]);

  // Normalised member strings for a payer group (used to target classify/merge).
  function payerStrings(p: IncomePayer): string[] {
    if (p.aliasId !== null) {
      const alias = aliasById.get(p.aliasId);
      if (alias && alias.strings.length > 0) return alias.strings;
    }
    return [p.key];
  }

  const selectedKeys = Object.entries(selected)
    .filter(([, v]) => v)
    .map(([k]) => k);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    try {
      await fn();
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function onMerge() {
    const name = mergeName.trim();
    if (!name || selectedKeys.length === 0) return;
    const strings = selectedKeys.flatMap((k) => {
      const p = income.payers.find((x) => x.key === k);
      return p ? payerStrings(p) : [];
    });
    await run(() => mergePayers(name, strings));
    setSelected({});
    setMergeName("");
  }

  return (
    <div className="space-y-4">
      <Filters income={income} ownerLabels={ownerLabels} filters={filters} onFilters={onFilters} />

      <SalaryByAccountCard rows={income.salaryByAccount} ownerLabels={ownerLabels} />

      {selectedKeys.length > 0 && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-2 p-3">
            <span className="text-sm">
              Merge {selectedKeys.length} payer{selectedKeys.length === 1 ? "" : "s"} into one named
              payer:
            </span>
            <Input
              aria-label="Merged payer name"
              value={mergeName}
              onChange={(e) => setMergeName(e.target.value)}
              placeholder="Named payer"
              className="h-9 w-48"
            />
            <Button size="sm" disabled={busy || !mergeName.trim()} onClick={onMerge}>
              Merge
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected({})}>
              Clear
            </Button>
          </CardContent>
        </Card>
      )}

      {income.payers.length === 0 ? (
        <p className="text-muted-foreground text-sm">No payers match these filters.</p>
      ) : (
        <ul className="space-y-3" data-income-payers>
          {income.payers.map((p) => (
            <PayerCard
              key={p.key}
              payer={p}
              categories={categories}
              ownerLabels={ownerLabels}
              selected={selected[p.key] ?? false}
              busy={busy}
              onSelect={(v) => setSelected((s) => ({ ...s, [p.key]: v }))}
              onClassify={(categoryId, markTransfer) =>
                run(() =>
                  classifyPayer({
                    payerKey: p.key,
                    strings: payerStrings(p),
                    categoryId,
                    markTransfer,
                  }),
                )
              }
              onOverride={(id, patch) => run(() => patchTransaction(id, patch))}
            />
          ))}
        </ul>
      )}

      <AliasesCard
        aliases={aliases}
        busy={busy}
        onDelete={(id) => run(() => deletePayerAlias(id))}
      />
    </div>
  );
}

function Filters({
  income,
  ownerLabels,
  filters,
  onFilters,
}: {
  income: IncomeResponse;
  ownerLabels: OwnerLabels;
  filters: IncomeFilters;
  onFilters: (f: IncomeFilters) => void;
}) {
  const owners: ("person_a" | "person_b" | "joint" | "corp")[] = [
    "person_a",
    "person_b",
    "joint",
    "corp",
  ];
  return (
    <Card>
      <CardContent className="flex flex-wrap items-end gap-3 p-3">
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Class</span>
          <Select
            aria-label="Filter by class"
            className="w-56"
            value={filters.class ?? ""}
            onChange={(e) =>
              onFilters({
                ...filters,
                class: (e.target.value || undefined) as IncomeClass | undefined,
              })
            }
          >
            <option value="">All classes</option>
            {ALL_CLASSES.map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Account</span>
          <Select
            aria-label="Filter by account owner"
            className="w-40"
            value={filters.owner ?? ""}
            onChange={(e) =>
              onFilters({
                ...filters,
                owner: (e.target.value || undefined) as IncomeFilters["owner"],
              })
            }
          >
            <option value="">All accounts</option>
            {owners.map((o) => (
              <option key={o} value={o}>
                {ownerLabel(o, ownerLabels)}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Year</span>
          <Select
            aria-label="Filter by year"
            className="w-28"
            value={filters.year ?? ""}
            onChange={(e) =>
              onFilters({ ...filters, year: e.target.value ? Number(e.target.value) : undefined })
            }
          >
            <option value="">All years</option>
            {income.years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </label>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant={filters.needsReview ? "default" : "outline"}
            aria-pressed={filters.needsReview ?? false}
            onClick={() => onFilters({ ...filters, needsReview: !filters.needsReview })}
          >
            Needs review
          </Button>
          <Button
            type="button"
            size="sm"
            variant={filters.uncategorised ? "default" : "outline"}
            aria-pressed={filters.uncategorised ?? false}
            onClick={() => onFilters({ ...filters, uncategorised: !filters.uncategorised })}
          >
            Uncategorised
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function SalaryByAccountCard({
  rows,
  ownerLabels,
}: {
  rows: SalaryByAccountRow[];
  ownerLabels: OwnerLabels;
}) {
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Salary by payer &amp; account</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.map((r) => (
          <div key={`${r.owner}:${r.isBusiness}`}>
            <div className="flex items-center justify-between text-sm font-medium">
              <span>
                {ownerLabel(r.owner, ownerLabels)}
                {r.isBusiness ? " · Business" : ""}
              </span>
              <span className="tabular-nums">{formatMoney(r.totalCadCents, "CAD")}</span>
            </div>
            <ul className="text-muted-foreground mt-1 space-y-0.5 text-sm">
              {r.payers.map((p) => (
                <li key={p.payer} className="flex items-center justify-between">
                  <span className="truncate">{p.payer}</span>
                  <span className="tabular-nums">{formatMoney(p.cadCents, "CAD")}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function PayerCard({
  payer,
  categories,
  ownerLabels,
  selected,
  busy,
  onSelect,
  onClassify,
  onOverride,
}: {
  payer: IncomePayer;
  categories: Category[];
  ownerLabels: OwnerLabels;
  selected: boolean;
  busy: boolean;
  onSelect: (v: boolean) => void;
  onClassify: (categoryId: number | null | undefined, markTransfer?: boolean) => void;
  onOverride: (id: number, patch: { categoryId?: number | null; isTransfer?: boolean }) => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <li>
      <Card>
        <CardContent className="space-y-3 p-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <button
              type="button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
              className="flex min-w-0 items-start gap-1.5 text-left"
            >
              {open ? (
                <ChevronDown className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <ChevronRight className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <span className="min-w-0">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium" title={payer.payer}>
                    {payer.payer}
                  </span>
                  <Badge variant={confidenceVariant(payer.interpretation.confidence)}>
                    {payer.interpretation.label}
                  </Badge>
                  <span className="text-muted-foreground text-xs">
                    {payer.interpretation.confidence} confidence
                  </span>
                  {payer.needsReview && <Badge variant="warning">Needs review</Badge>}
                  {payer.uncategorised && <Badge variant="outline">Uncategorised</Badge>}
                </span>
                <span className="text-muted-foreground mt-0.5 block text-xs">
                  {payer.interpretation.reason}
                </span>
                <span className="text-muted-foreground mt-0.5 block text-xs">
                  {payer.txnCount} txns · {formatDate(payer.firstDate)} –{" "}
                  {formatDate(payer.lastDate)}
                </span>
              </span>
            </button>
            <div className="text-right">
              <div className="font-semibold tabular-nums">
                {formatMoney(payer.totalCadCents, "CAD")}
              </div>
              <label className="text-muted-foreground mt-1 flex items-center justify-end gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={(e) => onSelect(e.target.checked)}
                  aria-label={`Select ${payer.payer} to merge`}
                />
                Merge
              </label>
            </div>
          </div>

          {/* Bulk actions for the whole payer group. */}
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label={`Set category for ${payer.payer}`}
              className="w-48"
              value={payer.categoryId ?? ""}
              disabled={busy}
              onChange={(e) =>
                onClassify(e.target.value ? Number(e.target.value) : null, undefined)
              }
            >
              <option value="">Set category…</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onClassify(undefined, true)}
            >
              Mark as transfer
            </Button>
          </div>

          <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {payer.byAccount.map((a) => (
              <span key={`${a.owner}:${a.isBusiness}`}>
                {ownerLabel(a.owner, ownerLabels)}
                {a.isBusiness ? " · Business" : ""}: {formatMoney(a.cadCents, "CAD")}
              </span>
            ))}
          </div>

          {open && (
            <div className="space-y-3 border-t pt-3">
              <SeriesChartCard
                series={{
                  key: `income:${payer.key}`,
                  label: payer.payer,
                  categoryId: payer.categoryId,
                  search: payer.rawStrings[0] ?? payer.payer,
                  points: payer.monthly.map((m) => ({ month: m.month, amountCents: m.cadCents })),
                }}
                grouping="month"
                range="all"
                colorIndex={1}
              />

              <div>
                <h4 className="text-muted-foreground mb-1 text-xs font-medium uppercase tracking-wide">
                  Raw descriptions
                </h4>
                <ul className="text-muted-foreground space-y-0.5 text-xs">
                  {payer.rawStrings.map((s) => (
                    <li key={s} className="font-mono">
                      {s}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="w-full overflow-x-auto">
                <table className="w-full min-w-[32rem] text-sm">
                  <thead className="text-muted-foreground border-b text-left text-xs">
                    <tr>
                      <th className="py-1 pr-2 font-medium">Date</th>
                      <th className="py-1 pr-2 font-medium">Description</th>
                      <th className="py-1 pr-2 text-right font-medium">Amount</th>
                      <th className="py-1 pr-2 font-medium">Category</th>
                      <th className="py-1 font-medium">Override</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payer.transactions.map((t) => (
                      <tr key={t.id} className="border-b last:border-0">
                        <td className="py-1 pr-2 tabular-nums">{t.postedDate}</td>
                        <td className="py-1 pr-2">
                          <span className="block truncate" title={t.description}>
                            {t.description}
                          </span>
                          {t.isTransfer && (
                            <Badge variant="outline" className="mt-0.5">
                              transfer
                            </Badge>
                          )}
                        </td>
                        <td className="py-1 pr-2 text-right tabular-nums">
                          {compactMoney(t.amountCents, t.currency)}
                        </td>
                        <td className="py-1 pr-2">
                          <Select
                            aria-label={`Category for transaction ${t.id}`}
                            className="h-8 w-40"
                            value={t.categoryId ?? ""}
                            disabled={busy}
                            onChange={(e) =>
                              onOverride(t.id, {
                                categoryId: e.target.value ? Number(e.target.value) : null,
                              })
                            }
                          >
                            <option value="">Uncategorised</option>
                            {categories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </Select>
                        </td>
                        <td className="py-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => onOverride(t.id, { isTransfer: !t.isTransfer })}
                          >
                            {t.isTransfer ? "Unmark transfer" : "Mark transfer"}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </li>
  );
}

function AliasesCard({
  aliases,
  busy,
  onDelete,
}: {
  aliases: PayerAlias[];
  busy: boolean;
  onDelete: (id: number) => void;
}) {
  if (aliases.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Named payers</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {aliases.map((a) => (
          <div
            key={a.id}
            className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0 last:pb-0"
          >
            <div className="min-w-0">
              <div className="font-medium">{a.name}</div>
              <div className="text-muted-foreground truncate text-xs">{a.strings.join(" · ")}</div>
            </div>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDelete(a.id)}>
              Unmerge
            </Button>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

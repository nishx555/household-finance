"use client";

import { useMemo, useState } from "react";

import { applyRules, createRule, deleteRule, getCategories, getRules, updateRule } from "@/lib/api";
import type { Category, CategoryRule, RuleField, RuleInput, RuleMatchType } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { AliasManager } from "@/components/alias-manager";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

export default function RulesPage() {
  const refData = useQuery(() => Promise.all([getRules(), getCategories()]), []);

  return (
    <>
      <PageHeading
        title="Rules"
        subtitle="Auto-categorise transactions. Salary/payroll rules tag income."
      />
      <QueryBoundary query={refData}>
        {([rules, categories]) => (
          <RulesView initialRules={rules} categories={categories} onReload={refData.reload} />
        )}
      </QueryBoundary>

      <section className="mt-8">
        <h2 className="mb-2 text-base font-semibold">Accounts &amp; names</h2>
        <p className="text-muted-foreground mb-3 text-sm">
          Give each account its own name, shown everywhere instead of the institution and last 4. Or
          link a reissued card / changed account number to another account so they share one name
          and their history and metrics combine.
        </p>
        <AliasManager />
      </section>
    </>
  );
}

function RulesView({
  initialRules,
  categories,
  onReload,
}: {
  initialRules: CategoryRule[];
  categories: Category[];
  onReload: () => void;
}) {
  const [applyState, setApplyState] = useState<string>();
  const [busy, setBusy] = useState(false);
  const categoryName = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const sorted = [...initialRules].sort((a, b) => b.priority - a.priority || a.id - b.id);

  async function onApply() {
    setBusy(true);
    try {
      const result = await applyRules();
      setApplyState(`Categorised ${result.categorized}, marked ${result.markedTransfer} transfer.`);
      onReload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onApply}>
          Re-apply to transactions
        </Button>
        {applyState && <span className="text-muted-foreground text-xs">{applyState}</span>}
      </div>

      <NewRuleForm categories={categories} onCreated={onReload} />

      <div className="space-y-2">
        {sorted.map((rule) => (
          <RuleRow
            key={rule.id}
            rule={rule}
            categories={categories}
            categoryName={categoryName}
            onChanged={onReload}
          />
        ))}
        {sorted.length === 0 && (
          <p className="text-muted-foreground text-sm">No rules yet. Add one above.</p>
        )}
      </div>
    </div>
  );
}

function NewRuleForm({ categories, onCreated }: { categories: Category[]; onCreated: () => void }) {
  const [open, setOpen] = useState(false);
  const [pattern, setPattern] = useState("");
  const [matchType, setMatchType] = useState<RuleMatchType>("contains");
  const [field, setField] = useState<RuleField>("description");
  const [categoryId, setCategoryId] = useState<number>(categories[0]?.id ?? 0);
  const [priority, setPriority] = useState(100);
  const [setsTransfer, setSetsTransfer] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!pattern.trim() || !categoryId) return;
    setBusy(true);
    try {
      const input: RuleInput = {
        matchType,
        field,
        pattern: pattern.trim(),
        categoryId,
        priority,
        setsTransfer,
      };
      await createRule(input);
      setPattern("");
      setOpen(false);
      onCreated();
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        Add rule
      </Button>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">New rule</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="rule-pattern">Match text</Label>
            <Input
              id="rule-pattern"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder="e.g. payroll"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-match">Match type</Label>
              <Select
                id="rule-match"
                value={matchType}
                onChange={(e) => setMatchType(e.target.value as RuleMatchType)}
              >
                <option value="contains">contains</option>
                <option value="regex">regex</option>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-field">Field</Label>
              <Select
                id="rule-field"
                value={field}
                onChange={(e) => setField(e.target.value as RuleField)}
              >
                <option value="description">description</option>
                <option value="merchant">merchant</option>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-category">Category</Label>
              <Select
                id="rule-category"
                value={categoryId}
                onChange={(e) => setCategoryId(Number(e.target.value))}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="rule-priority">Priority</Label>
              <Input
                id="rule-priority"
                type="number"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={setsTransfer}
              onChange={(e) => setSetsTransfer(e.target.checked)}
            />
            Mark matching transactions as transfers (excluded from income/spending)
          </label>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              Save rule
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function RuleRow({
  rule,
  categories,
  categoryName,
  onChanged,
}: {
  rule: CategoryRule;
  categories: Category[];
  categoryName: Map<number, string>;
  onChanged: () => void;
}) {
  const [categoryId, setCategoryId] = useState(rule.categoryId);
  const [priority, setPriority] = useState(rule.priority);
  const [setsTransfer, setSetsTransfer] = useState(rule.setsTransfer);
  const [busy, setBusy] = useState(false);
  const dirty =
    categoryId !== rule.categoryId ||
    priority !== rule.priority ||
    setsTransfer !== rule.setsTransfer;

  async function save() {
    setBusy(true);
    try {
      await updateRule(rule.id, { categoryId, priority, setsTransfer });
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    try {
      await deleteRule(rule.id);
      onChanged();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardContent className="space-y-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-mono text-sm" title={rule.pattern}>
            {rule.pattern}
          </span>
          <div className="flex shrink-0 gap-1">
            <Badge variant="outline">{rule.matchType}</Badge>
            <Badge variant="outline">{rule.field}</Badge>
            {rule.setsTransfer && <Badge variant="secondary">transfer</Badge>}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Select
            aria-label={`Category for ${rule.pattern}`}
            value={categoryId}
            disabled={busy}
            onChange={(e) => setCategoryId(Number(e.target.value))}
          >
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
          <Input
            aria-label={`Priority for ${rule.pattern}`}
            type="number"
            value={priority}
            disabled={busy}
            onChange={(e) => setPriority(Number(e.target.value))}
          />
        </div>
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={setsTransfer}
            disabled={busy}
            onChange={(e) => setSetsTransfer(e.target.checked)}
          />
          Marks transfer · currently {categoryName.get(rule.categoryId) ?? "—"}
        </label>
        <div className="flex gap-2">
          <Button type="button" size="sm" disabled={!dirty || busy} onClick={save}>
            Save
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={remove}>
            Delete
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

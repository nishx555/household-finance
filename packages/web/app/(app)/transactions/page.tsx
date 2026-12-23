"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";

import { getAccounts, getCategories, getTransactions, patchTransaction } from "@/lib/api";
import { formatDate, formatMoney, maskedLabel } from "@/lib/format";
import type { Category, Transaction, TransactionQuery } from "@/lib/types";
import { useQuery } from "@/lib/use-query";
import { ApplySimilarDialog } from "@/components/apply-similar";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ColGroup, ResizeHandle, useResizableColumns } from "@/components/ui/resizable-table";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 25;

const TXN_TYPES = [
  "purchase",
  "payment",
  "e_transfer",
  "bill_payment",
  "payroll",
  "deposit",
  "fee",
  "interest",
  "refund",
  "cash_advance",
  "transfer",
  "dividend",
  "contribution",
  "withdrawal",
  "other",
];

const COLUMNS = [
  { key: "date", defaultWidth: 96, minWidth: 76 },
  { key: "posted", defaultWidth: 100, minWidth: 76 },
  { key: "account", defaultWidth: 150, minWidth: 100 },
  { key: "institution", defaultWidth: 110, minWidth: 80 },
  { key: "merchant", defaultWidth: 140, minWidth: 90 },
  { key: "description", defaultWidth: 220, minWidth: 110 },
  { key: "category", defaultWidth: 150, minWidth: 110 },
  { key: "type", defaultWidth: 96, minWidth: 72 },
  { key: "amount", defaultWidth: 112, minWidth: 80 },
  { key: "balance", defaultWidth: 112, minWidth: 80 },
  { key: "transfer", defaultWidth: 84, minWidth: 64 },
];

export default function TransactionsPage() {
  return (
    <Suspense
      fallback={<PageHeading title="Transactions" subtitle="Search, filter, and categorise." />}
    >
      <TransactionsInner />
    </Suspense>
  );
}

function TransactionsInner() {
  const sp = useSearchParams();
  // Drilldown context from the Overview / Accounts charts.
  const from = sp.get("from") ?? undefined;
  const to = sp.get("to") ?? undefined;
  const isBusiness = sp.has("isBusiness") ? sp.get("isBusiness") === "true" : undefined;
  const drilldownCurrency = sp.get("currency") ?? undefined;
  const drilldownIncludeTransfers = sp.get("includeTransfers") === "true";
  const drilldownAccountId = sp.get("accountId") ? Number(sp.get("accountId")) : undefined;
  const drilldownCategoryId = sp.get("categoryId") ? Number(sp.get("categoryId")) : undefined;
  const drilldownSearch = sp.get("q") ?? "";
  const hasContext = Boolean(
    from ||
    to ||
    isBusiness !== undefined ||
    drilldownCurrency ||
    drilldownAccountId ||
    drilldownSearch,
  );

  const [search, setSearch] = useState(drilldownSearch);
  const [categoryId, setCategoryId] = useState<TransactionQuery["categoryId"]>(drilldownCategoryId);
  const [accountId, setAccountId] = useState<number | undefined>(drilldownAccountId);
  const [txnType, setTxnType] = useState<string | undefined>(sp.get("txnType") ?? undefined);
  const [showTransfers, setShowTransfers] = useState(drilldownIncludeTransfers);
  const [page, setPage] = useState(1);

  const refData = useQuery(() => Promise.all([getCategories(), getAccounts()]), []);
  const txns = useQuery(
    () =>
      getTransactions({
        search,
        categoryId,
        accountId,
        txnType,
        from,
        to,
        isBusiness,
        currency: drilldownCurrency,
        includeTransfers: showTransfers,
        page,
        pageSize: PAGE_SIZE,
      }),
    [
      search,
      categoryId,
      accountId,
      txnType,
      from,
      to,
      isBusiness,
      drilldownCurrency,
      showTransfers,
      page,
    ],
  );

  return (
    <>
      <PageHeading title="Transactions" subtitle="Search, filter, and categorise." />
      {hasContext && (
        <div className="bg-muted/50 mb-3 flex flex-wrap items-center gap-1.5 rounded-md border p-2 text-xs">
          <span className="text-muted-foreground">Filtered:</span>
          {from && <Badge variant="outline">from {from}</Badge>}
          {to && <Badge variant="outline">to {to}</Badge>}
          {isBusiness !== undefined && (
            <Badge variant="outline">{isBusiness ? "Business" : "Personal"}</Badge>
          )}
          {drilldownCurrency && <Badge variant="outline">{drilldownCurrency}</Badge>}
          {drilldownAccountId !== undefined && <Badge variant="outline">one account</Badge>}
          <a href="/transactions" className="text-primary ml-auto hover:underline">
            Clear
          </a>
        </div>
      )}
      <QueryBoundary query={refData}>
        {([categories, accounts]) => (
          <div className="space-y-3">
            <Input
              placeholder="Search description…"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
            <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
              <Select
                aria-label="Filter by account"
                value={accountId ?? ""}
                onChange={(e) => {
                  setAccountId(e.target.value ? Number(e.target.value) : undefined);
                  setPage(1);
                }}
              >
                <option value="">All accounts</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {maskedLabel(a)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Filter by category"
                value={categoryId === undefined ? "" : String(categoryId)}
                onChange={(e) => {
                  const v = e.target.value;
                  setCategoryId(
                    v === "" ? undefined : v === "uncategorized" ? "uncategorized" : Number(v),
                  );
                  setPage(1);
                }}
              >
                <option value="">All categories</option>
                <option value="uncategorized">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Select
                aria-label="Filter by type"
                value={txnType ?? ""}
                onChange={(e) => {
                  setTxnType(e.target.value || undefined);
                  setPage(1);
                }}
              >
                <option value="">All types</option>
                {TXN_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t.replace(/_/g, " ")}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={showTransfers ? "default" : "outline"}
                aria-pressed={showTransfers}
                onClick={() => {
                  setShowTransfers((s) => !s);
                  setPage(1);
                }}
              >
                Show transfers
              </Button>
              <span className="text-muted-foreground text-xs">
                {showTransfers
                  ? "Own-account transfers are included."
                  : "Own-account transfers are hidden."}
              </span>
            </div>

            <QueryBoundary query={txns}>
              {(result) => (
                <>
                  <TransactionTable
                    transactions={result.items}
                    categories={categories}
                    onChanged={() => {
                      txns.reload();
                    }}
                  />
                  <Pagination
                    page={result.page}
                    pageSize={result.pageSize}
                    total={result.total}
                    onPage={setPage}
                  />
                </>
              )}
            </QueryBoundary>
          </div>
        )}
      </QueryBoundary>
    </>
  );
}

function TransactionTable({
  transactions,
  categories,
  onChanged,
}: {
  transactions: Transaction[];
  categories: Category[];
  onChanged: () => void;
}) {
  const { widths, totalWidth, onResizeStart } = useResizableColumns("transactions", COLUMNS);

  if (transactions.length === 0) {
    return (
      <p className="text-muted-foreground py-8 text-sm">No transactions match these filters.</p>
    );
  }
  return (
    <>
      {/* Phones: one card per transaction (the wide table is unreadable at 390px). */}
      <ul className="divide-y rounded-md border md:hidden" aria-label="Transactions">
        {transactions.map((txn) => (
          <TransactionCard key={txn.id} txn={txn} categories={categories} onChanged={onChanged} />
        ))}
      </ul>
      <div className="hidden w-full overflow-x-auto md:block">
        <table className="table-fixed text-sm" style={{ width: totalWidth }}>
          <ColGroup columns={COLUMNS} widths={widths} />
          <thead className="text-muted-foreground border-b text-left">
            <tr>
              <HeadCell onResize={onResizeStart("date")}>Date</HeadCell>
              <HeadCell onResize={onResizeStart("posted")}>Posted</HeadCell>
              <HeadCell onResize={onResizeStart("account")}>Account</HeadCell>
              <HeadCell onResize={onResizeStart("institution")}>Institution</HeadCell>
              <HeadCell onResize={onResizeStart("merchant")}>Merchant</HeadCell>
              <HeadCell onResize={onResizeStart("description")}>Description</HeadCell>
              <HeadCell onResize={onResizeStart("category")}>Category</HeadCell>
              <HeadCell onResize={onResizeStart("type")}>Type</HeadCell>
              <HeadCell onResize={onResizeStart("amount")} align="right">
                Amount
              </HeadCell>
              <HeadCell onResize={onResizeStart("balance")} align="right">
                Balance
              </HeadCell>
              <HeadCell onResize={onResizeStart("transfer")}>Transfer</HeadCell>
            </tr>
          </thead>
          <tbody>
            {transactions.map((txn) => (
              <TransactionRow
                key={txn.id}
                txn={txn}
                categories={categories}
                onChanged={onChanged}
              />
            ))}
          </tbody>
        </table>
      </div>
    </>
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
    <th
      className={cn(
        "relative h-10 px-2 align-middle font-medium",
        align === "right" && "text-right",
      )}
    >
      {children}
      <ResizeHandle onPointerDown={onResize} />
    </th>
  );
}

/** State and actions shared by the desktop row and the phone card. */
function useTransactionActions(txn: Transaction, onChanged: () => void) {
  const [saving, setSaving] = useState(false);
  const signedCents = txn.direction === "debit" ? -txn.amountCents : txn.amountCents;

  async function setCategory(value: string) {
    setSaving(true);
    try {
      await patchTransaction(txn.id, { categoryId: value ? Number(value) : null });
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  async function toggleTransfer() {
    setSaving(true);
    try {
      await patchTransaction(txn.id, { isTransfer: !txn.isTransfer });
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  const accountText = [txn.accountProduct, txn.accountLast4 ? `····${txn.accountLast4}` : null]
    .filter(Boolean)
    .join(" ");
  // Alias name when linked, else the account's own name, else product ····last4.
  const accountName = txn.aliasName ?? txn.accountDisplayName ?? accountText;
  return { saving, signedCents, setCategory, toggleTransfer, accountText, accountName };
}

/** A merchant pattern to pre-fill "Apply to all similar", derived from the txn. */
function suggestPattern(txn: Transaction): string {
  return (txn.merchant ?? txn.description ?? "")
    .toUpperCase()
    .replace(/^[\s^*#]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** "Learn from me": apply this transaction's category to every similar row. */
function ApplySimilarTrigger({
  txn,
  categories,
  onChanged,
}: {
  txn: Transaction;
  categories: Category[];
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label={`Apply to all similar to ${txn.description}`}
      >
        Apply to similar
      </Button>
      <ApplySimilarDialog
        open={open}
        onClose={() => setOpen(false)}
        categories={categories}
        initialPattern={suggestPattern(txn)}
        initialCategoryId={txn.categoryId}
        sampleDescription={txn.description}
        onApplied={onChanged}
      />
    </>
  );
}

function CategorySelect({
  txn,
  categories,
  saving,
  onChange,
}: {
  txn: Transaction;
  categories: Category[];
  saving: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Select
      aria-label={`Category for ${txn.description}`}
      value={txn.categoryId ?? ""}
      disabled={saving}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">Uncategorized</option>
      {categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );
}

function TransactionCard({
  txn,
  categories,
  onChanged,
}: {
  txn: Transaction;
  categories: Category[];
  onChanged: () => void;
}) {
  const { saving, signedCents, setCategory, toggleTransfer, accountName } = useTransactionActions(
    txn,
    onChanged,
  );
  return (
    <li className="space-y-2 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium" title={txn.description}>
            {txn.merchant ?? txn.description}
          </div>
          <div className="text-muted-foreground truncate text-xs">
            {formatDate(txn.transactionDate ?? txn.postedDate)} · {accountName || txn.institution}
          </div>
        </div>
        <div
          className={cn(
            "shrink-0 text-sm font-semibold tabular-nums",
            signedCents >= 0 && "text-emerald-600",
          )}
        >
          {formatMoney(signedCents, txn.currency)}
        </div>
      </div>
      {txn.merchant && txn.merchant !== txn.description && (
        <div className="text-muted-foreground truncate text-xs" title={txn.description}>
          {txn.description}
        </div>
      )}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <CategorySelect
            txn={txn}
            categories={categories}
            saving={saving}
            onChange={setCategory}
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant={txn.isTransfer ? "default" : "outline"}
          disabled={saving}
          onClick={toggleTransfer}
          aria-pressed={txn.isTransfer}
        >
          {txn.isTransfer ? "Transfer" : "Mark transfer"}
        </Button>
      </div>
      <ApplySimilarTrigger txn={txn} categories={categories} onChanged={onChanged} />
      {txn.txnType && (
        <div className="text-muted-foreground text-[11px]">
          {txn.txnType.replace(/_/g, " ")}
          {txn.categorySource === "manual" ? " · manual" : ""}
        </div>
      )}
    </li>
  );
}

function TransactionRow({
  txn,
  categories,
  onChanged,
}: {
  txn: Transaction;
  categories: Category[];
  onChanged: () => void;
}) {
  const { saving, signedCents, setCategory, toggleTransfer, accountText, accountName } =
    useTransactionActions(txn, onChanged);

  return (
    <tr className="hover:bg-muted/50 border-b">
      <td className="truncate whitespace-nowrap px-2 py-2 text-xs">
        {formatDate(txn.transactionDate ?? txn.postedDate)}
      </td>
      <td className="truncate whitespace-nowrap px-2 py-2 text-xs">{formatDate(txn.postedDate)}</td>
      <td
        className="truncate px-2 py-2"
        title={accountName !== accountText ? `${accountName} · ${accountText}` : accountText}
      >
        {accountName || "—"}
      </td>
      <td className="truncate px-2 py-2" title={txn.institution}>
        {txn.institution}
      </td>
      <td className="truncate px-2 py-2" title={txn.merchant ?? ""}>
        {txn.merchant ?? "—"}
      </td>
      <td className="truncate px-2 py-2" title={txn.description}>
        {txn.description}
      </td>
      <td className="px-2 py-2">
        <CategorySelect txn={txn} categories={categories} saving={saving} onChange={setCategory} />
        <div className="mt-1 flex items-center gap-2">
          {txn.categorySource === "manual" && (
            <span className="text-muted-foreground text-[10px]">manual</span>
          )}
          <ApplySimilarTrigger txn={txn} categories={categories} onChanged={onChanged} />
        </div>
      </td>
      <td className="text-muted-foreground truncate px-2 py-2 text-xs">
        {txn.txnType ? txn.txnType.replace(/_/g, " ") : "—"}
      </td>
      <td
        className={cn(
          "whitespace-nowrap px-2 py-2 text-right tabular-nums",
          signedCents >= 0 && "text-emerald-600",
        )}
      >
        {formatMoney(signedCents, txn.currency)}
      </td>
      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
        {formatMoney(txn.balanceAfterCents, txn.currency)}
      </td>
      <td className="px-2 py-2">
        <Button
          type="button"
          size="sm"
          variant={txn.isTransfer ? "default" : "outline"}
          disabled={saving}
          onClick={toggleTransfer}
          aria-pressed={txn.isTransfer}
        >
          {txn.isTransfer ? <Badge variant="secondary">Transfer</Badge> : "Mark"}
        </Button>
        {txn.isTransfer && txn.transferSource && (
          <span className="text-muted-foreground mt-1 block text-[10px]">{txn.transferSource}</span>
        )}
      </td>
    </tr>
  );
}

function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex items-center justify-between pt-2">
      <span className="text-muted-foreground text-xs">
        {total} transaction{total === 1 ? "" : "s"} · page {page} of {pages}
      </span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Prev
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={page >= pages}
          onClick={() => onPage(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

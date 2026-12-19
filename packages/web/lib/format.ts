import type { AccountOwner, AccountType, OwnerLabels } from "./types";

/** Format integer cents in the given currency. Negative values render with a sign. */
export function formatMoney(cents: number | null | undefined, currency = "CAD"): string {
  if (cents === null || cents === undefined) return "—";
  return new Intl.NumberFormat("en-CA", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  }).format(cents / 100);
}

/** Compact signed amount for net-worth deltas. */
export function formatSignedMoney(cents: number, currency = "CAD"): string {
  const formatted = formatMoney(Math.abs(cents), currency);
  return cents < 0 ? `-${formatted}` : `+${formatted}`;
}

/** Compact money ($1.2k / $3.4M) for dense charts and phone-width tables. */
export function compactMoney(cents: number, currency = "CAD"): string {
  const abs = Math.abs(cents) / 100;
  const sign = cents < 0 ? "-" : "";
  const sym = currency === "USD" ? "US$" : "$";
  if (abs >= 1_000_000) return `${sign}${sym}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1000) return `${sign}${sym}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${sym}${Math.round(abs)}`;
}

/** A savings rate (0..1) as a whole percent; em dash when unknown. */
export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return "—";
  return `${Math.round(ratio * 100)}%`;
}

/** YYYY-MM -> "Mon YYYY". */
export function formatMonth(month: string): string {
  const [year, m] = month.split("-");
  const date = new Date(Number(year), Number(m) - 1, 1);
  return date.toLocaleDateString("en-CA", { month: "short", year: "numeric" });
}

/** ISO date -> short local date. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
}

// Generic default labels per owner slot. No real names are hard-coded; the user
// renames the slots at runtime (app_settings "owner.labels", fetched via the
// API), and those overrides are passed to `ownerLabel` for display.
export const DEFAULT_OWNER_LABELS: Record<AccountOwner, string> = {
  person_a: "Person A",
  person_b: "Person B",
  joint: "Joint",
  corp: "Business",
  unknown: "Other",
};

/** Display label for an owner slot, using the user's configured labels when
 * provided and falling back to the generic defaults. */
export function ownerLabel(owner: AccountOwner, labels?: OwnerLabels | null): string {
  return labels?.[owner] ?? DEFAULT_OWNER_LABELS[owner];
}

const TYPE_LABELS: Record<AccountType, string> = {
  chequing: "Chequing",
  savings: "Savings",
  credit_card: "Credit Card",
  loc: "Line of Credit",
  mortgage: "Mortgage",
  investment: "Investment",
  tfsa: "TFSA",
  fhsa: "FHSA",
  rrsp: "RRSP",
  crypto: "Crypto",
  utility: "Utility",
};

export function accountTypeLabel(type: AccountType): string {
  return TYPE_LABELS[type];
}

/** Credit cards, lines of credit and mortgages are liabilities. */
export function isLiability(type: AccountType): boolean {
  return type === "credit_card" || type === "loc" || type === "mortgage";
}

export function maskedLabel(account: {
  institution: string;
  product: string | null;
  accountLast4: string | null;
}): string {
  const base = account.product ? `${account.institution} ${account.product}` : account.institution;
  return account.accountLast4 ? `${base} ····${account.accountLast4}` : base;
}

/**
 * The name to show for an account anywhere it appears: the alias name when the
 * account is linked into a group, else its own one-to-one name, else the masked
 * "Institution product ····last4" default.
 */
export function accountName(account: {
  aliasName?: string | null;
  displayName?: string | null;
  institution: string;
  product: string | null;
  accountLast4: string | null;
}): string {
  if (account.aliasName) return account.aliasName;
  if (account.displayName) return account.displayName;
  return maskedLabel(account);
}

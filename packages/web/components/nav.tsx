"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Banknote,
  FileText,
  Gauge,
  LayoutDashboard,
  LineChart as LineChartIcon,
  ListChecks,
  ListOrdered,
  MoreHorizontal,
  PiggyBank,
  Receipt,
  Repeat,
  Home,
  SlidersHorizontal,
  Target,
  Wallet,
} from "lucide-react";

import { logout } from "@/lib/api";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/accounts", label: "Accounts", icon: Wallet },
  { href: "/net-worth", label: "Net worth", icon: LineChartIcon },
  { href: "/income", label: "Income", icon: Banknote },
  { href: "/transactions", label: "Txns", icon: ListOrdered },
  { href: "/spending", label: "Spending", icon: PiggyBank },
  { href: "/budgets", label: "Budgets", icon: Gauge },
  { href: "/bills", label: "Bills", icon: Receipt },
  { href: "/recurring", label: "Recurring", icon: Repeat },
  { href: "/mortgage", label: "Mortgage", icon: Home },
  { href: "/savings", label: "Savings", icon: Target },
  { href: "/documents", label: "Docs", icon: FileText },
  { href: "/rules", label: "Rules", icon: SlidersHorizontal },
  { href: "/review", label: "Needs review", icon: ListChecks },
] as const;

// The phone tab bar fits four tabs plus "More"; the rest live in the More sheet.
const PHONE_TABS = ["/overview", "/spending", "/transactions", "/bills"];

export function TopBar() {
  const router = useRouter();

  async function onLogout() {
    try {
      await logout();
    } finally {
      router.push("/login");
    }
  }

  return (
    <header className="bg-background sticky top-0 z-10 flex h-12 items-center justify-between border-b px-4">
      <span className="font-semibold">Finance</span>
      <button onClick={onLogout} className="text-muted-foreground text-sm hover:underline">
        Sign out
      </button>
    </header>
  );
}

// Bottom tab bar: phone widths only (hidden from md up, where the sidebar takes over).
// Four main tabs plus "More", which opens a sheet with every other page.
export function BottomNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [moreOpen, setMoreOpen] = useState(false);
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const tabs = ITEMS.filter((i) => PHONE_TABS.includes(i.href));
  const more = ITEMS.filter((i) => !PHONE_TABS.includes(i.href));
  const moreActive = more.some((i) => isActive(i.href));

  // Close the sheet whenever the page changes.
  useEffect(() => setMoreOpen(false), [pathname]);

  async function onLogout() {
    try {
      await logout();
    } finally {
      router.push("/login");
    }
  }

  const tabClass = (active: boolean) =>
    cn(
      "flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[11px]",
      active ? "text-primary font-medium" : "text-muted-foreground",
    );

  return (
    <>
      {moreOpen && (
        <div className="fixed inset-0 z-20 md:hidden" role="dialog" aria-label="More pages">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/30"
            onClick={() => setMoreOpen(false)}
          />
          <div className="bg-background absolute inset-x-0 bottom-0 rounded-t-xl border-t p-3 pb-[calc(env(safe-area-inset-bottom)+4.5rem)] shadow-lg">
            <div className="grid grid-cols-3 gap-2">
              {more.map((item) => {
                const Icon = item.icon;
                const active = isActive(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex flex-col items-center gap-1 rounded-lg border px-2 py-3 text-xs",
                      active ? "bg-muted text-primary font-medium" : "text-foreground",
                    )}
                  >
                    <Icon className="h-5 w-5" aria-hidden />
                    {item.label}
                  </Link>
                );
              })}
            </div>
            <button
              type="button"
              onClick={onLogout}
              className="text-muted-foreground mt-3 w-full rounded-lg border py-2 text-sm"
            >
              Sign out
            </button>
          </div>
        </div>
      )}
      <nav
        className="bg-background fixed inset-x-0 bottom-0 z-30 flex border-t pb-[env(safe-area-inset-bottom)] md:hidden"
        aria-label="Primary"
      >
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = isActive(item.href);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={tabClass(active)}
            >
              <Icon className="h-5 w-5 shrink-0" aria-hidden />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          aria-expanded={moreOpen}
          aria-label="More pages"
          onClick={() => setMoreOpen((o) => !o)}
          className={tabClass(moreActive || moreOpen)}
        >
          <MoreHorizontal className="h-5 w-5 shrink-0" aria-hidden />
          <span className="truncate">More</span>
        </button>
      </nav>
    </>
  );
}

// Left sidebar: desktop/laptop (md and up). Sticky, full height.
export function SideNav() {
  const pathname = usePathname();
  return (
    <aside className="bg-background sticky top-0 hidden h-screen w-56 shrink-0 flex-col border-r md:flex">
      <div className="flex h-12 items-center border-b px-4 font-semibold">Finance</div>
      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-2" aria-label="Primary">
        {ITEMS.map((item) => {
          const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active ? "bg-muted text-primary" : "text-muted-foreground hover:bg-muted/60",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span className="truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}

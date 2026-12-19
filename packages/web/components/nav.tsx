"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Banknote,
  FileText,
  LayoutDashboard,
  LineChart as LineChartIcon,
  ListOrdered,
  PiggyBank,
  Receipt,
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
  { href: "/bills", label: "Bills", icon: Receipt },
  { href: "/mortgage", label: "Mortgage", icon: Home },
  { href: "/savings", label: "Savings", icon: Target },
  { href: "/documents", label: "Docs", icon: FileText },
  { href: "/rules", label: "Rules", icon: SlidersHorizontal },
] as const;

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
export function BottomNav() {
  const pathname = usePathname();
  return (
    <nav
      className="bg-background fixed inset-x-0 bottom-0 z-10 flex border-t md:hidden"
      aria-label="Primary"
    >
      {ITEMS.map((item) => {
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center gap-0.5 py-2 text-[10px]",
              active ? "text-primary" : "text-muted-foreground",
            )}
          >
            <Icon className="h-5 w-5 shrink-0" aria-hidden />
            <span className="truncate">{item.label}</span>
          </Link>
        );
      })}
    </nav>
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

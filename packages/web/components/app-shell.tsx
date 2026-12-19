"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { getSession } from "@/lib/api";
import { BottomNav, SideNav, TopBar } from "@/components/nav";
import { Skeleton } from "@/components/ui/skeleton";

type AuthState = "checking" | "authed" | "anon";

/**
 * Client auth guard + chrome for the authenticated area. Checks the session on
 * mount (the cookie is sent by the API client) and redirects to /login when it
 * is missing. Pages read only through the API, so the shell stays data-agnostic.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [state, setState] = useState<AuthState>("checking");

  useEffect(() => {
    let active = true;
    getSession()
      .then(() => active && setState("authed"))
      .catch(() => {
        if (!active) return;
        setState("anon");
        router.replace("/login");
      });
    return () => {
      active = false;
    };
  }, [router]);

  if (state !== "authed") {
    return (
      <div className="w-full space-y-3 p-4 md:p-8">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  // Desktop/laptop first: a left sidebar and a full-width fluid main column (up
  // to a large max). The bottom tab bar + its spacing only appear at phone width.
  return (
    <div className="flex min-h-screen w-full">
      <SideNav />
      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <TopBar />
        <main className="mx-auto w-full max-w-[1920px] flex-1 px-4 pb-[calc(5rem+env(safe-area-inset-bottom))] pt-4 md:px-8 md:pb-8">
          {children}
        </main>
        <BottomNav />
      </div>
    </div>
  );
}

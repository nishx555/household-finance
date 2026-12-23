"use client";

import Link from "next/link";

import { getRecurring } from "@/lib/recurring";
import { formatDate, formatMoney } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

// Overview widget: the recurring charges expected in the next 30 days. Fetches
// its own data so it can drop into the Overview without threading the recurring
// query through the page. Stays silent while loading or on error so it never
// blocks the rest of the page.
const MAX_ROWS = 5;

export function RecurringUpcomingWidget() {
  const query = useQuery(() => getRecurring(), []);
  if (query.loading || query.error || !query.data) return null;

  const upcoming = query.data.upcoming;
  const rows = upcoming.slice(0, MAX_ROWS);

  return (
    <Card data-overview-recurring>
      <CardHeader className="flex-row items-center justify-between gap-2">
        <CardTitle className="text-base">Upcoming &amp; overdue charges (next 30 days)</CardTitle>
        <Link href="/recurring" className="text-primary text-sm font-normal hover:underline">
          View all →
        </Link>
      </CardHeader>
      <CardContent className="px-0">
        {upcoming.length === 0 ? (
          <p className="text-muted-foreground px-4 py-2 text-sm">
            No upcoming or overdue recurring charges in the next 30 days.
          </p>
        ) : (
          <dl className="divide-y">
            {rows.map((u) => (
              <div key={u.key} className="flex items-center justify-between px-4 py-2 text-sm">
                <dt className="min-w-0">
                  <span className="truncate font-medium">{u.name}</span>
                  <span className="text-muted-foreground ml-2 text-xs">
                    {formatDate(u.nextDate)}
                    {u.status === "overdue" ? " · overdue" : ""}
                  </span>
                </dt>
                <dd className="tabular-nums">{formatMoney(u.amountCents, u.currency)}</dd>
              </div>
            ))}
            {upcoming.length > MAX_ROWS && (
              <div className="px-4 py-2 text-xs">
                <Link href="/recurring" className="text-primary hover:underline">
                  +{upcoming.length - MAX_ROWS} more
                </Link>
              </div>
            )}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

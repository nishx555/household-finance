"use client";

import type { QueryResult } from "@/lib/use-query";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/** Renders loading skeletons, an error with retry, or the resolved children. */
export function QueryBoundary<T>({
  query,
  children,
}: {
  query: QueryResult<T>;
  children: (data: T) => React.ReactNode;
}) {
  if (query.error) {
    return (
      <div className="flex flex-col items-start gap-3 py-8">
        <p role="alert" className="text-destructive text-sm">
          {query.error}
        </p>
        <Button variant="outline" size="sm" onClick={query.reload}>
          Retry
        </Button>
      </div>
    );
  }
  if (query.data === undefined) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  return <>{children(query.data)}</>;
}

"use client";

// Needs review: the uncategorised living-expense spending, grouped by
// normalised merchant and sorted by largest CAD total first. Each group can be
// categorised in one tap (which previews the affected count and, by default,
// creates a rule so future imports follow). Works on a phone (stacked cards)
// and on the desktop (a wider list).
import { useState } from "react";

import { getCategories } from "@/lib/api";
import { getReviewGroups } from "@/lib/review";
import type { ReviewGroup } from "@/lib/review-types";
import type { Category } from "@/lib/types";
import { formatMoney } from "@/lib/format";
import { useQuery } from "@/lib/use-query";
import { ApplySimilarDialog } from "@/components/apply-similar";
import { PageHeading } from "@/components/page-heading";
import { QueryBoundary } from "@/components/query-boundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

export default function ReviewPage() {
  const refData = useQuery(() => Promise.all([getReviewGroups(100), getCategories()]), []);

  return (
    <>
      <PageHeading
        title="Needs review"
        subtitle="Uncategorised spending, grouped by merchant. Categorise a whole group in one tap."
      />
      <QueryBoundary query={refData}>
        {([groupsData, categories]) => (
          <ReviewList
            groups={groupsData.groups}
            totalCount={groupsData.totalUncategorizedCount}
            totalCents={groupsData.totalUncategorizedCents}
            categories={categories}
            onApplied={() => refData.reload()}
          />
        )}
      </QueryBoundary>
    </>
  );
}

function ReviewList({
  groups,
  totalCount,
  totalCents,
  categories,
  onApplied,
}: {
  groups: ReviewGroup[];
  totalCount: number;
  totalCents: number;
  categories: Category[];
  onApplied: () => void;
}) {
  const [active, setActive] = useState<ReviewGroup | null>(null);

  if (groups.length === 0) {
    return (
      <p className="text-muted-foreground py-8 text-sm">
        Nothing to review — all spending is categorised.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="bg-muted/50 flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
        <span className="font-medium">{formatMoney(totalCents)}</span>
        <span className="text-muted-foreground">
          uncategorised across {totalCount} transaction{totalCount === 1 ? "" : "s"} in{" "}
          {groups.length} merchant group{groups.length === 1 ? "" : "s"}
        </span>
      </div>

      <ul className="divide-y rounded-md border" aria-label="Needs review" data-review-groups>
        {groups.map((g) => (
          <li key={g.key} className="flex items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium" title={g.sampleDescription}>
                {g.merchant ?? g.key}
              </div>
              <div className="text-muted-foreground truncate text-xs" title={g.sampleDescription}>
                {g.sampleDescription}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div className="text-sm font-semibold tabular-nums">{formatMoney(g.totalCents)}</div>
              <Badge variant="outline" className="mt-0.5">
                {g.count} txn{g.count === 1 ? "" : "s"}
              </Badge>
            </div>
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              onClick={() => setActive(g)}
              aria-label={`Categorise ${g.merchant ?? g.key}`}
            >
              Categorise
            </Button>
          </li>
        ))}
      </ul>

      <ApplySimilarDialog
        open={active !== null}
        onClose={() => setActive(null)}
        categories={categories}
        initialPattern={active?.pattern ?? ""}
        initialCategoryId={null}
        sampleDescription={active?.sampleDescription}
        onApplied={onApplied}
      />
    </div>
  );
}

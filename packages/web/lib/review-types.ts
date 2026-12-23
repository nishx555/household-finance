// Shapes for the "Needs review" queue and the "Learn from me" (apply to all
// similar) flow. These mirror the API in packages/api/src/routes/review.ts.

export type ReviewField = "description" | "merchant";
export type ReviewMatchType = "contains" | "regex";

/** One group of uncategorised spending sharing a normalised merchant. */
export interface ReviewGroup {
  /** The normalised merchant key the rows share. */
  key: string;
  /** A suggested match pattern (prefilled, user-editable before applying). */
  pattern: string;
  /** One representative raw description from the group. */
  sampleDescription: string;
  merchant: string | null;
  count: number;
  /** Net CAD cents across the group (refunds subtract). */
  totalCents: number;
}

export interface ReviewGroupsResponse {
  groups: ReviewGroup[];
  totalUncategorizedCount: number;
  totalUncategorizedCents: number;
}

/** What a pattern would do, shown before anything changes. */
export interface ReviewPreview {
  /** Rows the pattern matches, including manual ones. */
  matched: number;
  /** Rows that would actually be categorised (manual rows excluded). */
  applicable: number;
  /** Rows kept untouched because a human set their category or transfer flag. */
  skippedManual: number;
  sample: string[];
}

export interface ApplySimilarInput {
  field?: ReviewField;
  matchType?: ReviewMatchType;
  pattern: string;
  categoryId: number;
  /** Create a category rule so future imports follow this decision. */
  createRule?: boolean;
  priority?: number;
}

export interface ApplySimilarResult {
  updated: number;
  skippedManual: number;
  ruleId: number | null;
}

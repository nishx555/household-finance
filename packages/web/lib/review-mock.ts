// Synthetic, fully redacted sample data for the "Needs review" queue, served
// when NEXT_PUBLIC_USE_MOCK=1 (the desktop-first Playwright run and local UI
// dev). Every merchant name and amount here is invented; none of it is real,
// and there are no personal names, account numbers or long digit runs.
import type { ReviewGroup } from "./review-types";

export const mockReviewGroups: ReviewGroup[] = [
  {
    key: "MAPLE GROCERS",
    pattern: "MAPLE GROCERS",
    sampleDescription: "MAPLE GROCERS #214 EXAMPLE CITY ON",
    merchant: "MAPLE GROCERS",
    count: 23,
    totalCents: 184050,
  },
  {
    key: "NORTHSTAR FUEL",
    pattern: "NORTHSTAR FUEL",
    sampleDescription: "NORTHSTAR FUEL BAR EXAMPLE CITY ON",
    merchant: "NORTHSTAR FUEL",
    count: 17,
    totalCents: 96320,
  },
  {
    key: "SUMMIT AIRLINES",
    pattern: "SUMMIT AIRLINES",
    sampleDescription: "SUMMIT AIRLINES EXAMPLE TOWN",
    merchant: "SUMMIT AIRLINES",
    count: 4,
    totalCents: 88800,
  },
  {
    key: "CITY PHARMACY",
    pattern: "CITY PHARMACY",
    sampleDescription: "CITY PHARMACY #8 EXAMPLE CITY ON",
    merchant: "CITY PHARMACY",
    count: 11,
    totalCents: 42175,
  },
  {
    key: "GREENLEAF CAFE",
    pattern: "GREENLEAF CAFE",
    sampleDescription: "GREENLEAF CAFE EXAMPLE CITY ON",
    merchant: "GREENLEAF CAFE",
    count: 9,
    totalCents: 12640,
  },
];

export const mockReviewTotals = {
  totalUncategorizedCount: mockReviewGroups.reduce((n, g) => n + g.count, 0),
  totalUncategorizedCents: mockReviewGroups.reduce((n, g) => n + g.totalCents, 0),
};

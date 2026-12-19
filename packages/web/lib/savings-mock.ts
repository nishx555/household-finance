// Synthetic, fully redacted sample data for the Savings goals page, used when
// NEXT_PUBLIC_USE_MOCK=1 (the desktop-first Playwright run and local UI dev).
// This is a SEPARATE mock file from lib/mock.ts on purpose. Every goal name,
// account label and amount here is invented; none of it is real. The
// projections are computed from the goal inputs with the same maths the page
// and API use, so the mock stays consistent.
import { computeProjection, trackingStatus } from "./savings-math";
import type { GoalInput, LinkedAccount, SavingsGoal, SavingsGoalsResponse } from "./savings-types";

// A fixed "today" so the on-track / behind assessment is deterministic in mock
// mode (goals start 2026-01; this is five months in).
const MOCK_NOW_MONTH = "2026-06";

export const mockSavingsAccounts: LinkedAccount[] = [
  {
    id: 901,
    label: "Example CU TFSA ····T100",
    type: "tfsa",
    balanceCadCents: 2_750_000,
    asOf: "2026-05-31",
  },
  {
    id: 902,
    label: "Example CU FHSA ····F200",
    type: "fhsa",
    balanceCadCents: 900_000,
    asOf: "2026-05-31",
  },
  {
    id: 903,
    label: "Example Bank Savings ····S300",
    type: "savings",
    balanceCadCents: 1_250_000,
    asOf: "2026-05-31",
  },
];

function buildGoal(
  id: number,
  name: string,
  input: GoalInput,
  resolvedCurrentCents: number,
  linkedAccounts: LinkedAccount[],
): SavingsGoal {
  const startMonth = input.startMonth ?? MOCK_NOW_MONTH;
  const projection = computeProjection({
    targetAmountCents: input.targetAmountCents,
    currentAmountCents: resolvedCurrentCents,
    expectedReturnBps: input.expectedReturnBps,
    startMonth,
    mode: input.mode,
    targetDate: input.targetDate,
    monthlyContributionCents: input.monthlyContributionCents,
  });
  const linkedFromAccounts = linkedAccounts.length > 0;
  return {
    id,
    name,
    targetAmountCents: input.targetAmountCents,
    currentAmountCents: input.currentAmountCents,
    resolvedCurrentCents,
    linkedFromAccounts,
    mode: input.mode,
    targetDate: input.targetDate ?? null,
    monthlyContributionCents: input.monthlyContributionCents ?? null,
    expectedReturnBps: input.expectedReturnBps,
    startMonth,
    currency: input.currency,
    accountIds: input.accountIds,
    linkedAccounts,
    projection,
    trackingStatus: linkedFromAccounts
      ? trackingStatus(projection, resolvedCurrentCents, MOCK_NOW_MONTH)
      : null,
  };
}

export const mockSavingsGoals: SavingsGoal[] = [
  buildGoal(
    1,
    "Home down payment",
    {
      name: "Home down payment",
      targetAmountCents: 10_000_000,
      currentAmountCents: 0,
      mode: "target_date",
      targetDate: "2028-01-15",
      expectedReturnBps: 400,
      startMonth: "2026-01",
      currency: "CAD",
      accountIds: [901, 902],
    },
    3_650_000, // TFSA + FHSA balances
    [mockSavingsAccounts[0]!, mockSavingsAccounts[1]!],
  ),
  buildGoal(
    2,
    "Emergency fund",
    {
      name: "Emergency fund",
      targetAmountCents: 3_000_000,
      currentAmountCents: 1_250_000,
      mode: "contribution",
      monthlyContributionCents: 150_000,
      expectedReturnBps: 250,
      startMonth: "2026-01",
      currency: "CAD",
      accountIds: [903],
    },
    1_250_000,
    [mockSavingsAccounts[2]!],
  ),
  buildGoal(
    3,
    "New car fund",
    {
      name: "New car fund",
      targetAmountCents: 4_000_000,
      currentAmountCents: 500_000,
      mode: "contribution",
      monthlyContributionCents: 90_000,
      expectedReturnBps: 0,
      startMonth: "2026-01",
      currency: "CAD",
      accountIds: [],
    },
    500_000,
    [],
  ),
];

export const mockSavings: SavingsGoalsResponse = {
  goals: mockSavingsGoals,
  accounts: mockSavingsAccounts,
};

import { expect, test, type Page } from "@playwright/test";

// Desktop-first Recurring page checks at 1440 / 1280 / 390 (the config's
// projects), on synthetic mock data (lib/recurring-mock.ts). No real names
// appear — the labels are public brands or generic provider names.
const EMAIL = process.env.E2E_EMAIL ?? "demo@finance.local";
const PASSWORD = process.env.E2E_PASSWORD ?? "password";
const TOTP = process.env.E2E_TOTP ?? "123456";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.fill("#email", EMAIL);
  await page.fill("#password", PASSWORD);
  await page.fill("#totp", TOTP);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/overview");
}

async function expectNoHorizontalOverflow(page: Page, where: string) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, `horizontal overflow on ${where}`).toBeLessThanOrEqual(1);
}

test("Recurring page shows the summary, upcoming list and detected items", async ({
  page,
}, testInfo) => {
  await signIn(page);
  await page.goto("/recurring");
  await expect(page.getByRole("heading", { name: "Recurring", level: 1 })).toBeVisible();

  // Summary cards.
  await expect(page.getByText("Monthly (est., CAD)")).toBeVisible();
  await expect(page.getByText("Yearly (est., CAD)")).toBeVisible();

  // Upcoming & overdue (next 30 days) card.
  const upcoming = page.locator("[data-recurring-upcoming]");
  await expect(upcoming.getByText("Upcoming & overdue (next 30 days)")).toBeVisible();

  // Detected items render with cadence / typical amount and a price-increase alert.
  const list = page.locator("[data-recurring-list]");
  await expect(list.getByText("Netflix", { exact: true })).toBeVisible();
  await expect(list.getByText("Spotify", { exact: true })).toBeVisible();
  await expect(list.getByText(/vs usual/).first()).toBeVisible();

  // Missed/late detection surfaces an overdue badge for a recently-missed charge.
  await expect(page.getByText(/Overdue by/).first()).toBeVisible();

  // A long-cancelled subscription ages out: it is dropped from the page entirely.
  await expect(page.getByText("Garden Fresh Meals")).toHaveCount(0);

  await expectNoHorizontalOverflow(page, `/recurring @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_recurring.png`),
    fullPage: true,
  });
});

test("Confirm marks a detected item as confirmed", async ({ page }) => {
  await signIn(page);
  await page.goto("/recurring");

  const card = page.locator("[data-recurring-list] li").filter({ hasText: "Netflix" }).first();
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(card.getByText("Confirmed")).toBeVisible();
});

test("Ignore moves an item to the Ignored section", async ({ page }) => {
  await signIn(page);
  await page.goto("/recurring");

  const card = page.locator("[data-recurring-list] li").filter({ hasText: "Spotify" }).first();
  await card.getByRole("button", { name: "Ignore" }).click();

  const ignored = page.locator("[data-recurring-ignored]");
  await expect(ignored.getByText("Spotify")).toBeVisible();
  await expect(ignored.getByRole("button", { name: "Restore" }).first()).toBeVisible();
});

test("Rename changes the displayed name of a detected item", async ({ page }) => {
  await signIn(page);
  await page.goto("/recurring");

  // Editing swaps the name for an input, so target controls by their accessible
  // names rather than re-filtering the card by its (now hidden) text.
  await page.getByRole("button", { name: "Rename Fit Athletic Club" }).click();
  const input = page.getByRole("textbox", { name: "Rename Fit Athletic Club" });
  await input.fill("Gym membership");
  await page.getByRole("button", { name: "Save name" }).click();

  await expect(page.locator("[data-recurring-list]").getByText("Gym membership")).toBeVisible();
});

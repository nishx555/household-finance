import { expect, test, type Page } from "@playwright/test";

// Desktop-first Budgets checks at 1440 / 1280 / 390 (the config's projects), on
// synthetic mock data (lib/budgets-mock.ts). No real names or amounts appear.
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

test("Budgets page shows the overall budget, per-category progress and history", async ({
  page,
}, testInfo) => {
  await signIn(page);
  await page.goto("/budgets");
  await expect(page.getByRole("heading", { name: "Budgets", level: 1 })).toBeVisible();

  // Overall budget card with a status.
  const overall = page.locator("[data-budgets-overall]");
  await expect(overall.getByText("Overall monthly budget")).toBeVisible();

  // Category progress rows render (synthetic categories).
  const categories = page.locator("[data-budgets-categories]");
  await expect(categories.getByText("Groceries")).toBeVisible();
  await expect(categories.getByText("Dining out")).toBeVisible();

  // History chart is present with real bar heights.
  const history = page.locator("[data-budgets-history]");
  await expect(history.getByRole("heading", { name: "History" })).toBeVisible();
  const bars = history.locator('[aria-label$=" details"] div.rounded-t');
  await expect(bars.first()).toBeAttached();
  const tallest = await bars.evaluateAll((els) =>
    Math.max(0, ...els.map((e) => e.getBoundingClientRect().height)),
  );
  expect(tallest).toBeGreaterThan(10);

  await expectNoHorizontalOverflow(page, `/budgets @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_budgets.png`),
    fullPage: true,
  });
});

test("Setting a budget from a suggested average updates the category", async ({ page }) => {
  await signIn(page);
  await page.goto("/budgets");

  // Edit the Utilities category (seeded without a budget) and apply a suggestion.
  const utilities = page
    .locator("[data-budgets-categories] li")
    .filter({ hasText: "Utilities" });
  await utilities.getByRole("button", { name: /Edit budget for Utilities/ }).click();
  await utilities.getByRole("button", { name: /3-mo avg/ }).click();
  await utilities.getByRole("button", { name: "Save" }).click();

  // After saving, the category shows a status badge (a budget now exists).
  await expect(
    utilities.getByText(/On track|At risk|Over budget/).first(),
  ).toBeVisible();
});

test("Overview shows the compact budgets widget", async ({ page }) => {
  await signIn(page);
  await page.goto("/overview");
  const widget = page.locator("[data-overview-budgets]");
  await expect(widget.getByText(/Budgets ·/)).toBeVisible();
  await expect(widget.getByRole("link", { name: /View budgets/ })).toBeVisible();
});

test("phone layout: Budgets fits the screen and the chart draws", async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("phone"), "phone-only layout");
  await signIn(page);
  await page.goto("/budgets");
  await expect(page.getByRole("heading", { name: "Budgets", level: 1 })).toBeVisible();

  const bars = page.locator('[data-budgets-history] [aria-label$=" details"] div.rounded-t');
  await expect(bars.first()).toBeAttached();
  const tallest = await bars.evaluateAll((els) =>
    Math.max(0, ...els.map((e) => e.getBoundingClientRect().height)),
  );
  expect(tallest).toBeGreaterThan(10);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});

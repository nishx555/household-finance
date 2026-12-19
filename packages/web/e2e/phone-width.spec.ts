import { expect, test, type Page } from "@playwright/test";

const PAGES = [
  { path: "/overview", heading: "Overview" },
  { path: "/accounts", heading: "Accounts" },
  { path: "/net-worth", heading: "Net worth" },
  { path: "/transactions", heading: "Transactions" },
  { path: "/spending", heading: "Spending" },
  { path: "/documents", heading: "Documents" },
  { path: "/bills", heading: "Bills" },
  { path: "/rules", heading: "Rules" },
];

// Credentials default to the mock login; the integration step overrides them via
// env (E2E_EMAIL/E2E_PASSWORD/E2E_TOTP) to run against the real imported data.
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

test("load every page with no horizontal overflow", async ({ page }, testInfo) => {
  await signIn(page);

  for (const { path, heading } of PAGES) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: heading, level: 1 })).toBeVisible();
    await expectNoHorizontalOverflow(page, `${path} @ ${testInfo.project.name}`);
    await page.screenshot({
      path: testInfo.outputPath(`${testInfo.project.name}${path.replace(/\//g, "_")}.png`),
      fullPage: true,
    });
  }
});

test("Overview shows the class breakdown with transfers hidden by default", async ({ page }) => {
  await signIn(page);
  await page.goto("/overview");
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

  // The real-class breakdown lines all render (scoped to the breakdown list, so
  // labels that also appear as income sources don't cause ambiguity).
  const breakdown = page.locator("[data-overview-breakdown]");
  for (const label of [
    "Salary",
    "Other income",
    "Living expenses",
    "Investments",
    "Debt payments",
    "One-off",
    "FX conversion",
  ]) {
    await expect(breakdown.getByText(label, { exact: true })).toBeVisible();
  }

  // Transfers are hidden by default behind a "Show transfers" affordance.
  await expect(breakdown.getByText("Transfers hidden")).toBeVisible();
  await expect(page.getByRole("button", { name: "Show transfers" })).toBeVisible();

  // The income breakdown by source is shown too.
  await expect(page.getByText("Income breakdown")).toBeVisible();
});

test("Transactions 'Show transfers' toggle flips the list", async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  await expect(page.getByRole("heading", { name: "Transactions", level: 1 })).toBeVisible();

  const toggle = page.getByRole("button", { name: "Show transfers" });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");

  // A synthetic own-account transfer row is hidden by default. The list renders
  // twice (phone cards and the desktop table, one hidden by CSS), so only the
  // visible copy counts.
  const transferRow = page
    .getByText("ONLINE BANKING TRANSFER TO CHEQUING")
    .filter({ visible: true });
  await expect(transferRow).toHaveCount(0);

  // Turning the toggle on reveals own-account transfers.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(transferRow).toBeVisible();
});

test("Overview period row drills down into the transactions list", async ({ page }) => {
  await signIn(page);
  await page.goto("/overview");
  await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();

  // Click the year total row in the month-by-month table.
  await page.getByRole("cell", { name: "2026", exact: true }).first().click();
  await page.waitForURL("**/transactions?*");
  await expect(page.getByRole("heading", { name: "Transactions", level: 1 })).toBeVisible();
  await expect(page.getByText("Filtered:")).toBeVisible();
});

test("Accounts manager names an account inline", async ({ page }) => {
  await signIn(page);
  await page.goto("/rules");
  await expect(page.getByRole("heading", { name: /Accounts/, level: 2 })).toBeVisible();

  // Each raw account row has an inline, editable Name field (one-to-one naming).
  const nameField = page.getByRole("textbox", { name: /^Name for / }).first();
  await expect(nameField).toBeVisible();
  await nameField.fill("My Everyday Chequing");
  await nameField.blur();
  await expect(nameField).toHaveValue("My Everyday Chequing");

  // Linking stays available as a secondary action.
  await expect(
    page.getByRole("combobox", { name: /^Link .* to another account$/ }).first(),
  ).toBeVisible();
});

test("Bills chart shows a tooltip on tap/click", async ({ page }) => {
  await signIn(page);
  await page.goto("/bills");
  await expect(page.getByRole("heading", { name: "Bills", level: 1 })).toBeVisible();

  // Tap the first chart bar; the bound tooltip panel shows the period details.
  await page
    .getByRole("button", { name: /details/ })
    .first()
    .click();
  const tooltip = page.locator("[data-chart-tooltip]").first();
  await expect(tooltip).toContainText("vs prev");
  await expect(tooltip.getByRole("link", { name: /View transactions/ })).toBeVisible();
});

test("phone layout: bottom bar has four tabs plus More, and charts draw", async ({
  page,
}, info) => {
  test.skip(!info.project.name.startsWith("phone"), "phone-only layout");
  await signIn(page);
  await page.goto("/bills");
  const nav = page.getByRole("navigation", { name: "Primary" }).filter({ visible: true });
  await expect(nav.getByRole("link")).toHaveCount(4);
  await nav.getByRole("button", { name: "More pages" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Mortgage" }).click();
  await expect(page).toHaveURL(/\/mortgage/);
  await page.goto("/bills");
  // Bars must have real height (they once rendered at 0px) and fit the screen.
  const bars = page.locator('[aria-label$=" details"] div.rounded-t');
  await expect(bars.first()).toBeAttached();
  await expect
    .poll(() =>
      bars.evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > 0).length),
    )
    .toBeGreaterThan(0);
  const tallest = await page
    .locator('[aria-label$=" details"] div.rounded-t')
    .evaluateAll((els) => Math.max(0, ...els.map((e) => e.getBoundingClientRect().height)));
  expect(tallest).toBeGreaterThan(20);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

import { expect, test, type Page } from "@playwright/test";

// Desktop-first Income breakdown checks at 1440 / 1280 / 390 (the config's
// projects), on synthetic mock data (lib/income-mock.ts). No real names appear.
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

test("Income page lists payers grouped with an interpretation", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/income");
  await expect(page.getByRole("heading", { name: "Income breakdown", level: 1 })).toBeVisible();

  const payers = page.locator("[data-income-payers]");
  await expect(payers.getByText("ACME PAYROLL").first()).toBeVisible();
  await expect(payers.getByText("Salary/Payroll").first()).toBeVisible();
  // The named-payer alias displays its synthetic merged name.
  await expect(payers.getByText("Acme Clinic Inc.").first()).toBeVisible();

  await expectNoHorizontalOverflow(page, `/income @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_income.png`),
    fullPage: true,
  });
});

test("Income 'Needs review' filter narrows the list", async ({ page }) => {
  await signIn(page);
  await page.goto("/income");
  const toggle = page.getByRole("button", { name: "Needs review", exact: true });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  // A low-confidence payer stays; a high-confidence salary payer drops out.
  const payers = page.locator("[data-income-payers]");
  await expect(payers.getByText("UNKNOWN DEPOSIT").first()).toBeVisible();
  await expect(payers.getByText("ACME PAYROLL")).toHaveCount(0);
});

test("Income payer expands to raw descriptions and a chart", async ({ page }) => {
  await signIn(page);
  await page.goto("/income");
  await page
    .getByRole("button", { name: /ACME PAYROLL/ })
    .first()
    .click();
  await expect(page.getByText("Raw descriptions")).toBeVisible();
  await expect(page.locator("[data-chart-tooltip]").first()).toBeVisible();
});

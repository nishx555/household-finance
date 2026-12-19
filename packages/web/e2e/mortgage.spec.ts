import { expect, test, type Page } from "@playwright/test";
// Desktop-first mortgage calculator checks at 1440 / 1280 / 390 (the config's
// projects), on synthetic mock data (lib/mortgage-mock.ts). No real balances,
// rates or payments appear.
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

test("Mortgage calculator shows the payment, schedule and charts", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/mortgage");
  await expect(page.getByRole("heading", { name: "Mortgage calculator", level: 1 })).toBeVisible();

  const results = page.locator("[data-mortgage-results]");
  await expect(results.getByText("Regular payment", { exact: false }).first()).toBeVisible();
  await expect(results.getByText("Total interest").first()).toBeVisible();
  await expect(results.getByText("Balance over time")).toBeVisible();
  await expect(results.getByText("Principal vs interest by year")).toBeVisible();
  await expect(results.getByText("Amortization schedule")).toBeVisible();

  await expectNoHorizontalOverflow(page, `/mortgage @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_mortgage.png`),
    fullPage: true,
  });
});

test("Adding an extra payment produces a baseline-vs-prepayment comparison", async ({ page }) => {
  await signIn(page);
  await page.goto("/mortgage");

  await page.getByLabel("Extra per payment ($)").fill("300");
  await expect(page.getByText("Baseline vs with prepayments")).toBeVisible();
  await expect(page.getByText("Interest saved")).toBeVisible();
  await expect(page.getByText("Time saved")).toBeVisible();
});

test("'Use my mortgage' prefills from the mock account", async ({ page }) => {
  await signIn(page);
  await page.goto("/mortgage");
  const button = page.getByRole("button", { name: "Use my mortgage" });
  await expect(button).toBeVisible();
  await button.click();
  // The synthetic prefill balance ($412,500) flows into the principal field.
  await expect(page.getByLabel("Principal / balance ($)")).toHaveValue("412500");
});

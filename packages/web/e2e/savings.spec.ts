import { expect, test, type Page } from "@playwright/test";

// Desktop-first Savings goals checks at 1440 / 1280 / 390 (the config's
// projects), on synthetic mock data (lib/savings-mock.ts). No real names appear.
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

test("Savings page shows the planner, Canada note and saved goals", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/savings");
  await expect(page.getByRole("heading", { name: "Savings goals", level: 1 })).toBeVisible();

  // Information-only Canada note (no tax advice).
  const note = page.locator("[data-savings-canada-note]");
  await expect(note).toContainText("TFSA");
  await expect(note).toContainText("not tax or financial advice");

  // Synthetic saved goals render.
  const goals = page.locator("[data-savings-goals]");
  await expect(goals.getByText("Home down payment")).toBeVisible();
  await expect(goals.getByText("Emergency fund")).toBeVisible();

  await expectNoHorizontalOverflow(page, `/savings @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_savings.png`),
    fullPage: true,
  });
});

test("Planner solves a required contribution and switches to the timeline mode", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/savings");

  const calc = page.locator("[data-savings-calculator]");
  // Target-date mode is the default: enter a target and date, read the contribution.
  await calc.getByLabel("Target amount").fill("120000");
  await calc.getByLabel("Target date").fill("2030-01-15");
  const result = page.locator("[data-savings-result]");
  await expect(result.getByText("Required monthly contribution")).toBeVisible();

  // The projection chart tooltip panel is present (Bills-style hover tooltip).
  await expect(page.locator("[data-chart-tooltip]").first()).toBeVisible();

  // Switch to contribution mode: now it solves the time to reach the goal.
  await calc.getByRole("button", { name: "Set a monthly contribution" }).click();
  await calc.getByLabel("Monthly contribution").fill("1000");
  await expect(result.getByText("Time to reach goal")).toBeVisible();
});

test("Can save a new goal from the planner", async ({ page }) => {
  await signIn(page);
  await page.goto("/savings");

  const calc = page.locator("[data-savings-calculator]");
  await calc.getByLabel("Goal name").fill("Vacation fund");
  await calc.getByLabel("Target amount").fill("8000");
  await calc.getByLabel("Target date").fill("2029-06-15");
  await calc.getByRole("button", { name: "Save goal" }).click();

  const goals = page.locator("[data-savings-goals]");
  await expect(goals.getByText("Vacation fund")).toBeVisible();
});

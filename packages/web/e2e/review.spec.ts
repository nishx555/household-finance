import { expect, test, type Page } from "@playwright/test";
// Desktop-first "Needs review" + "Apply to all similar" checks at 1440 / 1280 /
// 390 (the config's projects), on synthetic mock data (lib/review-mock.ts). No
// real names or amounts appear.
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

test("Needs review lists uncategorised groups, largest total first", async ({ page }, testInfo) => {
  await signIn(page);
  await page.goto("/review");
  await expect(page.getByRole("heading", { name: "Needs review", level: 1 })).toBeVisible();

  const groups = page.locator("[data-review-groups] > li");
  await expect(groups.first()).toContainText("MAPLE GROCERS");
  // Largest CAD total is the grocery group, so it sorts above the cafe group.
  await expect(groups.first()).not.toContainText("GREENLEAF CAFE");

  await expectNoHorizontalOverflow(page, `/review @ ${testInfo.project.name}`);
  await page.screenshot({
    path: testInfo.outputPath(`${testInfo.project.name}_review.png`),
    fullPage: true,
  });
});

test("Categorising a group previews the count and clears it from the queue", async ({ page }) => {
  await signIn(page);
  await page.goto("/review");

  const maple = page
    .locator("[data-review-groups] > li")
    .filter({ hasText: "MAPLE GROCERS" });
  await expect(maple).toHaveCount(1);
  await maple.getByRole("button", { name: /Categorise/ }).click();

  const dialog = page.getByRole("dialog", { name: "Apply to all similar" });
  await expect(dialog).toBeVisible();
  // The preview reports how many similar rows will be categorised.
  await expect(dialog.locator("[data-apply-preview]")).toContainText("will be categorised");

  await dialog.getByLabel("Category to apply").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Apply", exact: true }).click();

  // The group leaves the queue after being categorised.
  await expect(
    page.locator("[data-review-groups] > li").filter({ hasText: "MAPLE GROCERS" }),
  ).toHaveCount(0);
});

test("Transactions offers 'Apply to similar' after a category is set", async ({ page }) => {
  await signIn(page);
  await page.goto("/transactions");
  const trigger = page.getByRole("button", { name: /Apply to all similar/ }).first();
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(page.getByRole("dialog", { name: "Apply to all similar" })).toBeVisible();
});

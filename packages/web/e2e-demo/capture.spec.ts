import path from "node:path";

import { test, type Page } from "@playwright/test";

// Captures the product screenshots from the fake demo household (mock mode only;
// see playwright.demo.config.ts). Desktop shots are 1440x900; one phone shot is
// 390px wide. Output goes to docs/screenshots/ at the repo root.
const OUT = path.resolve(__dirname, "../../../docs/screenshots");

const DESKTOP = [
  { path: "/overview", heading: "Overview", file: "overview.png" },
  { path: "/bills", heading: "Bills", file: "bills.png" },
  { path: "/accounts", heading: "Accounts", file: "accounts.png" },
  { path: "/transactions", heading: "Transactions", file: "transactions.png" },
  { path: "/rules", heading: "Rules", file: "rules.png" },
] as const;

async function signIn(page: Page) {
  await page.goto("/login");
  await page.fill("#email", "demo@finance.local");
  await page.fill("#password", "password");
  await page.fill("#totp", "123456");
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/overview");
}

async function settle(page: Page, heading: string) {
  await page.getByRole("heading", { name: heading, level: 1 }).first().waitFor();
  await page.waitForLoadState("networkidle");
  // Let the 60ms-delayed mock reads resolve and the charts finish drawing.
  await page.waitForTimeout(900);
}

test("capture demo screenshots", async ({ page }) => {
  await signIn(page);

  for (const { path: p, heading, file } of DESKTOP) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(p);
    await settle(page, heading);
    await page.screenshot({ path: path.join(OUT, file) });
  }

  // Phone shot (390px wide) of the Overview.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/overview");
  await settle(page, "Overview");
  await page.screenshot({ path: path.join(OUT, "mobile.png") });
});

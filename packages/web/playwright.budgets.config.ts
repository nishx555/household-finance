import { defineConfig, devices } from "@playwright/test";

// Dedicated Playwright config for the Budgets page (Track C). Runs on its own
// port (3430) and its own Next build dir (.next-pw-c, git/eslint-ignored) so it
// never disturbs a long-running preview (web :3200 on .next-preview) or the
// other tracks' e2e runs. Mock mode (NEXT_PUBLIC_USE_MOCK=1) serves the
// synthetic lib/budgets-mock.ts data, so it needs no database.
const PORT = 3430;
const DIST = ".next-pw-c";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "budgets.spec.ts",
  outputDir: "./test-results/budgets",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
  },
  // Desktop-first: 1440 + 1280, with 390 phone width as the secondary check.
  projects: [
    {
      name: "desktop-1440",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "desktop-1280",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
    },
    {
      name: "phone-390",
      use: { ...devices["Desktop Chrome"], viewport: { width: 390, height: 844 }, hasTouch: true },
    },
  ],
  webServer: {
    command: `NEXT_DIST_DIR=${DIST} npm run build && NEXT_DIST_DIR=${DIST} npx next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: { NEXT_PUBLIC_USE_MOCK: "1", NEXT_DIST_DIR: DIST },
  },
});

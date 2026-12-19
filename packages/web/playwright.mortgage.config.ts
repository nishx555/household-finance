import { defineConfig, devices } from "@playwright/test";
// Dedicated Playwright config for the mortgage calculator page. Runs on its own
// port (3330) and its own Next build dir (.next-e2e, already git/eslint-ignored)
// so it never disturbs a long-running preview (web :3200 on .next-preview, API
// :3301) or the default phone-width run (:3100 on .next). Mock mode
// (NEXT_PUBLIC_USE_MOCK=1) serves the synthetic lib/mortgage-mock.ts data, so it
// needs no database.
const PORT = 3330;
const DIST = ".next-e2e";
export default defineConfig({
  testDir: "./e2e",
  testMatch: "mortgage.spec.ts",
  outputDir: "./test-results/mortgage",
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

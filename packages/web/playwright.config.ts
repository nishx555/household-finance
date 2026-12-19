import { defineConfig, devices } from "@playwright/test";

// Phone-width UI checks. Runs the app in mock mode (NEXT_PUBLIC_USE_MOCK=1) so it
// needs no database or imported corpus; the integration step re-runs the same
// spec against seeded real data. Two projects cover iPhone (390px) and Android
// (360px) widths.
const PORT = 3100;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "off",
  },
  // Laptop/desktop is the primary target (1440 + 1280); phone (390) is secondary.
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
    command: `npm run build && npx next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    // Default: mock mode (no DB needed). Set E2E_REAL=1 to run against the live
    // API through the Next /api proxy (API_PROXY_TARGET, default localhost:3001).
    env: process.env.E2E_REAL
      ? { API_PROXY_TARGET: process.env.API_PROXY_TARGET ?? "http://127.0.0.1:3001" }
      : { NEXT_PUBLIC_USE_MOCK: "1" },
  },
});

import { defineConfig, devices } from "@playwright/test";

// Demo screenshot capture. Runs the app in mock mode (NEXT_PUBLIC_USE_MOCK=1) so
// it draws ONLY the fully fake demo household in lib/mock.ts — never a live app
// or a real database. Uses its own port (3210) and build dir (.next-demo, via
// NEXT_DIST_DIR) so it never collides with the dev/preview servers or the
// phone-width e2e run. Captured images land in docs/screenshots/.
const PORT = 3210;

export default defineConfig({
  testDir: "./e2e-demo",
  outputDir: "./test-results-demo",
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    viewport: { width: 1440, height: 900 },
    trace: "off",
  },
  projects: [{ name: "demo", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx next build && npx next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: false,
    timeout: 240_000,
    env: { NEXT_PUBLIC_USE_MOCK: "1", NEXT_DIST_DIR: ".next-demo" },
  },
});

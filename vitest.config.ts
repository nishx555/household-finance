import { configDefaults, defineConfig } from "vitest/config";

// Root vitest run (npm test) collects the db and api unit tests. The web
// package's Playwright end-to-end specs under packages/web/e2e are run by
// Playwright (npm run test:e2e -w packages/web), not vitest, so exclude them
// here to avoid vitest trying to collect Playwright's `test` API.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "**/e2e/**", "**/e2e-demo/**", "**/.next*/**", "**/playwright*.config.*"],
  },
});

// Compose the whole API from the per-concern route modules. Exported as a
// factory so tests can mount it on a throwaway (pglite) database.
import { Hono } from "hono";
import { cors } from "hono/cors";
import { type Database } from "@finance/db";
import { loadConfig, type ApiConfig } from "./config.js";
import { type AppEnv } from "./session.js";
import { createAuthRoutes } from "./auth.js";
import { createUploadRoutes } from "./upload.js";
import { createRulesRoutes } from "./rules.js";
import { createNetworthRoutes } from "./networth.js";
import { createBillsRoutes } from "./bills.js";
import { createOverviewRoutes } from "./overview.js";
import { createIncomeRoutes } from "./income.js";
import { createReportsRoutes } from "./reports.js";
import { createAliasesRoutes } from "./aliases.js";
import { createAccountsRoutes } from "./routes/accounts.js";
import { createTransactionsRoutes } from "./routes/transactions.js";
import { createSpendingRoutes } from "./routes/spending.js";
import { createDocumentsRoutes } from "./routes/documents.js";
import { createCategoriesRoutes } from "./routes/categories.js";
import { createReviewRoutes } from "./routes/review.js";
import { createSettingsRoutes } from "./settings.js";
import { createMortgageRoutes } from "./mortgage.js";
import { createSavingsRoutes } from "./savings.js";
import { createRecurringRoutes } from "./recurring.js";
import { createBudgetsRoutes } from "./budgets.js";

export function createApp(db: Database, config: ApiConfig = loadConfig()) {
  const app = new Hono<AppEnv>();

  // The web PWA is served from a different origin in dev (Next on :3000, API on
  // :3001) and behind Tailscale in prod; allow it with credentials so the
  // session cookie is sent.
  const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:3000";
  app.use(
    "*",
    cors({
      origin: webOrigin,
      credentials: true,
    }),
  );

  app.get("/health", (c) => c.json({ status: "ok" }));

  app.route("/auth", createAuthRoutes(db, config));
  app.route("/upload", createUploadRoutes(db, config));
  app.route("/rules", createRulesRoutes(db, config));
  app.route("/transactions", createTransactionsRoutes(db, config));
  app.route("/spending", createSpendingRoutes(db, config));
  app.route("/documents", createDocumentsRoutes(db, config));
  app.route("/accounts", createAccountsRoutes(db, config));
  app.route("/categories", createCategoriesRoutes(db, config));
  app.route("/review", createReviewRoutes(db, config));
  app.route("/networth", createNetworthRoutes(db, config));
  app.route("/bills", createBillsRoutes(db, config));
  app.route("/overview", createOverviewRoutes(db, config));
  app.route("/income", createIncomeRoutes(db, config));
  app.route("/reports", createReportsRoutes(db, config));
  app.route("/aliases", createAliasesRoutes(db, config));
  app.route("/settings", createSettingsRoutes(db, config));
  app.route("/mortgage", createMortgageRoutes(db, config));
  app.route("/savings", createSavingsRoutes(db, config));
  app.route("/budgets", createBudgetsRoutes(db, config));
  app.route("/recurring", createRecurringRoutes(db, config));

  return app;
}

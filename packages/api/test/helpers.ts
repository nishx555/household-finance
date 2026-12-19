// Shared test harness: an in-process Postgres (pglite, no Docker) migrated with
// the committed packages/db migrations, plus small seed + login helpers.
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { hash as hashPassword } from "@node-rs/argon2";
import { schema, type Database } from "@finance/db";
import { loadConfig, type ApiConfig } from "../src/config.js";
import { createApp } from "../src/app.js";

const migrationsFolder = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "db",
  "migrations",
);

export interface TestContext {
  db: Database;
  app: ReturnType<typeof createApp>;
  config: ApiConfig;
}

export async function makeContext(): Promise<TestContext> {
  const client = new PGlite();
  const pg = drizzle(client, { schema });
  await migrate(pg, { migrationsFolder });
  const db = pg as unknown as Database;
  const config = loadConfig({
    COOKIE_SECURE: "false",
    PDF_STORE_PATH: mkdtempSync(join(tmpdir(), "fin-api-")),
  });
  const app = createApp(db, config);
  return { db, app, config };
}

export async function seedUser(
  db: Database,
  opts: { email: string; password: string; totpSecret?: string },
): Promise<number> {
  const passwordHash = await hashPassword(opts.password);
  const [user] = await db
    .insert(schema.users)
    .values({
      email: opts.email,
      passwordHash,
      totpSecret: opts.totpSecret ?? null,
      totpEnabled: Boolean(opts.totpSecret),
    })
    .returning({ id: schema.users.id });
  return user!.id;
}

/** Log in and return the session cookie header value ("fin_session=..."). */
export async function login(
  ctx: TestContext,
  email: string,
  password: string,
  token?: string,
): Promise<string> {
  const res = await ctx.app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, token }),
  });
  if (res.status !== 200) {
    throw new Error(`login failed: ${res.status} ${await res.text()}`);
  }
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("no session cookie set");
  const value = setCookie.split(";")[0]!;
  return value;
}

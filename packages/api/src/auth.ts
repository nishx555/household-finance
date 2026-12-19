// Auth routes: password (argon2id) + TOTP (otplib), then a server-side session.
// No public signup (users are seeded by the create-user CLI in packages/db).
import { verify as verifyPassword } from "@node-rs/argon2";
import { authenticator } from "otplib";
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { createSession, destroySession, sessionMiddleware, type AppEnv } from "./session.js";
import { loginRequest, meResponse } from "./schemas.js";

export function createAuthRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();

  app.post("/login", zValidator("json", loginRequest), async (c) => {
    const { email, password, token } = c.req.valid("json");
    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, email))
      .limit(1);

    // Uniform failure for unknown user / bad password / bad TOTP so the response
    // does not reveal which factor failed.
    const invalid = () => c.json({ error: "invalid_credentials" }, 401);
    if (!user) return invalid();

    const passwordOk = await verifyPassword(user.passwordHash, password);
    if (!passwordOk) return invalid();

    if (user.totpEnabled) {
      if (!token) return c.json({ error: "totp_required" }, 401);
      if (!user.totpSecret || !authenticator.verify({ token, secret: user.totpSecret })) {
        return invalid();
      }
    }

    await createSession(db, config, c, user.id);
    return c.json(
      meResponse.parse({
        user: { id: user.id, email: user.email, totpEnabled: user.totpEnabled },
      }),
    );
  });

  app.post("/logout", async (c) => {
    await destroySession(db, config, c);
    return c.json({ ok: true });
  });

  app.get("/me", sessionMiddleware(db, config), async (c) => {
    const userId = c.get("userId");
    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    if (!user) return c.json({ error: "unauthorized" }, 401);
    return c.json(
      meResponse.parse({
        user: { id: user.id, email: user.email, totpEnabled: user.totpEnabled },
      }),
    );
  });

  return app;
}

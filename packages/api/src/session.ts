// Session handling: a random opaque token stored in the sessions table, carried
// in an httpOnly, Secure, SameSite=Lax cookie. The middleware guards every data
// route; unauthenticated or expired sessions get a 401.
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Context } from "hono";
import type { ApiConfig } from "./config.js";

export type Variables = { userId: number };
export type AppEnv = { Variables: Variables };

export async function createSession(
  db: Database,
  config: ApiConfig,
  c: Context,
  userId: number,
): Promise<void> {
  const id = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + config.sessionTtlSeconds * 1000);
  await db.insert(schema.sessions).values({ id, userId, expiresAt });
  setCookie(c, config.cookieName, id, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "Lax",
    path: "/",
    maxAge: config.sessionTtlSeconds,
  });
}

export async function destroySession(db: Database, config: ApiConfig, c: Context): Promise<void> {
  const token = getCookie(c, config.cookieName);
  if (token) {
    await db.delete(schema.sessions).where(eq(schema.sessions.id, token));
  }
  deleteCookie(c, config.cookieName, { path: "/" });
}

export function sessionMiddleware(db: Database, config: ApiConfig) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const token = getCookie(c, config.cookieName);
    if (!token) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const [session] = await db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.id, token))
      .limit(1);
    if (!session || session.expiresAt.getTime() <= Date.now()) {
      if (session) {
        await db.delete(schema.sessions).where(eq(schema.sessions.id, token));
      }
      deleteCookie(c, config.cookieName, { path: "/" });
      return c.json({ error: "unauthorized" }, 401);
    }
    c.set("userId", session.userId);
    await next();
  });
}

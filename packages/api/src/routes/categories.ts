// GET /categories: the category tree for the transactions filter + inline editor
// and the overview pages. Read-only list of {id, name, kind}.
import { asc } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import { categoriesResponse } from "../schemas.js";

export function createCategoriesRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", async (c) => {
    const rows = await db
      .select({
        id: schema.categories.id,
        name: schema.categories.name,
        kind: schema.categories.kind,
        parentId: schema.categories.parentId,
      })
      .from(schema.categories)
      .orderBy(asc(schema.categories.name));
    return c.json(categoriesResponse.parse({ categories: rows }));
  });

  return app;
}

// GET/PUT /settings/household: the household's own-name substrings used to
// recognise own e-transfers / funds transfers during the rules pass. Stored in
// app_settings under the fixed key "household.name_patterns" as
// { "patterns": [...] }. Seeded empty (no real names ever committed); the user
// edits them at runtime.
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import {
  householdSettingsRequest,
  householdSettingsResponse,
  ownerLabelsRequest,
  ownerLabelsResponse,
} from "./schemas.js";

export const HOUSEHOLD_SETTING_KEY = "household.name_patterns";
export const OWNER_LABELS_SETTING_KEY = "owner.labels";

// Generic default labels per owner slot. No real names; the user overrides these
// at runtime via PUT /settings/owner-labels (stored only in their local DB).
export const DEFAULT_OWNER_LABELS = {
  person_a: "Person A",
  person_b: "Person B",
  joint: "Joint",
  corp: "Business",
  unknown: "Other",
} as const;

type OwnerLabels = Record<keyof typeof DEFAULT_OWNER_LABELS, string>;

/** Read the owner labels, falling back to the generic defaults when unset. */
export async function readOwnerLabels(db: Database): Promise<OwnerLabels> {
  const [row] = await db
    .select({ value: schema.appSettings.value })
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, OWNER_LABELS_SETTING_KEY))
    .limit(1);
  const value = (row?.value ?? {}) as Partial<Record<keyof OwnerLabels, unknown>>;
  const out: OwnerLabels = { ...DEFAULT_OWNER_LABELS };
  for (const key of Object.keys(DEFAULT_OWNER_LABELS) as (keyof OwnerLabels)[]) {
    const v = value[key];
    if (typeof v === "string" && v) out[key] = v;
  }
  return out;
}

/** Read the household name patterns, defaulting to [] when unset. */
export async function readHouseholdPatterns(db: Database): Promise<string[]> {
  const [row] = await db
    .select({ value: schema.appSettings.value })
    .from(schema.appSettings)
    .where(eq(schema.appSettings.key, HOUSEHOLD_SETTING_KEY))
    .limit(1);
  const value = (row?.value ?? {}) as { patterns?: unknown };
  if (!Array.isArray(value.patterns)) return [];
  return value.patterns.filter((p): p is string => typeof p === "string");
}

export function createSettingsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/household", async (c) => {
    const patterns = await readHouseholdPatterns(db);
    return c.json(householdSettingsResponse.parse({ patterns }));
  });

  app.put("/household", zValidator("json", householdSettingsRequest), async (c) => {
    const { patterns } = c.req.valid("json");
    await db
      .insert(schema.appSettings)
      .values({ key: HOUSEHOLD_SETTING_KEY, value: { patterns } })
      .onConflictDoUpdate({
        target: schema.appSettings.key,
        set: { value: { patterns }, updatedAt: new Date() },
      });
    return c.json(householdSettingsResponse.parse({ patterns }));
  });

  app.get("/owner-labels", async (c) => {
    const labels = await readOwnerLabels(db);
    return c.json(ownerLabelsResponse.parse({ labels }));
  });

  app.put("/owner-labels", zValidator("json", ownerLabelsRequest), async (c) => {
    const { labels } = c.req.valid("json");
    await db
      .insert(schema.appSettings)
      .values({ key: OWNER_LABELS_SETTING_KEY, value: labels })
      .onConflictDoUpdate({
        target: schema.appSettings.key,
        set: { value: labels, updatedAt: new Date() },
      });
    return c.json(ownerLabelsResponse.parse({ labels }));
  });

  return app;
}

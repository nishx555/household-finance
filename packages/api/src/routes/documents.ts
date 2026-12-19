// GET /documents: import status for the UI. Returns a paginated list plus a
// count per parse_status so the UI can show "N pending / M parsed / K failed".
import { count, desc, eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ApiConfig } from "../config.js";
import { sessionMiddleware, type AppEnv } from "../session.js";
import { documentsResponse, parseStatusEnum } from "../schemas.js";

const query = z.object({
  parseStatus: parseStatusEnum.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional().default(100),
  offset: z.coerce.number().int().min(0).optional().default(0),
});

export function createDocumentsRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.get("/", zValidator("query", query), async (c) => {
    const { parseStatus, limit, offset } = c.req.valid("query");
    const where = parseStatus ? eq(schema.documents.parseStatus, parseStatus) : undefined;

    const rows = await db
      .select({
        id: schema.documents.id,
        originalName: schema.documents.originalName,
        docType: schema.documents.docType,
        institutionId: schema.documents.institutionId,
        institution: schema.institutions.name,
        accountId: schema.documents.accountId,
        periodStart: schema.documents.periodStart,
        periodEnd: schema.documents.periodEnd,
        parseStatus: schema.documents.parseStatus,
        errorReason: schema.documents.errorReason,
        createdAt: schema.documents.createdAt,
      })
      .from(schema.documents)
      .leftJoin(schema.institutions, eq(schema.documents.institutionId, schema.institutions.id))
      .where(where)
      .orderBy(desc(schema.documents.createdAt), desc(schema.documents.id))
      .limit(limit)
      .offset(offset);

    const grouped = await db
      .select({ status: schema.documents.parseStatus, value: count() })
      .from(schema.documents)
      .groupBy(schema.documents.parseStatus);

    const counts: Record<string, number> = {
      pending: 0,
      parsed: 0,
      skipped: 0,
      needs_password: 0,
      failed: 0,
    };
    let total = 0;
    for (const g of grouped) {
      counts[g.status] = g.value;
      total += g.value;
    }

    return c.json(
      documentsResponse.parse({
        items: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })),
        counts,
        total,
      }),
    );
  });

  return app;
}

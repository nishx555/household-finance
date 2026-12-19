// Upload route: accept one or more statement PDFs (multipart), hash each,
// dedupe against documents.file_hash, store under PDF_STORE_PATH keyed by hash,
// and insert a pending documents row for the worker to pick up.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { schema, type Database } from "@finance/db";
import { Hono } from "hono";
import type { ApiConfig } from "./config.js";
import { sessionMiddleware, type AppEnv } from "./session.js";
import { uploadResponse } from "./schemas.js";

type UploadResult = {
  name: string;
  status: "accepted" | "duplicate" | "rejected";
  documentId: number | null;
  reason: string | null;
};

export function createUploadRoutes(db: Database, config: ApiConfig) {
  const app = new Hono<AppEnv>();
  app.use("*", sessionMiddleware(db, config));

  app.post("/", async (c) => {
    const form = await c.req.formData();
    type FormEntry = ReturnType<FormData["getAll"]>[number];
    const files = form
      .getAll("files")
      .filter((f): f is Exclude<FormEntry, string> => typeof f !== "string");
    if (files.length === 0) {
      return c.json({ error: "no files provided (use multipart field 'files')" }, 400);
    }

    await mkdir(config.pdfStorePath, { recursive: true });
    const results: UploadResult[] = [];

    for (const file of files) {
      const name = file.name || "upload.pdf";
      if (!name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
        results.push({ name, status: "rejected", documentId: null, reason: "not a PDF" });
        continue;
      }

      const bytes = Buffer.from(await file.arrayBuffer());
      const fileHash = createHash("sha256").update(bytes).digest("hex");

      const [existing] = await db
        .select({ id: schema.documents.id })
        .from(schema.documents)
        .where(eq(schema.documents.fileHash, fileHash))
        .limit(1);
      if (existing) {
        results.push({ name, status: "duplicate", documentId: existing.id, reason: null });
        continue;
      }

      const storedPath = join(config.pdfStorePath, `${fileHash}.pdf`);
      await writeFile(storedPath, bytes);

      const [inserted] = await db
        .insert(schema.documents)
        .values({
          fileHash,
          originalPath: name,
          originalName: name,
          storedPath,
          parseStatus: "pending",
        })
        .onConflictDoNothing({ target: schema.documents.fileHash })
        .returning({ id: schema.documents.id });

      if (!inserted) {
        // Lost a race against a concurrent upload of the same bytes.
        const [row] = await db
          .select({ id: schema.documents.id })
          .from(schema.documents)
          .where(eq(schema.documents.fileHash, fileHash))
          .limit(1);
        results.push({ name, status: "duplicate", documentId: row?.id ?? null, reason: null });
        continue;
      }

      results.push({ name, status: "accepted", documentId: inserted.id, reason: null });
    }

    return c.json(uploadResponse.parse({ results }));
  });

  return app;
}

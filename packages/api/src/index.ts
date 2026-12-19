import { serve } from "@hono/node-server";
import { createDb } from "@finance/db";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const db = createDb();
const config = loadConfig();
const app = createApp(db, config);

const port = Number(process.env.PORT ?? 3001);

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`API listening on http://localhost:${info.port}`);
});

export { app };

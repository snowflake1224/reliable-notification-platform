import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import pool, { migrate } from "./db.js";
import notificationsRouter from "./routes/notifications.js";

const app = express();
app.use(express.json());
app.use("/notifications", notificationsRouter);

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
app.use(express.static(publicDir));

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

export { app, pool, migrate };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  await migrate();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`API on http://localhost:${port}`);
  });
}

/*
  Short description:
  Starts the Express API, serves public/, mounts /notifications and /health.
  Exports app for tests. Does not send emails — the worker does.
*/

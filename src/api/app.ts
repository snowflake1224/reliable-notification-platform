import express, { type NextFunction, type Request, type Response } from "express";
import { fileURLToPath } from "node:url";
import type { NotificationRepository } from "../notifications/repository.js";
import { HttpError, STATUSES, type ListFilter, type NewNotification, type Status } from "../types.js";

const publicDir = fileURLToPath(new URL("../../public", import.meta.url));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseBody(body: unknown): NewNotification {
  const { recipient, subject, body: text } = (body ?? {}) as Record<string, unknown>;
  if (typeof recipient !== "string" || !EMAIL.test(recipient)) throw new HttpError(400, "recipient must be an email address");
  if (typeof subject !== "string" || subject.length < 1 || subject.length > 200) throw new HttpError(400, "subject must be 1-200 characters");
  if (typeof text !== "string" || text.length < 1 || text.length > 10_000) throw new HttpError(400, "body must be 1-10000 characters");
  return { recipient, subject, body: text };
}

function parseFilter(query: Request["query"]): ListFilter {
  const { status, recipient, limit } = query;
  const filter: ListFilter = {};
  if (status !== undefined) {
    if (typeof status !== "string" || !STATUSES.includes(status as Status)) {
      throw new HttpError(400, `status must be one of: ${STATUSES.join(", ")}`);
    }
    filter.status = status as Status;
  }
  if (typeof recipient === "string" && recipient.trim()) filter.recipient = recipient.trim();
  if (limit !== undefined) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw new HttpError(400, "limit must be an integer from 1 to 200");
    filter.limit = n;
  }
  return filter;
}

export function createApp(repo: NotificationRepository): express.Express {
  const app = express();
  app.use(express.json({ limit: "64kb" }));
  app.use(express.static(publicDir));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  /** Stores the notification and returns 202; delivery happens later through Kafka. */
  app.post("/notifications", async (req, res) => {
    const key = req.header("idempotency-key");
    if (!key || key.length > 200) throw new HttpError(400, "Idempotency-Key header is required (max 200 characters)");
    const result = await repo.create(key, parseBody(req.body));
    res.status(result.replay ? 200 : 202).json(result);
  });

  app.get("/notifications", async (req, res) => {
    res.json({ notifications: await repo.list(parseFilter(req.query)) });
  });

  app.get("/stats", async (_req, res) => {
    res.json(await repo.stats());
  });

  app.get("/notifications/:id", async (req, res) => {
    const notification = UUID.test(req.params.id) ? await repo.get(req.params.id) : null;
    if (!notification) throw new HttpError(404, "notification not found");
    res.json({ notification });
  });

  /** Requeues a failed notification. Any other state is a 409, so repeated clicks are harmless. */
  app.post("/notifications/:id/retry", async (req, res) => {
    if (!UUID.test(req.params.id)) throw new HttpError(404, "notification not found");
    const notification = await repo.requeueFailed(req.params.id);
    if (!notification) {
      if (!(await repo.get(req.params.id))) throw new HttpError(404, "notification not found");
      throw new HttpError(409, "only failed notifications can be retried");
    }
    res.status(202).json({ notification });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if ((error as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ error: "body must be valid JSON" });
    } else {
      console.error(error);
      res.status(500).json({ error: "internal error" });
    }
  });

  return app;
}

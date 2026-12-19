import { Router } from "express";
import {
  createNotification,
  getNotification,
  listNotifications,
} from "../services/notificationService.js";

const router = Router();

router.post("/", async (req, res) => {
  try {
    const idempotencyKey = req.header("idempotency-key");
    const { recipient, subject, body } = req.body || {};

    if (!idempotencyKey) {
      return res.status(400).json({ error: "Idempotency-Key header is required" });
    }
    if (!recipient || !subject || !body) {
      return res.status(400).json({ error: "recipient, subject and body are required" });
    }

    const result = await createNotification({
      recipient,
      subject,
      body,
      idempotencyKey,
    });

    // 202 = stored for later delivery (or replay of an existing store).
    return res.status(202).json(result);
  } catch (err) {
    if (err.status === 409) {
      return res.status(409).json({ error: err.message });
    }
    console.error(err);
    return res.status(500).json({ error: "server error" });
  }
});

router.get("/", async (_req, res) => {
  try {
    const notifications = await listNotifications();
    res.json({ notifications });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "server error" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const notification = await getNotification(req.params.id);
    if (!notification) {
      return res.status(404).json({ error: "notification not found" });
    }
    res.json({ notification });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "server error" });
  }
});

export default router;

/*
  Short description:
  HTTP handlers for POST/GET /notifications. POST validates input, then relies on
  createNotification for insert / replay / 409 conflict.
*/

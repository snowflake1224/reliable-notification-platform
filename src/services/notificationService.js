import pool from "../db.js";

export async function createNotification({ recipient, subject, body, idempotencyKey }) {
  // Try to insert. If the key already exists, Postgres skips the insert.
  const inserted = await pool.query(
    `INSERT INTO notifications (recipient, subject, body, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING *`,
    [recipient, subject, body, idempotencyKey]
  );

  if (inserted.rows[0]) {
    return { notification: inserted.rows[0], replay: false };
  }

  // Key already existed — load that row and compare the payload.
  const existing = await pool.query(
    `SELECT * FROM notifications WHERE idempotency_key = $1`,
    [idempotencyKey]
  );
  const row = existing.rows[0];

  const samePayload =
    row.recipient === recipient &&
    row.subject === subject &&
    row.body === body;

  if (samePayload) {
    // Safe client retry: return the original notification.
    return { notification: row, replay: true };
  }

  // Same key, different body — reject.
  const err = new Error("Idempotency-Key reused with different payload");
  err.status = 409;
  throw err;
}

export async function listNotifications() {
  const result = await pool.query(
    `SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50`
  );
  return result.rows;
}

export async function getNotification(id) {
  const result = await pool.query(
    `SELECT * FROM notifications WHERE id = $1`,
    [id]
  );
  return result.rows[0] || null;
}

/*
  Short description:
  DB helpers for notifications. createNotification is idempotent: new key inserts,
  same key + same payload replays, same key + different payload throws 409.
*/

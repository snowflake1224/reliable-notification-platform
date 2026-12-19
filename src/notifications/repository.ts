import type pg from "pg";
import { HttpError, type NewNotification, type Notification } from "../types.js";

export interface CreateResult {
  notification: Notification;
  replay: boolean;
}

function toNotification(row: Record<string, any>): Notification {
  return {
    id: row.id,
    idempotencyKey: row.idempotency_key,
    recipient: row.recipient,
    subject: row.subject,
    body: row.body,
    status: row.status,
    attempts: row.attempts,
    lastError: row.last_error,
    nextAttemptAt: row.next_attempt_at,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    sentAt: row.sent_at
  };
}

/**
 * All state changes are single SQL statements guarded by the expected current state,
 * so two processes racing on the same row cannot both win. Times come from Postgres
 * `now()`, so every process uses the same clock.
 */
export class NotificationRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Same key + same payload returns the original row; same key + different payload is a 409. */
  async create(idempotencyKey: string, input: NewNotification): Promise<CreateResult> {
    const inserted = await this.pool.query(
      `INSERT INTO notifications (idempotency_key, recipient, subject, body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [idempotencyKey, input.recipient, input.subject, input.body]
    );
    if (inserted.rows[0]) return { notification: toNotification(inserted.rows[0]), replay: false };

    const existing = await this.pool.query("SELECT * FROM notifications WHERE idempotency_key = $1", [
      idempotencyKey
    ]);
    const notification = toNotification(existing.rows[0]);
    const samePayload =
      notification.recipient === input.recipient &&
      notification.subject === input.subject &&
      notification.body === input.body;
    if (!samePayload) throw new HttpError(409, "Idempotency-Key was already used with a different payload");
    return { notification, replay: true };
  }

  async get(id: string): Promise<Notification | null> {
    const { rows } = await this.pool.query("SELECT * FROM notifications WHERE id = $1", [id]);
    return rows[0] ? toNotification(rows[0]) : null;
  }

  async list(limit = 50): Promise<Notification[]> {
    const { rows } = await this.pool.query("SELECT * FROM notifications ORDER BY created_at DESC LIMIT $1", [limit]);
    return rows.map(toNotification);
  }

  /**
   * Locks up to `limit` due rows that are not yet on Kafka (skipping rows another relay
   * has locked), hands them to `publish`, and marks them published in the same
   * transaction. If `publish` throws, nothing is marked and the rows are retried later.
   */
  async publishDue(limit: number, publish: (batch: Notification[]) => Promise<void>): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT * FROM notifications
         WHERE status = 'pending' AND published_at IS NULL AND next_attempt_at <= now()
         ORDER BY next_attempt_at
         LIMIT $1
         FOR UPDATE SKIP LOCKED`,
        [limit]
      );
      if (rows.length > 0) {
        const batch = rows.map(toNotification);
        await publish(batch);
        await client.query(
          "UPDATE notifications SET published_at = now(), updated_at = now() WHERE id = ANY($1::uuid[])",
          [batch.map((n) => n.id)]
        );
      }
      await client.query("COMMIT");
      return rows.length;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  /** A worker that died mid-send never finishes its row. Once the lease runs out, put it back in line. */
  async releaseExpiredLeases(maxAttempts: number): Promise<number> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications
       SET status = CASE WHEN attempts >= $1 THEN 'failed' ELSE 'pending' END,
           published_at = NULL, lease_until = NULL,
           last_error = 'worker lease expired', updated_at = now()
       WHERE status = 'sending' AND lease_until < now()`,
      [maxAttempts]
    );
    return rowCount ?? 0;
  }

  /**
   * Kafka may deliver the same event more than once. Only one caller can move a row
   * from 'pending' to 'sending'; everyone else gets null and skips it.
   *
   * Do not filter on `published_at` here: a worker can receive the event before the relay
   * commits, and would then see the old row and drop the event. With this filter the row
   * still matches, so the worker waits for the relay's row lock and claims it after commit.
   */
  async claim(id: string, leaseMs: number): Promise<Notification | null> {
    const { rows } = await this.pool.query(
      `UPDATE notifications
       SET status = 'sending', attempts = attempts + 1,
           lease_until = now() + $2 * interval '1 millisecond', updated_at = now()
       WHERE id = $1 AND status = 'pending' AND next_attempt_at <= now()
       RETURNING *`,
      [id, leaseMs]
    );
    return rows[0] ? toNotification(rows[0]) : null;
  }

  // The `attempts = $2` guard means a worker whose lease expired (and whose row was
  // claimed again by someone else) cannot overwrite the newer attempt's result.

  async markSent(id: string, attempt: number): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications
       SET status = 'sent', sent_at = now(), lease_until = NULL, last_error = NULL, updated_at = now()
       WHERE id = $1 AND status = 'sending' AND attempts = $2`,
      [id, attempt]
    );
    return rowCount === 1;
  }

  async scheduleRetry(id: string, attempt: number, delayMs: number, error: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications
       SET status = 'pending', published_at = NULL, lease_until = NULL, last_error = $3,
           next_attempt_at = now() + $4 * interval '1 millisecond', updated_at = now()
       WHERE id = $1 AND status = 'sending' AND attempts = $2`,
      [id, attempt, error, delayMs]
    );
    return rowCount === 1;
  }

  async markFailed(id: string, attempt: number, error: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE notifications
       SET status = 'failed', lease_until = NULL, last_error = $3, updated_at = now()
       WHERE id = $1 AND status = 'sending' AND attempts = $2`,
      [id, attempt, error]
    );
    return rowCount === 1;
  }
}

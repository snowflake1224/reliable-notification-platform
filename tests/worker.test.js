import assert from "node:assert/strict";
import test from "node:test";
import pool, { migrate } from "../src/db.js";
import { claimNextJob, processOne } from "../src/worker.js";

await migrate();

async function clearQueue() {
  await pool.query(
    `UPDATE notifications
     SET status = 'SENT'
     WHERE status IN ('PENDING', 'PROCESSING')`
  );
}

async function insertPending(suffix) {
  const key = "worker-" + suffix + "-" + Date.now() + "-" + Math.random();
  const result = await pool.query(
    `INSERT INTO notifications (recipient, subject, body, idempotency_key)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    ["a@test.com", "Hi", "Hello", key]
  );
  return result.rows[0];
}

test("successful email delivery", async () => {
  await clearQueue();
  const row = await insertPending("ok");
  const sent = [];

  await processOne(async (mail) => {
    sent.push(mail);
  });

  const updated = await pool.query(`SELECT status FROM notifications WHERE id = $1`, [row.id]);
  assert.equal(updated.rows[0].status, "SENT");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].recipient, "a@test.com");
});

test("failed email delivery and retry", async () => {
  await clearQueue();
  const row = await insertPending("retry");

  await processOne(async () => {
    throw new Error("smtp down");
  });

  const updated = await pool.query(
    `SELECT status, attempts, next_retry_at FROM notifications WHERE id = $1`,
    [row.id]
  );
  assert.equal(updated.rows[0].status, "PENDING");
  assert.equal(updated.rows[0].attempts, 1);
  assert.ok(new Date(updated.rows[0].next_retry_at) > new Date());
});

test("notification becomes FAILED after three attempts", async () => {
  await clearQueue();
  const row = await insertPending("fail");
  await pool.query(
    `UPDATE notifications
     SET attempts = 2, status = 'PENDING', next_retry_at = now()
     WHERE id = $1`,
    [row.id]
  );

  await processOne(async () => {
    throw new Error("still down");
  });

  const updated = await pool.query(
    `SELECT status, attempts FROM notifications WHERE id = $1`,
    [row.id]
  );
  assert.equal(updated.rows[0].attempts, 3);
  assert.equal(updated.rows[0].status, "FAILED");
});

test("two workers do not claim the same notification", async () => {
  await clearQueue();
  const row = await insertPending("race");

  const [a, b] = await Promise.all([claimNextJob(), claimNextJob()]);
  const claimed = [a, b].filter(Boolean);

  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].id, row.id);

  await pool.query(`UPDATE notifications SET status = 'SENT' WHERE id = $1`, [row.id]);
});

test.after(async () => {
  await pool.end();
});

/*
  Short description:
  Worker tests: successful send, retry after failure, FAILED after 3 attempts, and SKIP LOCKED race.
*/

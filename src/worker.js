import path from "node:path";
import { fileURLToPath } from "node:url";
import pool from "./db.js";
import { sendEmail } from "./email.js";

const POLL_MS = Number(process.env.WORKER_POLL_MS) || 1000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_SECONDS = 5;

export async function claimNextJob() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const result = await client.query(
      `WITH next_job AS (
         SELECT id
         FROM notifications
         WHERE status = 'PENDING'
           AND next_retry_at <= now()
         ORDER BY next_retry_at ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE notifications n
       SET status = 'PROCESSING',
           attempts = n.attempts + 1,
           updated_at = now()
       FROM next_job
       WHERE n.id = next_job.id
       RETURNING n.*`
    );

    await client.query("COMMIT");
    return result.rows[0] || null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function markSent(id) {
  await pool.query(
    `UPDATE notifications
     SET status = 'SENT', updated_at = now()
     WHERE id = $1 AND status = 'PROCESSING'`,
    [id]
  );
}

export async function markRetryOrFailed(job, errorMessage) {
  if (job.attempts >= MAX_ATTEMPTS) {
    await pool.query(
      `UPDATE notifications
       SET status = 'FAILED', updated_at = now()
       WHERE id = $1 AND status = 'PROCESSING'`,
      [job.id]
    );
    console.log(`FAILED ${job.id} after ${job.attempts} attempts: ${errorMessage}`);
    return;
  }

  await pool.query(
    `UPDATE notifications
     SET status = 'PENDING',
         next_retry_at = now() + ($2 * interval '1 second'),
         updated_at = now()
     WHERE id = $1 AND status = 'PROCESSING'`,
    [job.id, RETRY_DELAY_SECONDS]
  );
  console.log(
    `retry ${job.id} attempt ${job.attempts}/${MAX_ATTEMPTS} in ${RETRY_DELAY_SECONDS}s: ${errorMessage}`
  );
}

export async function processOne(send = sendEmail) {
  const job = await claimNextJob();
  if (!job) return false;

  try {
    await send({
      recipient: job.recipient,
      subject: job.subject,
      body: job.body,
    });
    await markSent(job.id);
    console.log(`SENT ${job.id} to ${job.recipient}`);
  } catch (err) {
    await markRetryOrFailed(job, err.message || String(err));
  }

  return true;
}

async function loop() {
  console.log(`Worker polling every ${POLL_MS}ms (max ${MAX_ATTEMPTS} attempts)`);
  for (;;) {
    try {
      const didWork = await processOne();
      if (!didWork) {
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
    } catch (err) {
      console.error("worker error:", err);
      await new Promise((r) => setTimeout(r, POLL_MS));
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  loop();
}

/*
  Short description:
  Claims PENDING jobs with FOR UPDATE SKIP LOCKED, sends email via Mailpit,
  marks SENT on success, or PENDING+5s / FAILED after 3 attempts on failure.
*/

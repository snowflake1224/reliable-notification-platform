import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NotificationRepository } from "../../src/notifications/repository.js";
import { Relay } from "../../src/relay/relay.js";
import { NotificationWorker, type WorkerOptions } from "../../src/worker/worker.js";
import { createPublished, FakeMailer, publishNow, RecordingPublisher, resetTable, testPool, unique } from "./helpers.js";

const pool = testPool();
const repo = new NotificationRepository(pool);
const options: WorkerOptions = { dlqTopic: "dlq", maxAttempts: 3, leaseMs: 30_000, retryDelayMs: () => 60_000 };

let mailer: FakeMailer;
let publisher: RecordingPublisher;
let worker: NotificationWorker;

beforeEach(async () => {
  await resetTable(pool);
  mailer = new FakeMailer();
  publisher = new RecordingPublisher();
  worker = new NotificationWorker(repo, mailer, publisher, options);
});

afterAll(async () => {
  await pool.end();
});

describe("NotificationWorker", () => {
  it("sends the email and marks the notification sent", async () => {
    const n = await createPublished(repo, pool);
    expect(await worker.handle(n.id)).toBe("sent");
    expect(mailer.sent).toEqual([n.id]);
    expect(await repo.get(n.id)).toMatchObject({ status: "sent", attempts: 1, lastError: null });
  });

  it("sends once when the same event is handled 20 times at the same moment", async () => {
    const n = await createPublished(repo, pool);
    mailer.delayMs = 50;
    const outcomes = await Promise.all(Array.from({ length: 20 }, () => worker.handle(n.id)));

    expect(outcomes.filter((o) => o === "sent")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "skipped")).toHaveLength(19);
    expect(mailer.sent).toHaveLength(1);
  });

  it("ignores events for rows that are sent already or whose retry is not due yet", async () => {
    const n = await createPublished(repo, pool);
    await worker.handle(n.id);
    expect(await worker.handle(n.id)).toBe("skipped");

    const { notification: later } = await repo.create(unique("key"), { recipient: "a@b.co", subject: "s", body: "b" });
    await pool.query("UPDATE notifications SET next_attempt_at = now() + interval '1 minute' WHERE id = $1", [later.id]);
    expect(await worker.handle(later.id)).toBe("skipped"); // a stale duplicate must not jump the backoff
    expect(mailer.sent).toHaveLength(1);
  });

  it("does not lose an event that a worker receives before the relay has committed", async () => {
    const ids = await Promise.all(
      Array.from({ length: 20 }, async () => (await repo.create(unique("key"), { recipient: "a@b.co", subject: "s", body: "b" })).notification.id)
    );
    const handled: Promise<string>[] = [];
    // The "Kafka" here delivers each event to the worker immediately, while the relay's transaction is still open.
    const relay = new Relay(
      repo,
      { publish: async (_topic, messages) => void handled.push(...messages.map((m) => worker.handle(JSON.parse(m.value).id))) },
      { topic: "t", batchSize: 100, idleMs: 0, maxAttempts: 3 }
    );
    await relay.runOnce();

    expect(await Promise.all(handled)).toEqual(ids.map(() => "sent"));
    expect(mailer.sent.sort()).toEqual([...ids].sort());
  });

  it("schedules a retry with backoff, then succeeds on the next attempt", async () => {
    const n = await createPublished(repo, pool);
    mailer.failWith = "SMTP 451 try again later";
    expect(await worker.handle(n.id)).toBe("retry");

    const afterFailure = await repo.get(n.id);
    expect(afterFailure).toMatchObject({ status: "pending", attempts: 1, publishedAt: null, lastError: "SMTP 451 try again later" });
    expect(afterFailure!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 50_000);

    mailer.failWith = null;
    await publishNow(pool, n.id); // what the relay does once the delay has passed
    expect(await worker.handle(n.id)).toBe("sent");
    expect(await repo.get(n.id)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("marks the notification failed after the last attempt and publishes it to the DLQ once", async () => {
    const n = await createPublished(repo, pool);
    mailer.failWith = "mailbox does not exist";

    const outcomes = [];
    for (let i = 0; i < options.maxAttempts; i++) {
      outcomes.push(await worker.handle(n.id));
      await publishNow(pool, n.id);
    }
    expect(outcomes).toEqual(["retry", "retry", "failed"]);
    expect(await repo.get(n.id)).toMatchObject({ status: "failed", attempts: 3 });
    expect(publisher.messages).toHaveLength(1);
    expect(publisher.messages[0].topic).toBe("dlq");
    expect(JSON.parse(publisher.messages[0].value)).toMatchObject({ id: n.id, attempts: 3 });

    expect(await worker.handle(n.id)).toBe("skipped");
  });

  it("does not let a worker with an expired lease overwrite a newer attempt", async () => {
    const n = await createPublished(repo, pool);
    const slowWorker = await repo.claim(n.id, 1); // claims, then "freezes" past its 1 ms lease
    await new Promise((r) => setTimeout(r, 20));

    expect(await repo.releaseExpiredLeases(options.maxAttempts)).toBe(1);
    await publishNow(pool, n.id);
    expect(await worker.handle(n.id)).toBe("sent"); // attempt 2 by a healthy worker

    expect(await repo.markSent(n.id, slowWorker!.attempts)).toBe(false);
    expect(await repo.scheduleRetry(n.id, slowWorker!.attempts, 1000, "late")).toBe(false);
    expect(await repo.get(n.id)).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("fails a row whose lease expires on its last attempt instead of retrying forever", async () => {
    const n = await createPublished(repo, pool);
    await pool.query("UPDATE notifications SET attempts = $2 WHERE id = $1", [n.id, options.maxAttempts - 1]);
    await repo.claim(n.id, 1);
    await new Promise((r) => setTimeout(r, 20));

    await repo.releaseExpiredLeases(options.maxAttempts);
    expect(await repo.get(n.id)).toMatchObject({ status: "failed", lastError: "worker lease expired" });
  });
});

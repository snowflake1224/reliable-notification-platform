import type { KafkaJS } from "@confluentinc/kafka-javascript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublisher, ensureTopics, type EventPublisher, type KafkaMessage } from "../../src/kafka.js";
import { SmtpMailer } from "../../src/mail/mailer.js";
import { NotificationRepository } from "../../src/notifications/repository.js";
import { Relay } from "../../src/relay/relay.js";
import { startConsumer } from "../../src/worker/consumer.js";
import { NotificationWorker } from "../../src/worker/worker.js";
import { MAILPIT_API, postNotification, resetTable, startApi, testKafka, testPool, unique, waitFor } from "./helpers.js";

const pool = testPool();
const repo = new NotificationRepository(pool);
const kafka = testKafka();
const mailer = new SmtpMailer("localhost", 51025);
const topic = unique("e2e");
const consumers: KafkaJS.Consumer[] = [];
let publisher: EventPublisher & { disconnect(): Promise<void> };
let relay: Relay;
let relayDone: Promise<void>;
let api: Awaited<ReturnType<typeof startApi>>;

/** Publishes every event twice, the way Kafka can redeliver after a crash or rebalance. */
function duplicating(inner: EventPublisher): EventPublisher {
  return { publish: (t: string, messages: KafkaMessage[]) => inner.publish(t, [...messages, ...messages]) };
}

async function mailpitCount(subjectTag: string): Promise<number> {
  const res = await fetch(`${MAILPIT_API}/search?query=${encodeURIComponent(`subject:"${subjectTag}"`)}&limit=1`);
  return (await res.json()).messages_count;
}

beforeAll(async () => {
  await resetTable(pool);
  await ensureTopics(kafka, [topic, `${topic}.dlq`], 6);
  publisher = await createPublisher(kafka);

  for (let i = 0; i < 3; i++) {
    const worker = new NotificationWorker(repo, mailer, publisher, {
      dlqTopic: `${topic}.dlq`,
      maxAttempts: 5,
      leaseMs: 30_000,
      retryDelayMs: () => 500
    });
    consumers.push(await startConsumer(kafka, worker, { topic, groupId: `${topic}-workers`, partitionsInParallel: 2 }));
  }

  relay = new Relay(repo, duplicating(publisher), { topic, batchSize: 50, idleMs: 50, maxAttempts: 5 });
  relayDone = relay.start();
  api = await startApi(pool);
});

afterAll(async () => {
  relay.stop();
  await relayDone;
  await api.close();
  await Promise.all(consumers.map((c) => c.disconnect()));
  await publisher.disconnect();
  mailer.close();
  await pool.end();
});

describe("API -> Postgres -> relay -> Kafka -> 3 workers -> SMTP", () => {
  it("delivers 100 notifications exactly once each, even though every Kafka event arrives twice", async () => {
    const tag = unique("e2e");
    const responses = await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        postNotification(api.url, `${tag}-${i}`, { recipient: `user${i % 7}@example.com`, subject: `${tag} #${i}`, body: "hello" })
      )
    );
    expect(responses.every((r) => r.status === 202)).toBe(true);

    await waitFor(async () => {
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE status = 'sent'");
      return rows[0].n === 100;
    }, 45_000);

    const { rows } = await pool.query("SELECT max(attempts)::int AS max_attempts FROM notifications");
    expect(rows[0].max_attempts).toBe(1);
    await waitFor(async () => (await mailpitCount(tag)) >= 100, 10_000);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await mailpitCount(tag)).toBe(100);
  });
});

import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import type { KafkaJS } from "@confluentinc/kafka-javascript";
import { createApp } from "../../src/api/app.js";
import { createPool } from "../../src/db.js";
import { createKafka, type EventPublisher, type KafkaMessage } from "../../src/kafka.js";
import type { Mailer } from "../../src/mail/mailer.js";
import { NotificationRepository } from "../../src/notifications/repository.js";
import type { Notification } from "../../src/types.js";

export const DATABASE_URL = "postgres://notify:notify@localhost:55433/notifications_test";
export const BROKERS = ["localhost:59092"];
export const MAILPIT_API = "http://localhost:58025/api/v1";

export function testPool(): pg.Pool {
  return createPool(DATABASE_URL, 20);
}

export function testKafka(): KafkaJS.Kafka {
  return createKafka(BROKERS, "tests");
}

export function unique(prefix: string): string {
  return `${prefix}-${randomUUID().slice(0, 8)}`;
}

export async function resetTable(pool: pg.Pool): Promise<void> {
  await pool.query("TRUNCATE notifications");
}

/** Creates a notification and marks it as already published to Kafka, ready for a worker. */
export async function createPublished(repo: NotificationRepository, pool: pg.Pool, recipient = "user@example.com"): Promise<Notification> {
  const { notification } = await repo.create(unique("key"), { recipient, subject: "Hi", body: "Hello" });
  await publishNow(pool, notification.id);
  return notification;
}

export async function publishNow(pool: pg.Pool, id: string): Promise<void> {
  await pool.query("UPDATE notifications SET published_at = now(), next_attempt_at = now() WHERE id = $1", [id]);
}

export class FakeMailer implements Mailer {
  readonly sent: string[] = [];
  failWith: string | null = null;
  delayMs = 0;

  async send(notification: Notification): Promise<void> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push(notification.id);
  }
}

export class RecordingPublisher implements EventPublisher {
  readonly messages: (KafkaMessage & { topic: string })[] = [];
  failWith: string | null = null;

  async publish(topic: string, messages: KafkaMessage[]): Promise<void> {
    if (this.failWith) throw new Error(this.failWith);
    this.messages.push(...messages.map((m) => ({ ...m, topic })));
  }
}

/** Reads a topic from the beginning until `expected` messages arrive, then waits `settleMs` more to catch duplicates. */
export async function readTopic(kafka: KafkaJS.Kafka, topic: string, expected: number, settleMs = 1500): Promise<KafkaMessage[]> {
  const received: KafkaMessage[] = [];
  const consumer = kafka.consumer({ kafkaJS: { groupId: unique("reader"), fromBeginning: true } });
  await consumer.connect();
  await consumer.subscribe({ topics: [topic] });
  await consumer.run({
    eachMessage: async ({ message }) => {
      received.push({ key: message.key?.toString() ?? "", value: message.value?.toString() ?? "" });
    }
  });
  await waitFor(() => received.length >= expected, 30_000);
  await new Promise((r) => setTimeout(r, settleMs));
  await consumer.disconnect();
  return received;
}

export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`condition not met within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

export async function startApi(pool: pg.Pool): Promise<{ url: string; close(): Promise<void> }> {
  const server = createApp(new NotificationRepository(pool)).listen(0);
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(() => r())) };
}

export function postNotification(url: string, key: string, body: object): Promise<Response> {
  return fetch(`${url}/notifications`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(body)
  });
}

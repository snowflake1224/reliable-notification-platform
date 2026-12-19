import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPublisher, ensureTopics, type EventPublisher } from "../../src/kafka.js";
import { NotificationRepository } from "../../src/notifications/repository.js";
import { Relay } from "../../src/relay/relay.js";
import { readTopic, RecordingPublisher, resetTable, testKafka, testPool, unique } from "./helpers.js";

const pool = testPool();
const repo = new NotificationRepository(pool);
const kafka = testKafka();
let kafkaPublisher: EventPublisher & { disconnect(): Promise<void> };

async function createMany(count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const { notification } = await repo.create(unique("key"), { recipient: `user${i % 10}@example.com`, subject: "s", body: "b" });
    ids.push(notification.id);
  }
  return ids;
}

async function drain(relay: Relay): Promise<void> {
  while ((await relay.runOnce()) > 0);
}

beforeAll(async () => {
  kafkaPublisher = await createPublisher(kafka);
});

beforeEach(async () => {
  await resetTable(pool);
});

afterAll(async () => {
  await kafkaPublisher.disconnect();
  await pool.end();
});

describe("Relay", () => {
  it("publishes every row exactly once when 3 relays run at the same time", async () => {
    const topic = unique("relay-test");
    await ensureTopics(kafka, [topic], 6);
    const ids = await createMany(300);

    const relays = Array.from(
      { length: 3 },
      () => new Relay(repo, kafkaPublisher, { topic, batchSize: 25, idleMs: 0, maxAttempts: 5 })
    );
    await Promise.all(relays.map(drain));

    const messages = await readTopic(kafka, topic, ids.length);
    const published = messages.map((m) => JSON.parse(m.value).id);
    expect(published).toHaveLength(300);
    expect(new Set(published)).toEqual(new Set(ids));

    const { rows } = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE published_at IS NULL");
    expect(rows[0].n).toBe(0);
  });

  it("keys each message by recipient, so one recipient's emails share a partition", async () => {
    const publisher = new RecordingPublisher();
    const relay = new Relay(repo, publisher, { topic: "t", batchSize: 100, idleMs: 0, maxAttempts: 5 });
    await repo.create(unique("key"), { recipient: "alice@example.com", subject: "s", body: "b" });
    await relay.runOnce();
    expect(publisher.messages[0].key).toBe("alice@example.com");
  });

  it("leaves rows unpublished when Kafka is unavailable, and publishes them on the next pass", async () => {
    const ids = await createMany(5);
    const publisher = new RecordingPublisher();
    const relay = new Relay(repo, publisher, { topic: "t", batchSize: 100, idleMs: 0, maxAttempts: 5 });

    publisher.failWith = "broker not available";
    await expect(relay.runOnce()).rejects.toThrow("broker not available");
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE published_at IS NULL");
    expect(rows[0].n).toBe(5);

    publisher.failWith = null;
    expect(await relay.runOnce()).toBe(5);
    expect(publisher.messages.map((m) => JSON.parse(m.value).id).sort()).toEqual([...ids].sort());
  });

  it("waits until a retry is due before publishing it again", async () => {
    const [id] = await createMany(1);
    await pool.query("UPDATE notifications SET next_attempt_at = now() + interval '1 minute' WHERE id = $1", [id]);
    const publisher = new RecordingPublisher();
    const relay = new Relay(repo, publisher, { topic: "t", batchSize: 100, idleMs: 0, maxAttempts: 5 });

    expect(await relay.runOnce()).toBe(0);
    await pool.query("UPDATE notifications SET next_attempt_at = now() WHERE id = $1", [id]);
    expect(await relay.runOnce()).toBe(1);
  });

  it("puts a row back in line when its worker's lease expires", async () => {
    const [id] = await createMany(1);
    const publisher = new RecordingPublisher();
    const relay = new Relay(repo, publisher, { topic: "t", batchSize: 100, idleMs: 0, maxAttempts: 5 });
    await relay.runOnce();
    await repo.claim(id, 1); // a worker claims it and then crashes
    await new Promise((r) => setTimeout(r, 20));

    expect(await relay.runOnce()).toBe(1);
    expect(publisher.messages.map((m) => JSON.parse(m.value).id)).toEqual([id, id]);
  });
});

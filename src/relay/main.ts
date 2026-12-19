import { config } from "../config.js";
import { createPool } from "../db.js";
import { createKafka, createPublisher, ensureTopics } from "../kafka.js";
import { NotificationRepository } from "../notifications/repository.js";
import { Relay } from "./relay.js";

const pool = createPool(config.databaseUrl, 4);
const kafka = createKafka(config.kafkaBrokers, "relay");
await ensureTopics(kafka, [config.topic, config.dlqTopic], config.partitions);
const publisher = await createPublisher(kafka);

const relay = new Relay(new NotificationRepository(pool), publisher, {
  topic: config.topic,
  batchSize: config.relayBatchSize,
  idleMs: config.relayIdleMs,
  maxAttempts: config.maxAttempts
});

process.on("SIGTERM", () => relay.stop());
console.log(`relay publishing to "${config.topic}"`);
await relay.start();
await publisher.disconnect();
await pool.end();

import { config } from "../config.js";
import { createPool } from "../db.js";
import { createKafka, createPublisher, ensureTopics } from "../kafka.js";
import { SmtpMailer } from "../mail/mailer.js";
import { retryDelayMs } from "../notifications/backoff.js";
import { NotificationRepository } from "../notifications/repository.js";
import { startConsumer } from "./consumer.js";
import { NotificationWorker } from "./worker.js";

const pool = createPool(config.databaseUrl, 10);
const kafka = createKafka(config.kafkaBrokers, "worker");
await ensureTopics(kafka, [config.topic, config.dlqTopic], config.partitions);
const publisher = await createPublisher(kafka);
const mailer = new SmtpMailer(config.smtpHost, config.smtpPort);

const worker = new NotificationWorker(new NotificationRepository(pool), mailer, publisher, {
  dlqTopic: config.dlqTopic,
  maxAttempts: config.maxAttempts,
  leaseMs: config.leaseMs,
  retryDelayMs: (attempt) => retryDelayMs(attempt)
});

const consumer = await startConsumer(kafka, worker, {
  topic: config.topic,
  groupId: config.consumerGroup,
  partitionsInParallel: config.workerConcurrency
});
console.log(`worker in group "${config.consumerGroup}" consuming "${config.topic}"`);

process.on("SIGTERM", async () => {
  await consumer.disconnect();
  await publisher.disconnect();
  mailer.close();
  await pool.end();
});

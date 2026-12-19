const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  databaseUrl: env.DATABASE_URL ?? "postgres://notify:notify@localhost:55433/notifications",
  kafkaBrokers: (env.KAFKA_BROKERS ?? "localhost:59092").split(","),
  topic: env.KAFKA_TOPIC ?? "notifications",
  dlqTopic: env.KAFKA_DLQ_TOPIC ?? "notifications.dlq",
  partitions: Number(env.KAFKA_PARTITIONS ?? 12),
  consumerGroup: env.KAFKA_GROUP ?? "email-workers",
  /** Partitions one worker processes at the same time; emails inside one partition go one by one. */
  workerConcurrency: Number(env.WORKER_CONCURRENCY ?? 4),
  smtpHost: env.SMTP_HOST ?? "localhost",
  smtpPort: Number(env.SMTP_PORT ?? 51025),
  maxAttempts: Number(env.MAX_ATTEMPTS ?? 5),
  leaseMs: Number(env.LEASE_MS ?? 30_000),
  relayBatchSize: Number(env.RELAY_BATCH_SIZE ?? 100),
  relayIdleMs: Number(env.RELAY_IDLE_MS ?? 200)
};

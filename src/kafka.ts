import { KafkaJS } from "@confluentinc/kafka-javascript";

export interface KafkaMessage {
  key: string;
  value: string;
}

export interface EventPublisher {
  publish(topic: string, messages: KafkaMessage[]): Promise<void>;
}

export function createKafka(brokers: string[], clientId: string): KafkaJS.Kafka {
  return new KafkaJS.Kafka({ kafkaJS: { brokers, clientId, logLevel: KafkaJS.logLevel.ERROR } });
}

export async function ensureTopics(kafka: KafkaJS.Kafka, topics: string[], partitions: number): Promise<void> {
  const admin = kafka.admin();
  await admin.connect();
  try {
    const existing = new Set(await admin.listTopics());
    const missing = topics.filter((topic) => !existing.has(topic));
    if (missing.length > 0) {
      await admin.createTopics({
        topics: missing.map((topic) => ({ topic, numPartitions: partitions, replicationFactor: 1 }))
      });
    }
  } finally {
    await admin.disconnect();
  }
}

/** Waits for every in-sync replica to confirm (acks=all); idempotence stops broker-side duplicates on producer retries. */
export async function createPublisher(kafka: KafkaJS.Kafka): Promise<EventPublisher & { disconnect(): Promise<void> }> {
  const producer = kafka.producer({ kafkaJS: { idempotent: true, acks: -1 } });
  await producer.connect();
  return {
    async publish(topic, messages) {
      await producer.send({ topic, messages });
    },
    disconnect: () => producer.disconnect()
  };
}

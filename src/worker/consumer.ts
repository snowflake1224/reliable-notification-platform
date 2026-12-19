import type { KafkaJS } from "@confluentinc/kafka-javascript";
import type { NotificationEvent } from "../types.js";
import type { NotificationWorker } from "./worker.js";

export interface ConsumerOptions {
  topic: string;
  groupId: string;
  /** How many of this consumer's partitions are processed at the same time. */
  partitionsInParallel: number;
}

export interface KeyedEvent {
  key: string;
  id: string;
}

/**
 * Handles events with different keys in parallel and events with the same key one after
 * another, in order. Kafka only orders messages per key anyway, so this keeps every guarantee
 * while one slow email no longer holds up the whole partition.
 */
export async function processByKey(events: KeyedEvent[], handle: (id: string) => Promise<unknown>): Promise<void> {
  const byKey = new Map<string, string[]>();
  for (const { key, id } of events) {
    const ids = byKey.get(key);
    if (ids) ids.push(id);
    else byKey.set(key, [id]);
  }
  await Promise.all(
    [...byKey.values()].map(async (ids) => {
      for (const id of ids) await handle(id);
    })
  );
}

/**
 * Joins the consumer group; Kafka splits the topic's partitions between all members.
 * A batch's offsets are committed only after every event in it was handled, so a crash
 * means redelivery (at-least-once), which `claim` turns into a no-op.
 */
export async function startConsumer(
  kafka: KafkaJS.Kafka,
  worker: NotificationWorker,
  options: ConsumerOptions
): Promise<KafkaJS.Consumer> {
  const consumer = kafka.consumer({ kafkaJS: { groupId: options.groupId, fromBeginning: true } });
  await consumer.connect();
  await consumer.subscribe({ topics: [options.topic] });
  await consumer.run({
    partitionsConsumedConcurrently: options.partitionsInParallel,
    eachBatch: async ({ batch }) => {
      const events = batch.messages
        .filter((message) => message.value)
        .map((message) => ({
          key: message.key?.toString() ?? "",
          id: (JSON.parse(message.value!.toString()) as NotificationEvent).id
        }));
      await processByKey(events, (id) => worker.handle(id));
    }
  });
  return consumer;
}

import type { EventPublisher } from "../kafka.js";
import type { NotificationRepository } from "../notifications/repository.js";
import type { NotificationEvent } from "../types.js";

export interface RelayOptions {
  topic: string;
  batchSize: number;
  idleMs: number;
  maxAttempts: number;
}

/**
 * Moves rows from Postgres to Kafka. Writing the row and the Kafka message in one request
 * is impossible (two systems), so the API only writes the row and this loop publishes it.
 * Several relays can run at once: SKIP LOCKED gives each one different rows.
 */
export class Relay {
  private running = false;

  constructor(
    private readonly repo: NotificationRepository,
    private readonly publisher: EventPublisher,
    private readonly options: RelayOptions
  ) {}

  /** One pass: recover dead workers' rows, then publish one batch. Returns how many were published. */
  async runOnce(): Promise<number> {
    await this.repo.releaseExpiredLeases(this.options.maxAttempts);
    return this.repo.publishDue(this.options.batchSize, (batch) =>
      this.publisher.publish(
        this.options.topic,
        batch.map((n) => ({ key: n.recipient, value: JSON.stringify({ id: n.id } satisfies NotificationEvent) }))
      )
    );
  }

  async start(): Promise<void> {
    this.running = true;
    while (this.running) {
      try {
        const published = await this.runOnce();
        if (published < this.options.batchSize) await sleep(this.options.idleMs);
      } catch (error) {
        console.error("relay pass failed:", error);
        await sleep(1000);
      }
    }
  }

  stop(): void {
    this.running = false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

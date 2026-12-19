import type { EventPublisher } from "../kafka.js";
import type { Mailer } from "../mail/mailer.js";
import type { NotificationRepository } from "../notifications/repository.js";

export type Outcome = "sent" | "retry" | "failed" | "skipped";

export interface WorkerOptions {
  dlqTopic: string;
  maxAttempts: number;
  leaseMs: number;
  retryDelayMs: (attempt: number) => number;
}

/** Handles one Kafka event: claim the row, send the email, record the result. */
export class NotificationWorker {
  constructor(
    private readonly repo: NotificationRepository,
    private readonly mailer: Mailer,
    private readonly publisher: EventPublisher,
    private readonly options: WorkerOptions
  ) {}

  async handle(id: string): Promise<Outcome> {
    const notification = await this.repo.claim(id, this.options.leaseMs);
    if (!notification) return "skipped"; // duplicate event, or already sent/failed

    const { attempts } = notification;
    try {
      await this.mailer.send(notification);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (attempts >= this.options.maxAttempts) {
        if (await this.repo.markFailed(id, attempts, message)) {
          await this.publisher.publish(this.options.dlqTopic, [
            { key: notification.recipient, value: JSON.stringify({ id, attempts, error: message }) }
          ]);
        }
        return "failed";
      }
      await this.repo.scheduleRetry(id, attempts, this.options.retryDelayMs(attempts), message);
      return "retry";
    }

    if (!(await this.repo.markSent(id, attempts))) {
      console.warn(`notification ${id}: lease expired before the send finished; it may be sent again`);
    }
    return "sent";
  }
}

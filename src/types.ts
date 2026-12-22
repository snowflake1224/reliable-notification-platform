export type Status = "pending" | "sending" | "sent" | "failed";

export const STATUSES: readonly Status[] = ["pending", "sending", "sent", "failed"];

/** Row counts for the dashboard. `retrying` rows are also counted in `pending`. */
export interface Stats {
  total: number;
  pending: number;
  retrying: number;
  sending: number;
  sent: number;
  failed: number;
}

export interface ListFilter {
  status?: Status;
  recipient?: string;
  limit?: number;
}

export interface NewNotification {
  recipient: string;
  subject: string;
  body: string;
}

export interface Notification extends NewNotification {
  id: string;
  idempotencyKey: string;
  status: Status;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: Date;
  publishedAt: Date | null;
  createdAt: Date;
  sentAt: Date | null;
}

/** What goes on the Kafka topic. The row in Postgres holds everything else. */
export interface NotificationEvent {
  id: string;
}

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

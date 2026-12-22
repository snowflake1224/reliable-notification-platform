export type Status = "pending" | "sending" | "sent" | "failed";

/** One row, as returned by the API (dates are ISO strings). */
export interface Notification {
  id: string;
  idempotencyKey: string;
  recipient: string;
  subject: string;
  body: string;
  status: Status;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string;
  publishedAt: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface Stats {
  total: number;
  pending: number;
  retrying: number;
  sending: number;
  sent: number;
  failed: number;
}

export interface NewNotification {
  recipient: string;
  subject: string;
  body: string;
}

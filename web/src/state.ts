import type { Notification } from "./types";

/**
 * Where a notification is in the pipeline. The database only stores pending / sending / sent / failed;
 * the other two are derived from `attempts` and `publishedAt`:
 *
 *   pending  - saved, the relay has not put it on Kafka yet
 *   queued   - on Kafka, waiting for a worker
 *   sending  - a worker holds it right now
 *   retrying - an earlier attempt failed; waiting for the next one
 *   sent     - the SMTP server accepted it
 *   failed   - gave up after the maximum number of attempts
 */
export type Stage = "pending" | "queued" | "sending" | "retrying" | "sent" | "failed";

export function stageOf(n: Notification): Stage {
  if (n.status === "pending") {
    if (n.attempts > 0) return "retrying";
    return n.publishedAt ? "queued" : "pending";
  }
  return n.status;
}

export interface TimelineStep {
  label: string;
  at: string | null;
  note?: string;
}

/** The steps shown in the detail panel, in the order they happen. */
export function timelineOf(n: Notification): TimelineStep[] {
  const steps: TimelineStep[] = [{ label: "Accepted by the API", at: n.createdAt }];
  if (n.publishedAt) steps.push({ label: "Published to Kafka", at: n.publishedAt });
  if (n.attempts > 0) {
    steps.push({
      label: `${n.attempts} send attempt${n.attempts === 1 ? "" : "s"}`,
      at: null,
      note: n.lastError ?? undefined
    });
  }
  const stage = stageOf(n);
  if (stage === "retrying") steps.push({ label: "Next attempt scheduled", at: n.nextAttemptAt });
  if (stage === "sent") steps.push({ label: "Sent", at: n.sentAt });
  if (stage === "failed") steps.push({ label: "Gave up", at: null, note: "Retry puts it back in line." });
  return steps;
}

export function formatTime(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function newIdempotencyKey(): string {
  return `demo-${Math.random().toString(36).slice(2, 10)}`;
}

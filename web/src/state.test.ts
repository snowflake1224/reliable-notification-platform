import { describe, expect, it } from "vitest";
import { stageOf, timelineOf } from "./state";
import type { Notification } from "./types";

function make(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    idempotencyKey: "k",
    recipient: "a@example.com",
    subject: "Hi",
    body: "Hello",
    status: "pending",
    attempts: 0,
    lastError: null,
    nextAttemptAt: "2026-12-22T10:00:00Z",
    publishedAt: null,
    createdAt: "2026-12-22T10:00:00Z",
    sentAt: null,
    ...overrides
  };
}

describe("stageOf", () => {
  it("tells apart the four kinds of pending row and passes other statuses through", () => {
    expect(stageOf(make())).toBe("pending");
    expect(stageOf(make({ publishedAt: "2026-12-22T10:00:01Z" }))).toBe("queued");
    expect(stageOf(make({ attempts: 2, lastError: "smtp down" }))).toBe("retrying");
    expect(stageOf(make({ status: "sending", attempts: 1 }))).toBe("sending");
    expect(stageOf(make({ status: "sent", attempts: 1 }))).toBe("sent");
    expect(stageOf(make({ status: "failed", attempts: 5 }))).toBe("failed");
  });
});

describe("timelineOf", () => {
  it("shows only the steps that happened", () => {
    expect(timelineOf(make()).map((s) => s.label)).toEqual(["Accepted by the API"]);
  });

  it("shows the last error and the next attempt for a retrying row", () => {
    const steps = timelineOf(make({ attempts: 2, lastError: "smtp down", publishedAt: "2026-12-22T10:00:01Z" }));
    expect(steps.map((s) => s.label)).toEqual([
      "Accepted by the API",
      "Published to Kafka",
      "2 send attempts",
      "Next attempt scheduled"
    ]);
    expect(steps[2].note).toBe("smtp down");
  });

  it("ends with Sent or Gave up", () => {
    const sent = timelineOf(make({ status: "sent", attempts: 1, sentAt: "2026-12-22T10:00:02Z" }));
    expect(sent.at(-1)).toMatchObject({ label: "Sent", at: "2026-12-22T10:00:02Z" });
    expect(sent.some((s) => s.label === "1 send attempt")).toBe(true);
    expect(timelineOf(make({ status: "failed", attempts: 5, lastError: "boom" })).at(-1)?.label).toBe("Gave up");
  });
});

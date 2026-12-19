import { describe, expect, it } from "vitest";
import { processByKey } from "../../src/worker/consumer.js";

describe("processByKey", () => {
  it("keeps the order of events with the same key and runs different keys in parallel", async () => {
    const log: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const events = [
      { key: "alice", id: "a1" },
      { key: "bob", id: "b1" },
      { key: "alice", id: "a2" },
      { key: "carol", id: "c1" },
      { key: "alice", id: "a3" },
      { key: "bob", id: "b2" }
    ];

    await processByKey(events, async (id) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 10));
      log.push(id);
      inFlight--;
    });

    expect(log.filter((id) => id.startsWith("a"))).toEqual(["a1", "a2", "a3"]);
    expect(log.filter((id) => id.startsWith("b"))).toEqual(["b1", "b2"]);
    expect(maxInFlight).toBe(3); // alice, bob and carol at the same time, never two of alice's
  });

  it("fails the batch if any event fails, so Kafka redelivers it", async () => {
    await expect(
      processByKey([{ key: "a", id: "1" }, { key: "b", id: "2" }], async (id) => {
        if (id === "2") throw new Error("db down");
      })
    ).rejects.toThrow("db down");
  });
});

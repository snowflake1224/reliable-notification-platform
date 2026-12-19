import { describe, expect, it } from "vitest";
import { retryDelayMs } from "../../src/notifications/backoff.js";

describe("retryDelayMs", () => {
  it("doubles with each attempt", () => {
    const max = () => 1;
    expect([1, 2, 3, 4].map((a) => retryDelayMs(a, 1000, 60_000, max))).toEqual([1000, 2000, 4000, 8000]);
  });

  it("never goes above the cap", () => {
    expect(retryDelayMs(20, 1000, 60_000, () => 1)).toBe(60_000);
  });

  it("adds jitter between 50% and 100% of the delay", () => {
    expect(retryDelayMs(3, 1000, 60_000, () => 0)).toBe(2000);
    for (let i = 0; i < 100; i++) {
      const delay = retryDelayMs(3);
      expect(delay).toBeGreaterThanOrEqual(2000);
      expect(delay).toBeLessThanOrEqual(4000);
    }
  });
});

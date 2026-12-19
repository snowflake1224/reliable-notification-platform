import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postNotification, startApi, testPool, unique } from "./helpers.js";

const pool = testPool();
let api: Awaited<ReturnType<typeof startApi>>;
const email = { recipient: "user@example.com", subject: "Order shipped", body: "Your order is on the way." };

beforeAll(async () => {
  api = await startApi(pool);
});

afterAll(async () => {
  await api.close();
  await pool.end();
});

describe("POST /notifications", () => {
  it("stores a new notification as pending and returns 202", async () => {
    const res = await postNotification(api.url, unique("key"), email);
    expect(res.status).toBe(202);
    const { notification, replay } = await res.json();
    expect(replay).toBe(false);
    expect(notification).toMatchObject({ status: "pending", attempts: 0, publishedAt: null });
  });

  it("returns the original notification when the same request is retried", async () => {
    const key = unique("key");
    const first = await (await postNotification(api.url, key, email)).json();
    const res = await postNotification(api.url, key, email);
    expect(res.status).toBe(200);
    const second = await res.json();
    expect(second.replay).toBe(true);
    expect(second.notification.id).toBe(first.notification.id);
  });

  it("rejects the same key with a different payload (409)", async () => {
    const key = unique("key");
    await postNotification(api.url, key, email);
    const res = await postNotification(api.url, key, { ...email, body: "something else" });
    expect(res.status).toBe(409);
  });

  it("creates exactly one row when 50 identical requests race", async () => {
    const key = unique("race");
    const responses = await Promise.all(Array.from({ length: 50 }, () => postNotification(api.url, key, email)));
    const bodies = await Promise.all(responses.map((r) => r.json()));

    expect(responses.filter((r) => r.status === 202)).toHaveLength(1);
    expect(responses.filter((r) => r.status === 200)).toHaveLength(49);
    expect(new Set(bodies.map((b) => b.notification.id)).size).toBe(1);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM notifications WHERE idempotency_key = $1", [key]);
    expect(rows[0].n).toBe(1);
  });

  it("validates input", async () => {
    const noKey = await fetch(`${api.url}/notifications`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(email)
    });
    expect(noKey.status).toBe(400);
    expect((await postNotification(api.url, unique("key"), { ...email, recipient: "not-an-email" })).status).toBe(400);
    expect((await postNotification(api.url, unique("key"), { ...email, subject: "" })).status).toBe(400);

    const badJson = await fetch(`${api.url}/notifications`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": unique("key") },
      body: "{oops"
    });
    expect(badJson.status).toBe(400);
  });
});

describe("GET /notifications/:id", () => {
  it("returns a stored notification and 404 for unknown ids", async () => {
    const created = await (await postNotification(api.url, unique("key"), email)).json();
    const found = await fetch(`${api.url}/notifications/${created.notification.id}`);
    expect(found.status).toBe(200);
    expect((await found.json()).notification.subject).toBe(email.subject);

    expect((await fetch(`${api.url}/notifications/00000000-0000-0000-0000-000000000000`)).status).toBe(404);
    expect((await fetch(`${api.url}/notifications/not-a-uuid`)).status).toBe(404);
  });
});

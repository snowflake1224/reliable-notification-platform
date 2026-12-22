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

describe("GET /notifications filters and /stats", () => {
  it("filters by status and recipient, and rejects bad filters", async () => {
    await pool.query("TRUNCATE notifications");
    const a = await (await postNotification(api.url, unique("key"), { ...email, recipient: "Ann@example.com" })).json();
    await postNotification(api.url, unique("key"), { ...email, recipient: "bob@example.com" });
    await pool.query("UPDATE notifications SET status = 'sent' WHERE id = $1", [a.notification.id]);

    const sent = await (await fetch(`${api.url}/notifications?status=sent`)).json();
    expect(sent.notifications.map((n: { id: string }) => n.id)).toEqual([a.notification.id]);

    const bob = await (await fetch(`${api.url}/notifications?recipient=BOB@example.com`)).json();
    expect(bob.notifications).toHaveLength(1);
    expect(bob.notifications[0].recipient).toBe("bob@example.com");

    const limited = await (await fetch(`${api.url}/notifications?limit=1`)).json();
    expect(limited.notifications).toHaveLength(1);

    expect((await fetch(`${api.url}/notifications?status=bogus`)).status).toBe(400);
    expect((await fetch(`${api.url}/notifications?limit=0`)).status).toBe(400);
  });

  it("counts rows per status, with retrying rows (pending after a failed attempt) shown separately", async () => {
    await pool.query("TRUNCATE notifications");
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push((await (await postNotification(api.url, unique("key"), email)).json()).notification.id);
    }
    await pool.query("UPDATE notifications SET status = 'sent' WHERE id = $1", [ids[0]]);
    await pool.query("UPDATE notifications SET status = 'failed', attempts = 5 WHERE id = $1", [ids[1]]);
    await pool.query("UPDATE notifications SET attempts = 2 WHERE id = $1", [ids[2]]); // still pending: a retry is waiting

    expect(await (await fetch(`${api.url}/stats`)).json()).toEqual({
      total: 4, pending: 2, retrying: 1, sending: 0, sent: 1, failed: 1
    });
  });
});

describe("POST /notifications/:id/retry", () => {
  it("requeues a failed notification once and refuses every other state", async () => {
    await pool.query("TRUNCATE notifications");
    const { notification } = await (await postNotification(api.url, unique("key"), email)).json();
    const retry = () => fetch(`${api.url}/notifications/${notification.id}/retry`, { method: "POST" });

    expect((await retry()).status).toBe(409); // still pending
    await pool.query(
      "UPDATE notifications SET status = 'failed', attempts = 5, published_at = now(), last_error = 'smtp down' WHERE id = $1",
      [notification.id]
    );

    const first = await Promise.all([retry(), retry(), retry()]);
    expect(first.map((r) => r.status).sort()).toEqual([202, 409, 409]); // three clicks requeue it once

    const { rows } = await pool.query("SELECT status, attempts, published_at FROM notifications WHERE id = $1", [notification.id]);
    expect(rows[0]).toMatchObject({ status: "pending", attempts: 0, published_at: null });

    expect((await fetch(`${api.url}/notifications/00000000-0000-0000-0000-000000000000/retry`, { method: "POST" })).status).toBe(404);
    expect((await fetch(`${api.url}/notifications/nope/retry`, { method: "POST" })).status).toBe(404);
  });
});

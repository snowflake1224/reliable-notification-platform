import assert from "node:assert/strict";
import test from "node:test";
import { app, migrate, pool } from "../src/server.js";

await migrate();

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
      });
    });
  });
}

test("valid notification submission", async () => {
  const { server, url } = await listen();
  try {
    const key = "test-valid-" + Date.now();
    const res = await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({
        recipient: "a@test.com",
        subject: "Hi",
        body: "Hello",
      }),
    });
    assert.equal(res.status, 202);
    const data = await res.json();
    assert.equal(data.replay, false);
    assert.equal(data.notification.status, "PENDING");
  } finally {
    server.close();
  }
});

test("invalid input", async () => {
  const { server, url } = await listen();
  try {
    const res = await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "bad-" + Date.now(),
      },
      body: JSON.stringify({ recipient: "a@test.com" }),
    });
    assert.equal(res.status, 400);
  } finally {
    server.close();
  }
});

test("duplicate submission with same idempotency key", async () => {
  const { server, url } = await listen();
  try {
    const key = "test-replay-" + Date.now();
    const body = {
      recipient: "a@test.com",
      subject: "Hi",
      body: "Hello",
    };
    const first = await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    });
    const second = await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    });
    const a = await first.json();
    const b = await second.json();
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal(b.replay, true);
    assert.equal(a.notification.id, b.notification.id);
  } finally {
    server.close();
  }
});

test("same key with different payload", async () => {
  const { server, url } = await listen();
  try {
    const key = "test-conflict-" + Date.now();
    await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({
        recipient: "a@test.com",
        subject: "Hi",
        body: "Hello",
      }),
    });
    const res = await fetch(`${url}/notifications`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: JSON.stringify({
        recipient: "a@test.com",
        subject: "Hi",
        body: "CHANGED",
      }),
    });
    assert.equal(res.status, 409);
  } finally {
    server.close();
  }
});

test.after(async () => {
  await pool.end();
});

/*
  Short description:
  API tests against real Postgres: valid create, bad input, idempotent replay, and 409 conflict.
*/

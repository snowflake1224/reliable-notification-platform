import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Notification } from "./types";

function make(overrides: Partial<Notification>): Notification {
  return {
    id: "22222222-2222-2222-2222-222222222222",
    idempotencyKey: "k1",
    recipient: "ann@example.com",
    subject: "Order shipped",
    body: "On its way.",
    status: "sent",
    attempts: 1,
    lastError: null,
    nextAttemptAt: "2026-12-22T10:00:00Z",
    publishedAt: "2026-12-22T10:00:01Z",
    createdAt: "2026-12-22T10:00:00Z",
    sentAt: "2026-12-22T10:00:02Z",
    ...overrides
  };
}

const failed = make({ id: "33333333-3333-3333-3333-333333333333", subject: "Invoice", status: "failed", attempts: 5, lastError: "smtp down", sentAt: null });
const sent = make({});
const stats = { total: 2, pending: 0, retrying: 0, sending: 0, sent: 1, failed: 1 };

let calls: { url: string; method: string }[];

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ url: input, method });
      if (input.startsWith("/stats")) return json(stats);
      if (input.endsWith("/retry")) return json({ notification: { ...failed, status: "pending", attempts: 0 } }, 202);
      if (input.startsWith("/notifications") && method === "POST") return json({ notification: sent }, 200);
      if (input.startsWith("/notifications")) {
        const wanted = new URL(input, "http://x").searchParams.get("status");
        return json({ notifications: [failed, sent].filter((n) => !wanted || n.status === wanted) });
      }
      return json({}, 404);
    })
  );
});

afterEach(() => vi.unstubAllGlobals());

describe("dashboard", () => {
  it("lists notifications with their status and shows counts", async () => {
    render(<App />);
    expect(await screen.findByText("Invoice")).toBeTruthy();
    expect(screen.getByText("Order shipped")).toBeTruthy();
    expect(screen.getAllByText("failed").length).toBeGreaterThan(0);
    expect(await screen.findByRole("button", { name: /Failed/ })).toBeTruthy();
  });

  it("filters by status through the API", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("Invoice");
    await user.click(screen.getByRole("button", { name: /Failed/ }));
    await waitFor(() => expect(screen.queryByText("Order shipped")).toBeNull());
    expect(calls.some((c) => c.url === "/notifications?status=failed")).toBe(true);
  });

  it("retries a failed notification with POST /retry", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("Invoice");
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(calls).toContainEqual({ url: `/notifications/${failed.id}/retry`, method: "POST" })
    );
  });

  it("tells the user when a send was a replay of an earlier request", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText("Invoice");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/already used/);
  });

  it("opens the detail panel with the last error", async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Invoice" }));
    const panel = await screen.findByLabelText("Notification details");
    expect(panel.textContent).toContain("smtp down");
    expect(panel.textContent).toContain("Gave up");
  });
});

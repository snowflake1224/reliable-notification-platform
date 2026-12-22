import { useState, type FormEvent } from "react";
import { ApiError, sendNotification } from "../api";
import { newIdempotencyKey } from "../state";
import type { Notification } from "../types";

interface Props {
  onSent: (notification: Notification) => void;
}

type Result = { kind: "ok" | "replay" | "error"; text: string };

/**
 * The Idempotency-Key stays the same after a send on purpose: pressing Send again shows a replay (HTTP 200,
 * same id), and changing the text first shows the 409 conflict. "New key" starts a fresh request.
 */
export function SendForm({ onSent }: Props) {
  const [key, setKey] = useState(newIdempotencyKey);
  const [recipient, setRecipient] = useState("user@example.com");
  const [subject, setSubject] = useState("Order shipped");
  const [body, setBody] = useState("Your order is on the way.");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const { notification, replay } = await sendNotification(key, { recipient, subject, body });
      setResult(
        replay
          ? { kind: "replay", text: `200: this Idempotency-Key was already used with the same content. Returned the original (${notification.id.slice(0, 8)}); nothing new was queued.` }
          : { kind: "ok", text: `202: accepted and queued (${notification.id.slice(0, 8)}).` }
      );
      onSent(notification);
    } catch (e) {
      const message = e instanceof ApiError ? `${e.status}: ${e.message}` : "Could not reach the API.";
      setResult({ kind: "error", text: message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card send" onSubmit={submit}>
      <h2>Send a notification</h2>
      <label>
        Idempotency-Key
        <span className="row">
          <input value={key} onChange={(e) => setKey(e.target.value)} required maxLength={200} />
          <button type="button" className="secondary" onClick={() => setKey(newIdempotencyKey())}>
            New key
          </button>
        </span>
      </label>
      <label>
        Recipient
        <input type="email" value={recipient} onChange={(e) => setRecipient(e.target.value)} required />
      </label>
      <label>
        Subject
        <input value={subject} onChange={(e) => setSubject(e.target.value)} required maxLength={200} />
      </label>
      <label>
        Body
        <textarea value={body} onChange={(e) => setBody(e.target.value)} required rows={3} maxLength={10000} />
      </label>
      <button type="submit" disabled={busy}>
        {busy ? "Sending..." : "Send"}
      </button>
      <p className={`result ${result?.kind ?? ""}`} role="status">
        {result?.text}
      </p>
    </form>
  );
}

import { formatTime, timelineOf } from "../state";
import type { Notification } from "../types";
import { StageBadge } from "./NotificationTable";

interface Props {
  notification: Notification;
  onRetry: (id: string) => void;
  onClose: () => void;
}

export function DetailPanel({ notification: n, onRetry, onClose }: Props) {
  return (
    <aside className="card detail" aria-label="Notification details">
      <header>
        <h2>{n.subject}</h2>
        <button type="button" className="secondary small" onClick={onClose} aria-label="Close details">
          Close
        </button>
      </header>
      <p>
        <StageBadge notification={n} /> to <strong>{n.recipient}</strong>
      </p>
      <p className="body">{n.body}</p>

      <ol className="timeline">
        {timelineOf(n).map((step) => (
          <li key={step.label}>
            <span>{step.label}</span>
            {step.at && <time>{formatTime(step.at)}</time>}
            {step.note && <em>{step.note}</em>}
          </li>
        ))}
      </ol>

      <dl>
        <dt>Id</dt>
        <dd>{n.id}</dd>
        <dt>Idempotency-Key</dt>
        <dd>{n.idempotencyKey}</dd>
      </dl>

      {n.status === "failed" && (
        <button type="button" onClick={() => onRetry(n.id)}>
          Retry
        </button>
      )}
    </aside>
  );
}

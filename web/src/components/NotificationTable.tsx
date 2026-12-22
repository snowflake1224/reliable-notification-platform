import { formatTime, stageOf } from "../state";
import type { Notification } from "../types";

interface Props {
  notifications: Notification[] | undefined;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onRetry: (id: string) => void;
}

export function StageBadge({ notification }: { notification: Notification }) {
  const stage = stageOf(notification);
  return <span className={`badge badge-${stage}`}>{stage}</span>;
}

export function NotificationTable({ notifications, selectedId, onSelect, onRetry }: Props) {
  if (!notifications) return <p className="muted">Loading...</p>;
  if (notifications.length === 0) return <p className="muted">No notifications match.</p>;

  return (
    <table>
      <thead>
        <tr>
          <th>Status</th>
          <th>Recipient</th>
          <th>Subject</th>
          <th className="num">Attempts</th>
          <th>Created</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {notifications.map((n) => (
          <tr key={n.id} className={n.id === selectedId ? "selected" : undefined}>
            <td>
              <StageBadge notification={n} />
            </td>
            <td>{n.recipient}</td>
            <td>
              <button type="button" className="link" onClick={() => onSelect(n.id)}>
                {n.subject}
              </button>
            </td>
            <td className="num">{n.attempts}</td>
            <td>{formatTime(n.createdAt)}</td>
            <td>
              {n.status === "failed" && (
                <button type="button" className="small" onClick={() => onRetry(n.id)}>
                  Retry
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

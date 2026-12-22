import { useState } from "react";
import { getStats, listNotifications, retryNotification } from "./api";
import { DetailPanel } from "./components/DetailPanel";
import { NotificationTable } from "./components/NotificationTable";
import { SendForm } from "./components/SendForm";
import { StatsBar, type StatusFilter } from "./components/StatsBar";
import { usePolling } from "./usePolling";

const POLL_MS = 2000;

export function App() {
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [recipient, setRecipient] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const list = usePolling(
    () => listNotifications({ status: filter === "all" ? undefined : filter, recipient }),
    POLL_MS,
    [filter, recipient]
  );
  const stats = usePolling(getStats, POLL_MS, []);

  const selected = list.data?.find((n) => n.id === selectedId) ?? null;

  async function refreshAll() {
    await Promise.all([list.refresh(), stats.refresh()]);
  }

  async function retry(id: string) {
    setActionError(null);
    try {
      await retryNotification(id);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Retry failed.");
    }
    await refreshAll();
  }

  return (
    <main>
      <h1>Notification Platform</h1>
      <p className="muted">
        Requests are accepted right away; delivery runs in the background through Kafka, with retries.
        Failed sends can be retried here.
      </p>

      <div className="layout">
        <SendForm onSent={(n) => { setSelectedId(n.id); void refreshAll(); }} />

        <section>
          <StatsBar stats={stats.data} selected={filter} onSelect={setFilter} />

          <div className="toolbar">
            <input
              type="search"
              placeholder="Filter by recipient (exact email)"
              aria-label="Filter by recipient"
              value={recipient}
              onChange={(e) => setRecipient(e.target.value)}
            />
            {list.error && <span className="error" role="alert">API unreachable: {list.error}</span>}
            {actionError && <span className="error" role="alert">{actionError}</span>}
          </div>

          <NotificationTable
            notifications={list.data}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onRetry={retry}
          />
        </section>

        {selected && <DetailPanel notification={selected} onRetry={retry} onClose={() => setSelectedId(null)} />}
      </div>
    </main>
  );
}

import type { Stats, Status } from "../types";

export type StatusFilter = Status | "all";

interface Props {
  stats: Stats | undefined;
  selected: StatusFilter;
  onSelect: (filter: StatusFilter) => void;
}

/** Counts per status. Each card is also a filter button for the table below. */
export function StatsBar({ stats, selected, onSelect }: Props) {
  const cards: { filter: StatusFilter; label: string; value: number | undefined; note?: string }[] = [
    { filter: "all", label: "All", value: stats?.total },
    {
      filter: "pending",
      label: "Pending",
      value: stats?.pending,
      note: stats && stats.retrying > 0 ? `${stats.retrying} retrying` : undefined
    },
    { filter: "sending", label: "Sending", value: stats?.sending },
    { filter: "sent", label: "Sent", value: stats?.sent },
    { filter: "failed", label: "Failed", value: stats?.failed }
  ];

  return (
    <div className="stats" role="group" aria-label="Filter by status">
      {cards.map((card) => (
        <button
          key={card.filter}
          type="button"
          className={`stat stat-${card.filter}${selected === card.filter ? " active" : ""}`}
          aria-pressed={selected === card.filter}
          onClick={() => onSelect(card.filter)}
        >
          <span className="stat-value">{card.value ?? "-"}</span>
          <span className="stat-label">{card.label}</span>
          {card.note && <span className="stat-note">{card.note}</span>}
        </button>
      ))}
    </div>
  );
}

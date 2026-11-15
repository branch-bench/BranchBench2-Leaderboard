export interface ExcludedEntry {
  readonly label: string;
  readonly source?: string;
  readonly reason: string;
}

/** Runs left out of the comparison, each with its reason. Sources link only where raw records are published. */
export function ExcludedRuns({
  id,
  summary,
  entries,
  linked,
  open,
}: {
  id: string;
  summary: string;
  entries: readonly ExcludedEntry[];
  linked: boolean;
  open?: boolean;
}) {
  if (!entries.length) return null;
  return (
    <details className="disclosure excluded-panel" id={id} open={open}>
      <summary>
        {summary}
        <span className="count-badge">{entries.length}</span>
      </summary>
      <div className="disclosure-body">
        <ul className="excluded-list">
          {entries.map((entry, index) => (
            <li key={index} className="excluded-item">
              {linked && entry.source ? (
                <a href={entry.source}>{entry.label}</a>
              ) : (
                <span>{entry.label}</span>
              )}
              <span className="excluded-reason">{entry.reason}</span>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

import type { Bootstrap } from '../../data/types';

export function HistoricalBranchResults({
  records,
}: {
  records: Bootstrap['branchRuns'];
}) {
  const rows = records
    .map((record) => {
      const values = record.times
        .filter((v): v is number => typeof v === 'number')
        .sort((a, b) => a - b);
      const middle = Math.floor(values.length / 2);
      const ms = values.length
        ? 500 * (values[middle]! + values[Math.floor((values.length - 1) / 2)]!)
        : null;
      return { record, ms };
    })
    .sort((a, b) => (a.ms ?? Infinity) - (b.ms ?? Infinity));
  const max = rows.reduce((m, row) => Math.max(m, row.ms ?? 0), 0);
  const label = (ms: number | null) =>
    ms === null
      ? 'Not measured'
      : ms.toLocaleString('en-US', { maximumFractionDigits: 3 }) + ' ms';
  return (
    <>
      <p className="section-note">
        Historical branch results. Each successful try timed one branch from the
        head of the prepared branch chain. These runs did not measure storage
        overhead.
      </p>
      <h4>Median latency heatmap</h4>
      <table className="heatmap" aria-label="Historical branch results">
        <thead>
          <tr>
            <th scope="col">System</th>
            <th scope="col">Median latency</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ record, ms }) => (
            <tr key={record.source}>
              <th scope="row">
                {record.demo ? (
                  record.system + ' (illustrative)'
                ) : (
                  <a className="link" href={record.source}>
                    {record.system}
                  </a>
                )}
              </th>
              <td
                style={
                  ms !== null
                    ? {
                        backgroundColor:
                          'var(--heat-' +
                          (1 + Math.round(max ? (4 * ms) / max : 0)) +
                          ')',
                      }
                    : undefined
                }
              >
                {label(ms)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h4>Median latency bar chart</h4>
      <ul className="paper-latency-bars">
        {rows.map(({ record, ms }) => (
          <li key={record.source}>
            <span>
              {record.system}
              {record.demo ? ' (illustrative)' : ''}
            </span>
            <span className="paper-bar-track" aria-hidden="true">
              <i style={{ width: (max ? (100 * (ms ?? 0)) / max : 0) + '%' }} />
            </span>
            <span>{label(ms)}</span>
          </li>
        ))}
      </ul>
      {!rows.length && <p role="status">No systems match these filters.</p>}
    </>
  );
}

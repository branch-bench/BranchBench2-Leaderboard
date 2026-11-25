import { useState } from 'react';
import type { Bootstrap } from '../../data/types';
import { ScrollRegion } from '../../components/scroll-region';

export function medianMs(tries: readonly (number | null)[]) {
  const values = tries
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  if (!values.length) return undefined;
  return (
    500 *
    (values[Math.floor(values.length / 2)]! +
      values[Math.floor((values.length - 1) / 2)]!)
  );
}

export function ExecResults({ records }: { records: Bootstrap['branchRuns'] }) {
  const [selected, setSelected] = useState('');
  const entries = records.flatMap((record) =>
    record.sql.map((row) => ({
      record,
      condition:
        row.statement + ' · ' + row.batch.toLocaleString('en-US') + ' calls',
      ms: medianMs(row.tries),
    })),
  );
  const conditions = [...new Set(entries.map((e) => e.condition))];
  const active = conditions.includes(selected) ? selected : conditions[0];
  const bars = entries
    .filter((e) => e.condition === active && e.ms !== undefined)
    .sort((a, b) => a.ms! - b.ms!);
  const max = bars.at(-1)?.ms ?? 0;
  const label = (ms: number | undefined) =>
    ms === undefined
      ? 'Not measured'
      : ms.toLocaleString('en-US', { maximumSignificantDigits: 6 }) + ' ms';
  return (
    <section aria-label="Data operation results">
      <h3>exec</h3>
      <p>
        The historical SQL workloads timed individual calls to <code>exec</code>
        . Each value is the median of the successful batch totals, not the
        latency of one statement.
      </p>
      {conditions.length ? (
        <>
          <ScrollRegion label="Historical exec measurements">
            <table
              className="heatmap paper-matrix"
              aria-label="exec batch timings"
            >
              <thead>
                <tr>
                  <th scope="col">SQL workload</th>
                  {records.map((r) => (
                    <th key={r.source} scope="col">
                      {r.demo ? (
                        r.system + ' (illustrative)'
                      ) : (
                        <a className="link" href={r.source}>
                          {r.system}
                        </a>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {conditions.map((c) => {
                  const row = entries.filter((e) => e.condition === c);
                  const bySource = new Map(
                    row.map((e) => [e.record.source, e.ms]),
                  );
                  const top = row.reduce((m, e) => Math.max(m, e.ms ?? 0), 0);
                  return (
                    <tr key={c}>
                      <th scope="row">{c}</th>
                      {records.map((r) => {
                        const ms = bySource.get(r.source);
                        return (
                          <td
                            key={r.source}
                            style={{
                              backgroundColor:
                                ms !== undefined
                                  ? 'var(--heat-' +
                                    (1 +
                                      (top ? Math.round((4 * ms) / top) : 0)) +
                                    ')'
                                  : undefined,
                            }}
                          >
                            {label(ms)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollRegion>
          <label>
            SQL workload{' '}
            <select
              value={active}
              onChange={(e) => setSelected(e.target.value)}
            >
              {conditions.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <ul className="paper-latency-bars" aria-label="exec batch timings">
            {bars.map((e) => (
              <li key={e.record.source}>
                <span>
                  {e.record.system}
                  {e.record.demo ? ' (illustrative)' : ''}
                </span>
                <span className="paper-bar-track" aria-hidden="true">
                  <i style={{ width: (max ? (100 * e.ms!) / max : 0) + '%' }} />
                </span>
                <span>{label(e.ms)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>No recorded SQL workloads for this selection.</p>
      )}
    </section>
  );
}

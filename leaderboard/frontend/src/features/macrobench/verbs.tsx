import { ScrollRegion } from '../../components/scroll-region';
import { uniq } from '../../domain/format';
import type { VerbRecord } from './types';

/** Median latency of each branch operation per grid point, per system and scale factor, as in the paper's microbenchmark. */
export function VerbsScaling({ records }: { records: readonly VerbRecord[] }) {
  const ordered = [...records].sort(
      (a, b) => a.system.localeCompare(b.system) || a.scale - b.scale,
    ),
    pointIds = uniq(
      ordered.flatMap((record) =>
        (record.points ?? [])
          .map((point) => point.id)
          .filter((id) => id && id !== 'control'),
      ),
    );
  return (
    <section className="breakdown-group">
      <div className="breakdown">
        <figure className="panel heatmap-panel">
          <div className="panel-head">
            <h3>Branch-operation microbenchmark (verb scaling)</h3>
          </div>
          <p className="panel-note">
            Median (p50) latency of each branch operation as one condition
            varies, per system and scale factor W. It follows the paper’s
            microbenchmark design (§4.2, §5.3).
          </p>
          <ScrollRegion label="Branch-operation microbenchmark: median (p50) latency per grid point">
            <table
              className="heatmap"
              aria-label="Branch-operation microbenchmark: median (p50) latency per grid point"
            >
              <thead>
                <tr>
                  <th scope="col">Grid point</th>
                  {ordered.map((record) => (
                    <th
                      scope="col"
                      key={`${record.source}-${record.scale}`}
                      title={`${record.machine}, ${record.date}`}
                    >
                      {record.system}
                      {record.native_only ? ' (Native-only)' : ''}, W=
                      {record.scale}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pointIds.map((id) => (
                  <tr key={id}>
                    <th scope="row" className="row-label">
                      {id}
                    </th>
                    {ordered.map((record) => {
                      const point = record.points?.find(
                          (value) => value.id === id,
                        ),
                        value = point?.latency?.p50;
                      return (
                        <td key={`${record.source}-${record.scale}`}>
                          {point?.status === 'ok' && typeof value === 'number'
                            ? `${(value * 1000).toFixed(1)} ms`
                            : point?.status === 'unsupported'
                              ? 'Unsupported'
                              : '—'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        </figure>
      </div>
    </section>
  );
}

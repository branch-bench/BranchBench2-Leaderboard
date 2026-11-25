import { medianMs } from './median';
import { useApp } from '../../app/context';
import { MetaGrid } from '../../components/meta';
import { BoardControls } from '../../app/board-controls';
import { ScrollRegion } from '../../components/scroll-region';
import type { Bootstrap, PublishedRecord } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import type { VerbRecord } from '../macrobench/types';
import {
  BRANCH_OPERATIONS,
  DESCRIPTION,
  isBranchOperation,
  type BranchOperation,
} from './operations';

export { MicroMethodology } from './methodology';

const CONDITIONS: Readonly<Record<string, string>> = {
  scale: 'Warehouses',
  rows: 'Rows changed',
  age: 'Commits behind head',
  live: 'Live branches',
  commits: 'Commits on the branch',
  written: 'Rows written on the branch',
  parallel: 'Branches deleted at once',
  conflict: 'Fraction of conflicting rows',
  distance: 'Rows written after the target commit',
};
const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
interface Reading {
  record: PublishedRecord;
  operation: BranchOperation | 'exec';
  condition: string;
  ms?: number;
  storage?: number;
  status: string;
  batch?: boolean;
  tries?: readonly (number | null)[];
  reps?: NonNullable<VerbRecord['points']>[number]['reps'];
  reason?: string;
}

function gridReadings(record: VerbRecord): Reading[] {
  return (record.points ?? []).flatMap((point) => {
    const [op, condition] = point.id.split(':');
    if (
      !isBranchOperation(op) ||
      (point.verb && point.verb !== op) ||
      !condition
    )
      return [];
    const [axis, value] = condition.split('=');
    if (!axis || !Object.hasOwn(CONDITIONS, axis) || value === undefined)
      return [];
    const axisLabel =
      axis === 'rows' && op === 'merge'
        ? 'Rows changed on each side'
        : CONDITIONS[axis];
    return [
      {
        record,
        operation: op,
        condition: `W = ${record.scale} · ${record.native_only ? 'Native-only' : 'Simulation enabled'} · ${axisLabel}: ${value}`,
        ms:
          point.status === 'ok' && typeof point.latency?.p50 === 'number'
            ? point.latency.p50 * 1000
            : undefined,
        storage: point.status === 'ok' ? point.storage?.p50 : undefined,
        status: point.status,
        reps: point.reps,
        reason: point.unsupported ?? point.errors?.[0],
        batch: axis === 'parallel',
      },
    ];
  });
}

function historicalReading(record: Bootstrap['branchRuns'][number]): Reading {
  return {
    record,
    operation: 'branch',
    condition: 'Branch from head · ' + record.suite,
    ms: medianMs(record.times),
    tries: record.times,
    status: 'ok',
  };
}
function latency(reading: Reading) {
  if (reading.ms !== undefined)
    return (
      number.format(reading.ms) +
      ' ms' +
      (reading.batch ? ' (batch wall-clock elapsed time)' : '')
    );
  return reading.status === 'ok'
    ? 'Not measured'
    : reading.status === 'unsupported'
      ? 'Unsupported'
      : 'Failed';
}
const readingKey = (reading: Reading) =>
  reading.record.source + ':' + reading.operation + ':' + reading.condition;

function ReadingDetails({ reading: r }: { reading: Reading }) {
  const repetitions =
    r.tries?.map((seconds) => ({
      seconds,
      status: seconds === null ? 'Not measured' : 'OK',
    })) ??
    r.reps?.map((rep) => ({
      seconds: rep.latency,
      status: rep.status ?? 'Not recorded',
    }));
  return (
    <>
      <MetaGrid
        items={[
          ['Condition', r.condition],
          [
            r.operation === 'exec' ? 'Median batch total' : 'Median latency',
            latency(r),
          ],
          [
            'Storage overhead',
            r.storage === undefined
              ? undefined
              : number.format(r.storage) + ' bytes',
          ],
          ['Machine', r.record.machine],
          ['Version', r.record.version],
          ['Date', r.record.date],
          ['Reason', r.reason],
        ]}
      />
      {repetitions?.length ? (
        <table className="detail-table" aria-label="Timed repetitions">
          <thead>
            <tr>
              <th scope="col">Try</th>
              <th scope="col">Status</th>
              <th scope="col">
                {r.operation === 'exec' ? 'Batch total' : 'Latency'}
              </th>
            </tr>
          </thead>
          <tbody>
            {repetitions.map((rep, i) => (
              <tr key={i}>
                <th scope="row">{i + 1}</th>
                <td>{rep.status}</td>
                <td>
                  {typeof rep.seconds === 'number'
                    ? number.format(rep.seconds * 1000) + ' ms'
                    : '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

function Heatmap({
  readings,
  systems,
}: {
  readings: Reading[];
  systems: string[];
}) {
  const { openEvidence } = useApp();
  const conditions = [
    ...new Set(
      readings.filter((r) => r.operation === 'exec').map((r) => r.condition),
    ),
  ];
  function renderRow(label: string, row: Reading[]) {
    const maxima = new Map<string, number>();
    const cells = new Map<string, Reading[]>();
    for (const reading of row) {
      maxima.set(
        reading.condition,
        Math.max(maxima.get(reading.condition) ?? 0, reading.ms ?? 0),
      );
      const system = reading.record.system;
      const cell = cells.get(system);
      if (cell) cell.push(reading);
      else cells.set(system, [reading]);
    }
    return (
      <tr key={label}>
        <th scope="row">{label}</th>
        {systems.map((system) => (
          <td key={system}>
            {cells.get(system)?.map((r) => {
              const max = maxima.get(r.condition) ?? 0;
              const backgroundColor =
                r.ms === undefined
                  ? undefined
                  : 'var(--heat-' +
                    (1 + (max ? Math.round((4 * r.ms) / max) : 0)) +
                    ')';
              return (
                <button
                  key={readingKey(r)}
                  id={'micro-cell-' + encodeURIComponent(readingKey(r))}
                  type="button"
                  className="paper-reading"
                  style={{ backgroundColor }}
                  aria-haspopup="dialog"
                  onClick={(event) =>
                    openEvidence({
                      suite: 'micro',
                      opener: event.currentTarget.id,
                      record: r.record,
                      view: {
                        title: r.record.system + ' · ' + r.operation,
                        subtitle: [r.condition],
                        source: r.record.source,
                        body: <ReadingDetails reading={r} />,
                      },
                    })
                  }
                >
                  <span className="sr-only">
                    {r.record.system}, {r.operation},{' '}
                    {r.operation === 'exec' ? r.condition + ', ' : ''}
                  </span>
                  <strong>{latency(r)}</strong>
                  {r.operation !== 'exec' && <small>{r.condition}</small>}
                  {r.storage !== undefined && (
                    <small>
                      Storage overhead: {number.format(r.storage)} bytes
                    </small>
                  )}
                </button>
              );
            }) ?? (
              <span aria-label="Not measured" title="Not measured">
                —
              </span>
            )}
          </td>
        ))}
      </tr>
    );
  }
  return (
    <ScrollRegion
      label="Median latency heatmap"
      remember={{ group: 'micro', key: 'heatmap' }}
    >
      <table
        className="heatmap paper-matrix"
        aria-label="Median latency heatmap"
      >
        <thead>
          <tr>
            <th scope="col">Operation</th>
            {systems.map((system) => (
              <th key={system} scope="col">
                {system}
              </th>
            ))}
          </tr>
        </thead>
        <tbody aria-label="Branch operations">
          <tr>
            <th colSpan={systems.length + 1} scope="rowgroup">
              Branch operations
            </th>
          </tr>
          {BRANCH_OPERATIONS.map((op) =>
            renderRow(
              op,
              readings.filter((r) => r.operation === op),
            ),
          )}
        </tbody>
        {conditions.length > 0 && (
          <tbody aria-label="Data operations">
            <tr>
              <th colSpan={systems.length + 1} scope="rowgroup">
                Data operations · exec
              </th>
            </tr>
            {conditions.map((condition) =>
              renderRow(
                condition,
                readings.filter(
                  (r) => r.operation === 'exec' && r.condition === condition,
                ),
              ),
            )}
          </tbody>
        )}
      </table>
    </ScrollRegion>
  );
}

function Bars({ bars }: { bars: Reading[] }) {
  const maximum = bars.reduce((max, r) => Math.max(max, r.ms ?? 0), 0);
  return (
    <ul className="paper-latency-bars">
      {bars.map((r) => (
        <li key={readingKey(r)}>
          <span>
            {r.record.system}
            {r.operation !== 'exec' ? ' · ' + r.condition : ''}
          </span>
          <span className="paper-bar-track" aria-hidden="true">
            <i
              style={{
                width: (maximum ? (100 * r.ms!) / maximum : 0) + '%',
              }}
            />
          </span>
          <span>{latency(r)}</span>
        </li>
      ))}
    </ul>
  );
}
export function MicrobenchView() {
  const { bootstrap, state, dispatch } = useApp();
  const { operation, filters, search } = state.micro;
  const onHost = (r: PublishedRecord) =>
    hostKey(r, bootstrap.phase) === state.host;
  const visible = (r: PublishedRecord) =>
    matchesFilters(r, filters) && matchesSearch(r, search);
  const grid = bootstrap.verbs.filter(onHost),
    historical = bootstrap.branchRuns.filter(onHost);
  const records = grid.filter(visible),
    branches = historical.filter(visible);
  const systems = Array.from(
    new Set([...records, ...branches].map((record) => record.system)),
  );
  const readings = [
    ...records.flatMap(gridReadings),
    ...branches.map(historicalReading),
    ...branches.flatMap((record) =>
      record.sql.map((row) => ({
        record,
        operation: 'exec' as const,
        condition:
          row.statement + ' · ' + row.batch.toLocaleString('en-US') + ' calls',
        ms: medianMs(row.tries),
        tries: row.tries,
        status: 'ok',
      })),
    ),
  ];
  const bars = readings
    .filter((r) => r.operation === operation && r.ms !== undefined)
    .sort((a, b) => a.ms! - b.ms!);
  const sqlConditions = [
    ...new Set(
      readings.filter((r) => r.operation === 'exec').map((r) => r.condition),
    ),
  ];
  return (
    <section
      className="suite-view paper-micro"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <h2>Branch and data operations</h2>
      {(grid.length > 0 || historical.length > 0) && <BoardControls />}
      <h3>Median latency heatmap</h3>
      <p className="section-note">
        Darker cells indicate longer median latency under the same condition. A
        dash means no measurement was recorded. For exec, each value is the
        median total for the stated batch, not the latency of a single SQL call.
      </p>
      <Heatmap readings={readings} systems={systems} />
      {!systems.length && (
        <p role="status">
          No microbenchmark results for the selected host and filters.
        </p>
      )}
      <h3>Median latency bar chart</h3>
      <div
        className="paper-operations"
        role="group"
        aria-label="Branch operations"
      >
        {BRANCH_OPERATIONS.map((name) => (
          <button
            className="btn line"
            key={name}
            type="button"
            aria-pressed={operation === name}
            onClick={() => dispatch({ type: 'operation', operation: name })}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="section-note">{DESCRIPTION[operation]}</p>
      {bars.length ? (
        <Bars bars={bars} />
      ) : (
        <p role="status">
          No recorded measurements of median latency for {operation} in the
          selection.
        </p>
      )}
      <h2>Data operations</h2>
      <section aria-label="Data operation results">
        <h3>exec</h3>
        {sqlConditions.map((condition) => {
          const rows = readings
            .filter(
              (r) =>
                r.operation === 'exec' &&
                r.condition === condition &&
                r.ms !== undefined,
            )
            .sort((a, b) => a.ms! - b.ms!);
          return (
            <figure key={condition}>
              <figcaption>{condition}</figcaption>
              {rows.length ? <Bars bars={rows} /> : <p>Not measured</p>}
            </figure>
          );
        })}
        {!sqlConditions.length && (
          <p>No recorded SQL workloads for this selection.</p>
        )}
      </section>
      <a className="link" href="#methodology">
        Microbenchmark methodology
      </a>
    </section>
  );
}

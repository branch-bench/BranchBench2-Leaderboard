import { useApp } from '../../app/context';
import { HistoricalBranchResults } from './historical-branch';
import { BoardControls } from '../../app/board-controls';
import { ScrollRegion } from '../../components/scroll-region';
import { matchesFilters } from '../../domain/filter';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import type { VerbRecord } from '../macrobench/types';
import {
  BRANCH_OPERATIONS,
  DESCRIPTION,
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

function measurements(record: VerbRecord, operation: BranchOperation) {
  return (record.points ?? []).flatMap((point) => {
    const [name, condition] = point.id.split(':');
    if (name !== operation || (point.verb && point.verb !== name) || !condition)
      return [];
    const [axis, value] = condition.split('=');
    if (!axis || !Object.hasOwn(CONDITIONS, axis) || value === undefined)
      return [];
    return [{ point, axis, value }];
  });
}

const number = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });

function OperationResults({
  records,
  operation,
  empty,
}: {
  records: readonly VerbRecord[];
  operation: BranchOperation;
  empty: string;
}) {
  const runs = records
    .map((record) => ({ record, rows: measurements(record, operation) }))
    .filter((run) => run.rows.length);
  const bars = runs.flatMap(({ record, rows }) =>
    rows.flatMap(({ point, axis, value }) =>
      point.status === 'ok' && typeof point.latency?.p50 === 'number'
        ? [
            {
              key: record.source + ':' + point.id,
              label:
                record.system +
                ' · W = ' +
                record.scale +
                ' · ' +
                (record.native_only ? 'Native-only' : 'Simulation enabled') +
                ' · ' +
                CONDITIONS[axis] +
                ': ' +
                value,
              latency: point.latency.p50,
              batch: axis === 'parallel',
            },
          ]
        : [],
    ),
  );
  const maximum = bars.reduce((max, bar) => Math.max(max, bar.latency), 0);
  return (
    <>
      <h4>Median latency heatmap</h4>
      {runs.length > 0 ? (
        <>
          <p className="section-note">
            Darker cells indicate longer median latency for the selected
            operation.
          </p>
          <table
            className="heatmap"
            aria-label={`Branching operation costs: ${operation}`}
          >
            <thead>
              <tr>
                <th scope="col">System</th>
                <th scope="col">Scale factor</th>
                <th scope="col">Mode</th>
                <th scope="col">Condition</th>
                <th scope="col">Median latency</th>
                <th scope="col">Storage overhead</th>
              </tr>
            </thead>
            <tbody>
              {runs.flatMap(({ record, rows }) =>
                rows.map(({ point, axis, value }) => {
                  const latency = point.latency?.p50,
                    storage = point.storage?.p50;
                  const status =
                    point.status === 'unsupported' ? 'Unsupported' : 'Failed';
                  return (
                    <tr key={record.source + ':' + point.id}>
                      <th scope="row">
                        <a
                          className="link"
                          href={record.source}
                          title={`Raw result: ${record.system}, ${record.date}, ${point.id}`}
                        >
                          {record.system}
                        </a>
                      </th>
                      <td>W = {record.scale}</td>
                      <td>
                        {record.native_only
                          ? 'Native-only'
                          : 'Simulation enabled'}
                      </td>
                      <td>
                        {axis === 'rows' && operation === 'merge'
                          ? 'Rows changed on each side'
                          : CONDITIONS[axis]}
                        : {value}
                      </td>
                      <td
                        style={
                          point.status === 'ok' && typeof latency === 'number'
                            ? {
                                backgroundColor:
                                  'var(--heat-' +
                                  (1 +
                                    (maximum
                                      ? Math.round((4 * latency) / maximum)
                                      : 0)) +
                                  ')',
                              }
                            : undefined
                        }
                      >
                        {point.status !== 'ok'
                          ? status
                          : typeof latency === 'number'
                            ? number.format(latency * 1000) +
                              (axis === 'parallel'
                                ? ' ms (batch wall-clock elapsed time)'
                                : ' ms')
                            : 'Not measured'}
                      </td>
                      <td>
                        {point.status !== 'ok'
                          ? status
                          : typeof storage === 'number'
                            ? number.format(storage) + ' bytes'
                            : 'Not measured'}
                      </td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        </>
      ) : (
        <p className="paper-chart-empty" role="status">
          {empty}
        </p>
      )}
      <h4>Median latency bar chart</h4>
      {bars.length ? (
        <ul className="paper-latency-bars">
          {bars.map((bar) => (
            <li key={bar.key}>
              <span>{bar.label}</span>
              <span className="paper-bar-track" aria-hidden="true">
                <i
                  style={{
                    width: (maximum ? (bar.latency / maximum) * 100 : 0) + '%',
                  }}
                />
              </span>
              <span>
                {number.format(bar.latency * 1000)} ms
                {bar.batch ? ' (batch wall-clock elapsed time)' : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="paper-chart-empty">
          No median latency measurements to plot.
        </p>
      )}
    </>
  );
}

export function MicrobenchView() {
  const { bootstrap, state, dispatch } = useApp();
  const { operation, filters, search } = state.micro;
  const onHost = bootstrap.verbs.filter(
    (record) => hostKey(record, bootstrap.phase) === state.host,
  );
  const records = onHost.filter(
    (record) =>
      matchesFilters(record, filters) && matchesSearch(record, search),
  );
  const branchRuns = bootstrap.branchRuns.filter(
    (r) => hostKey(r, bootstrap.phase) === state.host,
  );
  const historical =
    operation === 'branch' &&
    branchRuns.length > 0 &&
    !onHost.some((r) => measurements(r, operation).length);
  return (
    <section
      className="suite-view paper-micro"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <h2>Branch operations</h2>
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
      <h3>Branching operation costs</h3>
      {(onHost.length > 0 || historical) && <BoardControls />}
      <ScrollRegion
        label={`Branching operation costs: ${operation}`}
        remember={{ group: 'micro', key: operation }}
      >
        {historical ? (
          <HistoricalBranchResults
            records={branchRuns.filter(
              (r) => matchesFilters(r, filters) && matchesSearch(r, search),
            )}
          />
        ) : (
          <OperationResults
            records={records}
            operation={operation}
            empty={
              !bootstrap.verbs.length
                ? 'No BranchBench2 microbenchmark results have been published.'
                : !onHost.length
                  ? 'No microbenchmark results for this host configuration.'
                  : 'No recorded measurements for this operation in the selection.'
            }
          />
        )}
      </ScrollRegion>
      <h2>Data operations</h2>
      <p>
        <code>exec</code> executes queries, transactions, or changes to data or
        schema on one or more state references. The branch-operation results do
        not include a separate measurement for <code>exec</code>.
      </p>
      <a className="link" href="#methodology">
        Microbenchmark methodology
      </a>
    </section>
  );
}

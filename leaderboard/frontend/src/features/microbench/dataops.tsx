import { EvidenceDrawer } from '../../components/evidence-drawer';
import { Icon } from '../../components/icon';
import { MetaGrid } from '../../components/meta';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import { fmt } from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { Disclosure } from '../macrobench/attempt';
import {
  DATA_OPERATIONS,
  dataLatency,
  dataOpsColumns,
  dataOpsHeatGroupKey,
  dataOpsKey,
  dataOpsRows,
  dataStorage,
  dataThroughput,
  isThroughputPoint,
  pointOf,
  type DataOperation,
  type DataOpsMeasurement,
  type DataOpsPoint,
  type DataOpsRecord,
} from './dataops-model';
import { LatencyEvidence } from './evidence';
import { count, latencyParts, latencyText, storageText } from './format';
import { STATISTICS, statisticOf, type Statistic } from './stats';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const rate = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

const DATAOPS_EXECUTION_MODE =
  'Not applicable (SQL-only calls; branch operations are not issued)';

const throughputText = (value: number | null) =>
  value === null ? 'Not recorded' : `${rate.format(value)} ops/s`;
const operationText = (point: DataOpsPoint) =>
  DATA_OPERATIONS[point.operation as DataOperation] ?? point.operation;
const cellId = (measurement: DataOpsMeasurement) =>
  `dataops-cell-${encodeURIComponent(dataOpsKey(measurement))}`;

const TIMER =
  'The timer covers one call: one statement through the common API, including the adapter’s work. The connection, the storage readings and the warm-up calls are outside the timer.';

/** Why a point has no storage overhead, or what its storage overhead covers. */
const storageScopeText = (point: DataOpsPoint) => {
  if (point.successful === 0)
    return 'No call succeeded, so no storage reading was recorded.';
  const storage = dataStorage(point);
  return storage
    ? `The ${storage.scope}’s storage, read before and after each call, outside the timer. ${count(storage.n, 'reading')}.`
    : point.clients > 1
      ? 'With several clients, storage overhead cannot be attributed to one call.'
      : 'The engine took no storage reading for this point.';
};

/** The evidence of one cell: its calls, its timed interval, how it was timed, and the raw record. */
export function DataOpsEvidencePanel({
  measurement,
  statistic,
  onClose,
}: {
  measurement: DataOpsMeasurement;
  statistic: Statistic;
  onClose: () => void;
}) {
  const { record, point } = measurement,
    zeroSuccess = point.successful === 0,
    summary = dataLatency(point),
    latency = latencyParts(statisticOf(summary, statistic)),
    throughput = dataThroughput(point);
  return (
    <EvidenceDrawer titleId="micro-evidence-title" onClose={onClose} micro>
      <div className="pair-box">
        <div className="pair-in">
          <div className="p-top">
            <span />
            <button type="button" className="close" onClick={onClose}>
              <Icon kind="close" />
              Close
            </button>
          </div>
          <div className="ev-name">
            <h2 id="micro-evidence-title" tabIndex={-1}>
              {record.system}
            </h2>
            <p>
              {operationText(point)}: {count(point.clients, 'client')}
            </p>
          </div>
          <div className="reading">
            <span className="v">
              {zeroSuccess ? (
                <span className="rank-status">
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <StatusChip kind="failed" />
                </span>
              ) : latency ? (
                <>
                  {latency.value}
                  <span className="unit">{latency.unit}</span>
                </>
              ) : summary.count > 0 ? (
                <span className="reading-absent">No {statistic} recorded</span>
              ) : null}
            </span>
            <span className="r">
              {zeroSuccess
                ? `No call succeeded (${fmt(point.failed)} of ${fmt(point.intended)} calls failed).`
                : latency
                  ? `${STATISTICS[statistic]} latency of ${count(summary.count, 'successful timed call')} after ${count(record.workload.warmup_calls_per_client, 'warm-up call')} per client.${point.failed > 0 ? ` ${fmt(point.failed)} of ${fmt(point.intended)} calls failed.` : ''}`
                  : summary.count > 0
                    ? `This record keeps no ${statistic} latency.`
                    : 'No call succeeded, so there is no latency.'}
            </span>
            <span className="n">
              {zeroSuccess
                ? `No latency or ${isThroughputPoint(point) ? 'throughput' : 'storage'} recorded for this point.`
                : isThroughputPoint(point)
                  ? `Throughput: ${throughputText(throughput)}, successful calls per wall-clock second of the timed interval.`
                  : 'One client issues the calls one after another.'}
            </span>
          </div>
          <MetaGrid
            className="facts"
            items={[
              ['Median latency', latencyText(summary.median)],
              ['Mean latency', latencyText(summary.mean)],
              ['Timed calls, successful', fmt(point.successful)],
              [
                'Failed calls',
                point.failed > 0
                  ? `${fmt(point.failed)} of ${fmt(point.intended)} intended`
                  : fmt(point.failed),
              ],
              [
                'Warm-up calls',
                fmt(record.workload.warmup_calls_per_client * point.clients),
              ],
              ['Clients', point.clients],
              [
                'Rows per call',
                point.range_size === null ? '1' : fmt(point.range_size),
              ],
              [
                // One client's interval also holds the storage readings between its calls, so it is no throughput.
                isThroughputPoint(point)
                  ? 'Timed interval, wall-clock'
                  : 'Timed interval, with storage readings',
                point.interval_sec === null
                  ? 'Not recorded'
                  : `${number.format(point.interval_sec)} s`,
              ],
              [
                'Throughput',
                isThroughputPoint(point) ? throughputText(throughput) : null,
              ],
              [
                'Median storage overhead per call',
                storageText(dataStorage(point)?.p50),
              ],
              ['Storage scope', storageScopeText(point)],
              ['Execution mode', DATAOPS_EXECUTION_MODE],
              ['Table', record.workload.table],
              ['Version', record.version],
            ]}
          />
          {summary.count > 0 && (
            <LatencyEvidence
              summary={summary}
              timer={TIMER}
              unit={['call', 'calls']}
            />
          )}
          <p className="ev-prov">
            Engine {record.engine_commit.slice(0, 7)}. Recorded {record.date}.
          </p>
          <div className="record-details">
            <Disclosure title="Run provenance">
              <MetaGrid
                items={[
                  ['Run ID', record.run_id],
                  ['Engine commit', record.engine_commit],
                  ['Source commit', record.commit],
                  ['Machine', record.machine],
                  ['Execution profile', record.execution_profile],
                  ['Dataset', record.workload.dataset],
                  ['Started', record.started],
                ]}
              />
            </Disclosure>
          </div>
          <div className="ev-source">
            <a
              className="link"
              href={record.source}
              target="_blank"
              rel="noopener"
            >
              Raw record JSON
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>
        </div>
      </div>
    </EvidenceDrawer>
  );
}

function PointCell({
  measurement,
  statistic,
  heat,
  selected,
  onOpen,
}: {
  measurement: DataOpsMeasurement;
  statistic: Statistic;
  heat: ReturnType<typeof heatColumn>;
  selected: boolean;
  onOpen: (measurement: DataOpsMeasurement, opener: HTMLButtonElement) => void;
}) {
  const { record, point } = measurement,
    zeroSuccess = point.successful === 0,
    value = zeroSuccess ? null : statisticOf(dataLatency(point), statistic),
    latency = latencyParts(value),
    level = zeroSuccess ? undefined : heat.level(value),
    secondary = isThroughputPoint(point)
      ? throughputText(dataThroughput(point))
      : storageText(dataStorage(point)?.p50);
  return (
    <td className={`tile ${level ? `h${level}` : latency ? '' : 'na'}`}>
      <button
        type="button"
        id={cellId(measurement)}
        className={`micro-cell${value !== null && heat.fastest === value ? ' fast' : ''}${selected ? ' sel' : ''}`}
        aria-expanded={selected || undefined}
        onClick={(event) => onOpen(measurement, event.currentTarget)}
      >
        {zeroSuccess ? (
          <span className="rank-status">
            <span className="outcome-mark outcome-fail" aria-hidden="true">
              ✗
            </span>
            <StatusChip kind="failed" />
          </span>
        ) : (
          <>
            {latency ? (
              <strong>
                {latency.value} <span>{latency.unit}</span>
              </strong>
            ) : (
              <small>No latency</small>
            )}
            <small>{secondary}</small>
            {point.failed > 0 && (
              <small className="partial-fail">{fmt(point.failed)} failed</small>
            )}
          </>
        )}
        <span className="sr-only">
          . {record.system}, {operationText(point)},{' '}
          {count(point.clients, 'client')}.{' '}
          {zeroSuccess
            ? `Status Failed. ${count(point.failed, 'failed call')} of ${fmt(point.intended)} intended.`
            : `${STATISTICS[statistic]} latency of ${count(point.successful, 'successful call')}. ${secondary}. ${count(point.failed, 'failed call')}.`}
        </span>
      </button>
    </td>
  );
}

/** The extension lane beside the paper's branch operations: one column per system, one row per operation and client count. */
export function DataOperations({
  records,
  statistic,
  selected,
  onOpen,
}: {
  records: readonly DataOpsRecord[];
  statistic: Statistic;
  selected: DataOpsMeasurement | null;
  onOpen: (measurement: DataOpsMeasurement, opener: HTMLButtonElement) => void;
}) {
  const columns = dataOpsColumns(records),
    rows = dataOpsRows(records),
    first = columns[0]?.workload,
    // The note below the title is true only when every column ran the same workload.
    shared =
      first &&
      columns.every(({ workload }) =>
        (
          [
            'table',
            'range_size',
            'calls_per_client',
            'warmup_calls_per_client',
          ] as const
        ).every((key) => workload[key] === first[key]),
      )
        ? first
        : null;
  if (!columns.length) {
    return (
      <div className="micro-empty" role="status">
        <strong>No data-operation records match this selection.</strong>
        <span>
          Adjust the system search or filters to view point and range SQL
          operations.
        </span>
      </div>
    );
  }
  const colWidthRem = columns.length <= 3 ? 11.5 : 10.5;
  const condWidthRem = 11.5;
  return (
    <section className="micro-heatmap data-operations" id="data-operations">
      <div className="micro-sheet-head">
        <div>
          <h2 id="data-operations-title">Point and range data operations</h2>
          <p className="micro-op-desc">
            SQL reads and updates measured outside the eight branch operations.
            Single-client cells report per-call latency and storage overhead;
            multi-client cells report per-call latency and throughput (ops/s).
          </p>
          {shared ? (
            <p className="micro-source">
              Table <code>{shared.table}</code>: range {fmt(shared.range_size)}{' '}
              rows, {fmt(shared.calls_per_client)} timed calls after{' '}
              {fmt(shared.warmup_calls_per_client)} warm-ups per client.
            </p>
          ) : (
            <p className="micro-source">
              The columns ran different workloads. Each column head states its
              calls per client and range size. Color scales only compare columns
              with matching workloads.
            </p>
          )}
        </div>
      </div>
      <ScrollRegion
        label={`Point and range data operations: ${statistic} latency`}
        remember={{ group: 'micro-all', key: 'data-operations' }}
      >
        <table
          className="micro-matrix micro-sweep-table"
          aria-labelledby="data-operations-title"
          style={{ width: `${condWidthRem + columns.length * colWidthRem}rem` }}
        >
          <colgroup>
            <col style={{ width: `${condWidthRem}rem` }} />
            {columns.map((record) => (
              <col key={record.source} style={{ width: `${colWidthRem}rem` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Clients</th>
              {columns.map((record) => (
                <th scope="col" key={record.source}>
                  <span>{record.system}</span>
                  <small>
                    v{record.version}
                    {columns.filter((other) => other.system === record.system)
                      .length > 1
                      ? `, ${record.machine}, ${record.date}`
                      : ''}
                    {shared
                      ? ''
                      : `, ${fmt(record.workload.calls_per_client)} calls per client, range ${fmt(record.workload.range_size)}`}
                  </small>
                </th>
              ))}
            </tr>
          </thead>
          {rows.map(({ operation, clients }) => (
            <tbody key={operation} aria-label={DATA_OPERATIONS[operation]}>
              <tr className="micro-operation-row">
                <th scope="rowgroup" colSpan={columns.length + 1}>
                  {DATA_OPERATIONS[operation]}
                </th>
              </tr>
              {clients.map((clientCount) => {
                const points = columns.map((record) =>
                  pointOf(record, operation, clientCount),
                );
                const groupKeys = columns.map((record, index) =>
                  dataOpsHeatGroupKey(record, operation, points[index]),
                );
                const heatByGroup = new Map<
                  string,
                  ReturnType<typeof heatColumn>
                >();
                for (const groupKey of new Set(groupKeys)) {
                  heatByGroup.set(
                    groupKey,
                    heatColumn(
                      points.map((point, index) =>
                        point &&
                        point.successful > 0 &&
                        groupKeys[index] === groupKey
                          ? statisticOf(dataLatency(point), statistic)
                          : null,
                      ),
                    ),
                  );
                }
                return (
                  <tr key={clientCount}>
                    <th scope="row">{count(clientCount, 'client')}</th>
                    {columns.map((record, index) => {
                      const point = points[index];
                      if (!point)
                        return (
                          <td key={record.source} className="tile missing">
                            <span aria-label="Not recorded">—</span>
                          </td>
                        );
                      const measurement = { record, point };
                      return (
                        <PointCell
                          key={record.source}
                          measurement={measurement}
                          statistic={statistic}
                          heat={heatByGroup.get(groupKeys[index])!}
                          selected={
                            selected !== null &&
                            dataOpsKey(selected) === dataOpsKey(measurement)
                          }
                          onOpen={onOpen}
                        />
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          ))}
        </table>
      </ScrollRegion>
    </section>
  );
}

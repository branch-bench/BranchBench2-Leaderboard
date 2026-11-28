import { Disclosure } from '../../components/disclosure';
import {
  EvidenceDrawer,
  EvidenceHead,
  EvidenceReading,
  EvidenceSource,
  ReadingValue,
} from '../../components/evidence-drawer';
import { Heatmap } from '../../components/heatmap';
import { MetaGrid } from '../../components/meta';
import { OutcomeStatus } from '../../components/status';
import { fmt } from '../../domain/format';
import {
  DATA_OPERATIONS,
  dataLatency,
  dataOpsColumns,
  dataOpsGroups,
  dataOpsKey,
  dataStorage,
  dataThroughput,
  isThroughputPoint,
  type DataOperation,
  type DataOpsMeasurement,
  type DataOpsPoint,
  type DataOpsRecord,
} from './dataops-model';
import { LatencyEvidence } from './evidence';
import { count, latencyParts, latencyText, storageText } from './format';
import { MatrixCell, SystemHead } from './matrix-cell';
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
      <EvidenceHead
        titleId="micro-evidence-title"
        title={record.system}
        onClose={onClose}
      >
        {operationText(point)}: {count(point.clients, 'client')}
      </EvidenceHead>
      <EvidenceReading
        summary={
          zeroSuccess
            ? `No call succeeded (${fmt(point.failed)} of ${fmt(point.intended)} calls failed).`
            : latency
              ? `${STATISTICS[statistic]} latency of ${count(summary.count, 'successful timed call')} after ${count(record.workload.warmup_calls_per_client, 'warm-up call')} per client.${point.failed > 0 ? ` ${fmt(point.failed)} of ${fmt(point.intended)} calls failed.` : ''}`
              : summary.count > 0
                ? `This record keeps no ${statistic} latency.`
                : 'No call succeeded, so there is no latency.'
        }
        note={
          zeroSuccess
            ? `No latency or ${isThroughputPoint(point) ? 'throughput' : 'storage'} recorded for this point.`
            : isThroughputPoint(point)
              ? `Throughput: ${throughputText(throughput)}, successful calls per wall-clock second of the timed interval.`
              : 'One client issues the calls one after another.'
        }
      >
        {zeroSuccess ? (
          <OutcomeStatus kind="failed" />
        ) : latency ? (
          <ReadingValue {...latency} />
        ) : summary.count > 0 ? (
          <span className="reading-absent">No {statistic} recorded</span>
        ) : null}
      </EvidenceReading>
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
      <EvidenceSource href={record.source}>Raw record JSON</EvidenceSource>
    </EvidenceDrawer>
  );
}

/** What one cell prints: the latency over the storage overhead or the throughput, or that every call failed. */
function PointReading({
  measurement,
  statistic,
}: {
  measurement: DataOpsMeasurement;
  statistic: Statistic;
}) {
  const { record, point } = measurement,
    zeroSuccess = point.successful === 0,
    latency = latencyParts(statisticOf(dataLatency(point), statistic)),
    secondary = isThroughputPoint(point)
      ? throughputText(dataThroughput(point))
      : storageText(dataStorage(point)?.p50);
  return (
    <>
      {zeroSuccess ? (
        <OutcomeStatus kind="failed" />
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
    </>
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
      <Heatmap
        variant="matrix"
        regionLabel={`Point and range data operations: ${statistic} latency`}
        remember={{ group: 'micro-all', key: 'data-operations' }}
        aria-labelledby="data-operations-title"
        widths={{ head: 11.5, column: columns.length <= 3 ? 11.5 : 10.5 }}
        corner="Clients"
        columns={columns.map((record) => ({
          key: record.source,
          head: (
            <SystemHead system={record.system}>
              v{record.version}
              {columns.filter((other) => other.system === record.system)
                .length > 1
                ? `, ${record.machine}, ${record.date}`
                : ''}
              {shared
                ? ''
                : `, ${fmt(record.workload.calls_per_client)} calls per client, range ${fmt(record.workload.range_size)}`}
            </SystemHead>
          ),
        }))}
        groups={dataOpsGroups(columns, statistic)}
        isSelected={(measurement) =>
          selected !== null && dataOpsKey(selected) === dataOpsKey(measurement)
        }
        renderCell={(cell, open) => (
          <MatrixCell
            id={cellId(cell.subject)}
            fastest={cell.kind === 'value' && cell.fastest}
            selected={open}
            onOpen={(opener) => onOpen(cell.subject, opener)}
          >
            <PointReading measurement={cell.subject} statistic={statistic} />
          </MatrixCell>
        )}
      />
    </section>
  );
}

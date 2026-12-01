import { clsx } from 'clsx';
import { Disclosure } from '../../components/disclosure';
import {
  EvidenceDrawer,
  EvidenceHead,
  EvidenceReading,
  EvidenceSource,
  ReadingValue,
} from '../../components/evidence-drawer';
import { Heatmap } from '../../components/heatmap';
import { Ramp } from '../../components/marks';
import { MetaGrid } from '../../components/meta';
import { OutcomeMark, OutcomeStatus } from '../../components/status';
import { fixed, fmt, shortVersion, systemLabel } from '../../domain/format';
import {
  DATA_OPERATIONS,
  dataLatency,
  dataOpsColumns,
  dataOpsKey,
  dataOpsLanes,
  dataStorage,
  dataThroughput,
  isThroughputPoint,
  type DataOperation,
  type DataOpsLane,
  type DataOpsMeasurement,
  type DataOpsPoint,
  type DataOpsRecord,
} from './dataops-model';
import { LatencyEvidence } from './evidence';
import { recordSeriesColors } from './figure-data';
import { count, latencyParts, latencyText, storageText } from './format';
import { MatrixCell, SystemHead } from './matrix-cell';
import { STATISTICS, statisticOf, type Statistic } from './stats';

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
              : `${fixed(point.interval_sec)} s`,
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
            <strong
              key={`${latency.value}${latency.unit}`}
              className="micro-val-fade"
            >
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

/** Compact horizontal bar comparison for one Data ops lane (latency for single client, throughput for concurrent). */
function LaneComparisonBars({
  lane,
  columns,
  onOpen,
}: {
  lane: DataOpsLane;
  columns: readonly DataOpsRecord[];
  onOpen: (measurement: DataOpsMeasurement, opener: HTMLButtonElement) => void;
}) {
  if (!lane.bars.some((row) => row.entries.length > 0)) return null;
  const colors = recordSeriesColors(columns);
  return (
    <div className="dataops-chart-plate">
      <div className="dataops-chart-head">
        <span className="dataops-chart-metric">{lane.metricLabel}</span>
        <ul className="dataops-chart-legend" aria-label="Systems">
          {columns.map((record, index) => (
            <li key={record.source} className="dataops-legend-item">
              <span
                className="dataops-legend-dot"
                style={{
                  backgroundColor: colors[index],
                }}
                aria-hidden="true"
              />
              <span>{systemLabel(record, columns)}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="dataops-bar-groups">
        {lane.bars.map((row) => (
          <div key={row.key} className="dataops-bar-group">
            <span className="dataops-bar-op">{row.label}</span>
            <div className="dataops-bar-stack">
              {row.entries.map((entry) => {
                const valueText =
                  lane.kind === 'concurrent'
                    ? throughputText(entry.value)
                    : latencyText(entry.value);
                return (
                  <button
                    key={entry.key}
                    type="button"
                    className="dataops-bar-btn"
                    onClick={(event) =>
                      onOpen(entry.measurement, event.currentTarget)
                    }
                  >
                    <span className="dataops-bar-sys">
                      {entry.system}
                      <span className="sr-only"> ({row.label})</span>
                    </span>
                    <span className="dataops-bar-track" aria-hidden="true">
                      {entry.value !== null && entry.fraction > 0 && (
                        <span
                          className={clsx(
                            'dataops-bar-fill',
                            entry.failed > 0 && 'is-partial',
                          )}
                          style={{
                            width: `${(entry.fraction * 100).toFixed(1)}%`,
                            backgroundColor: colors[entry.columnIndex],
                          }}
                        />
                      )}
                    </span>
                    <span
                      className={clsx(
                        'dataops-bar-val',
                        entry.zeroSuccess && 'is-fail',
                      )}
                    >
                      {entry.zeroSuccess ? (
                        <>
                          <OutcomeMark /> Failed
                        </>
                      ) : (
                        <>
                          <span key={valueText} className="micro-val-fade">
                            {valueText}
                          </span>
                          {entry.failed > 0 && (
                            <span className="dataops-bar-warn">
                              ({fmt(entry.failed)} failed)
                            </span>
                          )}
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The extension lane beside the eight branch operations: split side-by-side single-client and concurrent lanes. */
export function DataOperations({
  records,
  statistic,
  selected,
  onOpen,
  onClearSearch,
  onResetFilters,
}: {
  records: readonly DataOpsRecord[];
  statistic: Statistic;
  selected: DataOpsMeasurement | null;
  onOpen: (measurement: DataOpsMeasurement, opener: HTMLButtonElement) => void;
  onClearSearch?: () => void;
  onResetFilters?: () => void;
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
        {(onClearSearch || onResetFilters) && (
          <div className="micro-empty-actions">
            {onClearSearch && (
              <button type="button" className="link" onClick={onClearSearch}>
                Clear the search
              </button>
            )}
            {onResetFilters && (
              <button type="button" className="link" onClick={onResetFilters}>
                Reset the filters
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
  const lanes = dataOpsLanes(columns, statistic);
  const heatmapColumns = columns.map((record) => {
    const sameSystemVersion = columns.filter(
      (other) =>
        other.system === record.system && other.version === record.version,
    );
    const showMachineDate = sameSystemVersion.length > 1;
    return {
      key: record.source,
      head: (
        <SystemHead system={record.system}>
          v{shortVersion(record.version)}
          {showMachineDate ? `, ${record.machine}, ${record.date}` : ''}
          {shared
            ? ''
            : `, ${fmt(record.workload.calls_per_client)} calls per client, range ${fmt(record.workload.range_size)}`}
        </SystemHead>
      ),
    };
  });

  return (
    <section className="micro-heatmap data-operations" id="data-operations">
      <div className="micro-sheet-head">
        <div>
          <h2 id="data-operations-title" className="dataops-title">
            Point and range data operations
          </h2>
          <p className="micro-op-desc">
            With one client, bars show {statistic} latency per call. With
            multiple clients, bars show successful calls per second of elapsed
            time. The tables show per-call latency for both.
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

      <div
        className={clsx(
          'dataops-split',
          lanes.length > 1 ? 'is-dual' : 'is-single',
        )}
      >
        {lanes.map((lane) => {
          const headingId = `dataops-lane-${lane.kind}`;
          return (
            <section
              key={lane.kind}
              className="dataops-lane"
              aria-labelledby={headingId}
            >
              <div className="dataops-lane-head">
                <h3 id={headingId}>
                  <span>{lane.title}</span>
                  <span className="dataops-lane-badge">
                    {lane.clientsLabel}
                  </span>
                </h3>
                <p className="dataops-lane-sub">{lane.subtitle}</p>
              </div>

              <LaneComparisonBars
                lane={lane}
                columns={columns}
                onOpen={onOpen}
              />

              <Heatmap
                variant="matrix"
                regionLabel={`${lane.title} data operations: ${statistic} latency`}
                remember={{
                  group: 'micro-dataops',
                  key: `dataops-${lane.kind}`,
                }}
                aria-labelledby={headingId}
                widths={{
                  head: 9.5,
                  column: columns.length <= 2 ? 11.5 : 10,
                }}
                corner={lane.corner}
                columns={heatmapColumns}
                groups={lane.groups}
                isSelected={(measurement) =>
                  selected !== null &&
                  dataOpsKey(selected) === dataOpsKey(measurement)
                }
                renderCell={(cell, open) => (
                  <MatrixCell
                    id={cellId(cell.subject)}
                    fastest={cell.kind === 'value' && cell.fastest}
                    selected={open}
                    onOpen={(opener) => onOpen(cell.subject, opener)}
                  >
                    <PointReading
                      measurement={cell.subject}
                      statistic={statistic}
                    />
                  </MatrixCell>
                )}
              />
            </section>
          );
        })}
      </div>

      <div className="key micro-key" aria-label="Key">
        <p>
          <Ramp /> Darker is faster within each row and matching workload (only
          runs with zero failed calls compete).
        </p>
        <p>
          <span className="na-chip" aria-hidden="true" />
          <OutcomeMark /> Failed (no call succeeded)
        </p>
        <p>
          <span className="dataops-partial-key">N failed</span> Partial failure
          (excluded from fastest-run shading)
        </p>
        <p>— Not recorded</p>
        <p>
          <a className="micro-inline-link" href="#methodology">
            Measurement rules
          </a>
        </p>
      </div>
    </section>
  );
}

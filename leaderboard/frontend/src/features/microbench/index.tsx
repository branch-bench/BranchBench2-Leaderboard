import { Fragment, useEffect, useState } from 'react';
import { BoardControls } from '../../app/board-controls';
import { useCellEvidence } from '../../app/cell-evidence';
import { useApp } from '../../app/context';
import { DetailTable } from '../../components/detail-table';
import { EvidenceDrawer } from '../../components/evidence-drawer';
import { Icon } from '../../components/icon';
import { Ramp } from '../../components/marks';
import { MetaGrid } from '../../components/meta';
import { Modes } from '../../components/modes';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import type { PublishedRecord } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { branchModeLabel } from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { Disclosure } from '../macrobench/attempt';
import type { VerbPoint } from '../macrobench/types';
import { DataOperations, DataOpsEvidencePanel } from './dataops';
import { dataOpsKey, type DataOpsMeasurement } from './dataops-model';
import { LatencyEvidence } from './evidence';
import { MicroFigures } from './figures';
import {
  conditionValue,
  count,
  latencyParts,
  latencyText,
  storageText,
} from './format';
import {
  branchLatency,
  branchRecordMeasuresStorage,
  branchStorageMedian,
  branchStorageScope,
  cellKey,
  columnsFor,
  failedRuns,
  measurementsFor,
  paperAxes,
  sourceKey,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import {
  axisNote,
  BRANCH_OPERATIONS,
  isBatchAxis,
  type StorageScope,
} from './operations';
import { STATISTICS, statisticOf, type Statistic } from './stats';

export { MicroMethodology } from './methodology';

const number = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 3,
});

const SCOPE_NOUN: Readonly<Record<StorageScope, string>> = {
  database: 'database',
  server: 'server',
  project: 'project',
};

/** The timed unit of a condition: one call, or one whole batch for the concurrent delete. */
const timedUnit = (measurement: Measurement) =>
  isBatchAxis(measurement.axis)
    ? (['batch', 'batches'] as const)
    : (['run', 'runs'] as const);

const samplingText = (measurement: Measurement, statistic: Statistic) => {
  const timed = branchLatency(measurement.point).count,
    [one, many] = timedUnit(measurement);
  return `${STATISTICS[statistic]} of ${count(timed, `timed ${one}`, `timed ${many}`)} after ${count(measurement.record.warmup, 'warm-up run')}.`;
};

/** What one timed sample of a condition covers. Storage is read outside this timer. */
const timerText = (measurement: Measurement) =>
  isBatchAxis(measurement.axis)
    ? `The timer covers one whole batch: ${count(measurement.value, 'delete')} issued at once, one client per branch. One batch is one latency sample. Preparation, storage readings and cleanup are outside the timer.`
    : `The timer covers one ${measurement.operation} call through the common API, including the adapter’s work. Preparation, storage readings and cleanup are outside the timer.`;

const storageScopeText = (measurement: Measurement) => {
  const noun =
    SCOPE_NOUN[branchStorageScope(measurement.record, measurement.point)];
  return isBatchAxis(measurement.axis)
    ? `Batch measurement: the change of the ${noun}’s storage across the whole batch, not per deleted branch.`
    : `The ${noun}’s storage, read before and after each timed run, outside the timer.`;
};

const conditionText = (measurement: Measurement) =>
  `${measurement.axis.label}: ${conditionValue(measurement.axis, measurement.value)}`;

const cellId = (measurement: Measurement) =>
  `micro-cell-${encodeURIComponent(sourceKey(measurement))}`;

const pointKind = (point: VerbPoint) =>
  point.status === 'unsupported' ? 'unsupported' : 'failed';

/** The cell whose evidence is open: a branch-operation condition or a data-operation point. */
type MicroSelection =
  | { readonly lane: 'branch'; readonly measurement: Measurement }
  | { readonly lane: 'data'; readonly measurement: DataOpsMeasurement };

function TimedRuns({
  point,
  storageMeasured,
}: {
  point: VerbPoint;
  storageMeasured: boolean;
}) {
  if (!point.reps?.length) return null;
  return (
    <Disclosure title={`Timed runs (${point.reps.length})`}>
      <DetailTable
        label="Timed runs"
        className="micro-repetitions"
        head={['Run', 'Status', 'Latency', 'Storage change']}
      >
        {point.reps.map((rep, index) => (
          <tr key={index}>
            <th scope="row">{index + 1}</th>
            <td>{rep.status ?? 'Not recorded'}</td>
            <td>{latencyText(rep.latency)}</td>
            <td>{storageText(storageMeasured ? rep.storage_delta : null)}</td>
          </tr>
        ))}
      </DetailTable>
    </Disclosure>
  );
}

function EvidencePanel({
  measurement,
  statistic,
  onClose,
}: {
  measurement: Measurement;
  statistic: Statistic;
  onClose: () => void;
}) {
  const { record, point, operation } = measurement;
  const summary = branchLatency(point);
  const measuredLatency = latencyParts(statisticOf(summary, statistic));
  const storageMedian = branchStorageMedian(record, point);
  const storageMeasured = branchRecordMeasuresStorage(record);
  const reason = point.unsupported ?? point.errors?.[0];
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
              {operation}: {conditionText(measurement)}
            </p>
          </div>
          <div className="reading">
            <span className="v">
              {measuredLatency ? (
                <>
                  {measuredLatency.value}
                  <span className="unit">{measuredLatency.unit}</span>
                </>
              ) : summary.count > 0 ? (
                <span className="reading-absent">No {statistic} recorded</span>
              ) : (
                <StatusChip kind={pointKind(point)} />
              )}
            </span>
            <span className="r">
              {measuredLatency
                ? samplingText(measurement, statistic)
                : summary.count > 0
                  ? `This record keeps no individual latencies, so it has no ${statistic} to show here.`
                  : reason}
            </span>
            <span className="n">
              {summary.count === 0
                ? 'No timed measurement for this condition.'
                : isBatchAxis(measurement.axis)
                  ? `Batch wall-clock time: ${count(measurement.value, 'branch', 'branches')} deleted at once, one client per branch.`
                  : 'Latency of one call from one client.'}
            </span>
          </div>
          <MetaGrid
            className="facts"
            items={[
              ['Condition', conditionText(measurement)],
              ['Median latency', latencyText(summary.median)],
              ['Mean latency', latencyText(summary.mean)],
              [
                isBatchAxis(measurement.axis) ? 'Timed batches' : 'Timed runs',
                summary.count,
              ],
              ['Warm-up runs', record.warmup],
              ['Failed runs', failedRuns(point)],
              [
                'Clients',
                isBatchAxis(measurement.axis)
                  ? `${number.format(measurement.value)}, one per branch`
                  : '1',
              ],
              ['Median storage change', storageText(storageMedian)],
              [
                'Storage scope',
                storageMedian === null
                  ? null
                  : `${storageScopeText(measurement)} ${count(point.storage?.n ?? 0, 'reading')}.`,
              ],
              ['Data size', `W = ${record.scale}`],
              ['Mode', branchModeLabel(record.native_only)],
              ['Version', record.version],
            ]}
          />
          {summary.count > 0 && (
            <LatencyEvidence
              summary={summary}
              timer={timerText(measurement)}
              unit={timedUnit(measurement)}
            />
          )}
          <p className="ev-prov">
            Engine {record.engine_commit.slice(0, 7)}. Recorded {record.date}.
          </p>
          <div className="record-details">
            <TimedRuns point={point} storageMeasured={storageMeasured} />
            <Disclosure title="Run provenance">
              <MetaGrid
                items={[
                  ['Run ID', record.run_id],
                  ['Engine commit', record.engine_commit],
                  ['Source commit', record.commit],
                  ['Machine', record.machine],
                  ['Execution profile', record.execution_profile],
                  ['Started', record.started ?? record.date],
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

const lookupKey = (column: SystemColumn, axis: VerbAxis, value: number) =>
  `${column.key}\u0000${axis.verb}\u0000${axis.name}\u0000${value}`;

function MeasurementCell({
  measurement,
  statistic,
  heat,
  selected,
  onOpen,
}: {
  measurement: Measurement;
  statistic: Statistic;
  heat: ReturnType<typeof heatColumn>;
  selected: boolean;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
}) {
  const { point, record, operation } = measurement;
  const summary = branchLatency(point),
    value = statisticOf(summary, statistic),
    measured = latencyParts(value),
    storageMedian = branchStorageMedian(record, point);
  const level = heat.level(value);
  // A timed point without the selected statistic is a measured point, not a failed one.
  const timed = point.status === 'ok' && summary.count > 0;
  return (
    <td className={`tile ${level ? `h${level}` : timed ? '' : 'na'}`}>
      <button
        type="button"
        id={cellId(measurement)}
        className={`micro-cell${value !== null && heat.fastest === value ? ' fast' : ''}${selected ? ' sel' : ''}`}
        aria-expanded={selected || undefined}
        onClick={(event) => onOpen(measurement, event.currentTarget)}
      >
        {measured ? (
          <>
            <strong>
              {measured.value} <span>{measured.unit}</span>
            </strong>
            <small>{storageText(storageMedian)}</small>
          </>
        ) : timed ? (
          <small>No {statistic} recorded</small>
        ) : (
          <StatusChip kind={pointKind(point)} />
        )}
        <span className="sr-only">
          . {record.system}, {operation}, {conditionText(measurement)}.{' '}
          {measured
            ? samplingText(measurement, statistic)
            : timed
              ? `No ${statistic} recorded.`
              : `Status ${pointKind(point)}.`}{' '}
          Storage change {storageText(storageMedian)}.
        </span>
      </button>
    </td>
  );
}

function OperationHeatmap({
  measurements,
  columns,
  grid,
  statistic,
  selected,
  onOpen,
}: {
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  grid: readonly VerbAxis[];
  statistic: Statistic;
  selected: Measurement | null;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
}) {
  if (!columns.length) return null;
  const filteredGrid = paperAxes(grid);
  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  const duplicateConfigurations = new Set(
    columns
      .filter(
        (column) =>
          columns.filter(
            (other) =>
              other.record.system === column.record.system &&
              other.record.native_only === column.record.native_only,
          ).length > 1,
      )
      .map(
        (column) => `${column.record.system}\u0000${column.record.native_only}`,
      ),
  );
  return (
    <section className="micro-heatmap">
      <ScrollRegion
        label={`Branching operation costs: ${statistic} latency and storage change`}
        remember={{ group: 'micro-all', key: 'operations' }}
      >
        <table
          className="micro-matrix"
          aria-label="Branching operation costs"
          style={{ width: `${13 + columns.length * 9.5}rem` }}
        >
          <thead>
            <tr>
              <th scope="col">Condition</th>
              {columns.map(({ key, record }) => {
                const showMachine = duplicateConfigurations.has(
                  `${record.system}\u0000${record.native_only}`,
                );
                const sampling = `${count(record.reps, 'timed repetition')} after ${count(record.warmup, 'warm-up')}`;
                return (
                  <th
                    scope="col"
                    key={key}
                    aria-label={`${record.system} v${record.version}, ${branchModeLabel(record.native_only)}${showMachine ? `, ${record.machine}` : ''}, ${sampling}`}
                  >
                    <span>{record.system}</span>
                    <small>
                      v{record.version} · {branchModeLabel(record.native_only)}
                      {showMachine ? `, ${record.machine}` : ''}
                    </small>
                    <small>{sampling}</small>
                  </th>
                );
              })}
            </tr>
          </thead>
          {BRANCH_OPERATIONS.map((operation) => {
            const axes = filteredGrid.filter((axis) => axis.verb === operation);
            return (
              <tbody key={operation} aria-label={operation}>
                <tr className="micro-operation-row">
                  <th scope="rowgroup" colSpan={columns.length + 1}>
                    {operation}
                  </th>
                </tr>
                {axes.map((axis) => (
                  <Fragment key={axis.name}>
                    <tr className="micro-axis-row">
                      <th scope="rowgroup" colSpan={columns.length + 1}>
                        {axis.label}
                        {axisNote(axis) && (
                          <small className="micro-axis-note">
                            {axisNote(axis)}
                          </small>
                        )}
                      </th>
                    </tr>
                    {axis.values.map((value) => {
                      const row = columns.map((column) =>
                        byCell.get(lookupKey(column, axis, value)),
                      );
                      const heatForMode = (nativeOnly: boolean) =>
                        heatColumn(
                          row.map((measurement) =>
                            measurement?.record.native_only === nativeOnly
                              ? statisticOf(
                                  branchLatency(measurement.point),
                                  statistic,
                                )
                              : null,
                          ),
                        );
                      const native = heatForMode(true),
                        simulated = heatForMode(false);
                      return (
                        <tr key={value}>
                          <th scope="row">{conditionValue(axis, value)}</th>
                          {row.map((measurement, index) =>
                            measurement ? (
                              <MeasurementCell
                                key={columns[index].key}
                                measurement={measurement}
                                statistic={statistic}
                                heat={
                                  measurement.record.native_only
                                    ? native
                                    : simulated
                                }
                                selected={
                                  selected !== null &&
                                  sourceKey(selected) === sourceKey(measurement)
                                }
                                onOpen={onOpen}
                              />
                            ) : (
                              <td
                                key={columns[index].key}
                                className="tile missing"
                              >
                                <span aria-label="Not recorded">—</span>
                              </td>
                            ),
                          )}
                        </tr>
                      );
                    })}
                  </Fragment>
                ))}
              </tbody>
            );
          })}
        </table>
      </ScrollRegion>
    </section>
  );
}

export function MicrobenchView() {
  const { bootstrap, state } = useApp();
  const { filters, search } = state.micro;
  const {
    selection: evidenceSelection,
    open: openEvidence,
    close: closeEvidence,
    dismiss: dismissEvidence,
  } = useCellEvidence<MicroSelection>('micro-evidence-title');
  const [statistic, setStatistic] = useState<Statistic>('median');
  const onHost = (record: PublishedRecord) => hostKey(record) === state.host;
  const hostRecords = bootstrap.verbs.filter(onHost);
  const records = hostRecords.filter(
    (record) =>
      matchesFilters(record, filters) && matchesSearch(record, search),
  );
  const paperGrid = paperAxes(bootstrap.verbsGrid);
  const available = measurementsFor(records, paperGrid);
  const columns = columnsFor(available);
  const dataRecords = bootstrap.dataOps.filter(
    (record) =>
      onHost(record) &&
      matchesFilters(record, filters) &&
      matchesSearch(record, search),
  );
  const shown =
    evidenceSelection?.lane === 'branch'
      ? available.some(
          (measurement) =>
            sourceKey(measurement) === sourceKey(evidenceSelection.measurement),
        )
      : evidenceSelection?.lane === 'data'
        ? dataRecords.includes(evidenceSelection.measurement.record)
        : false;
  const selected = shown ? evidenceSelection : null;
  useEffect(() => {
    if (evidenceSelection && !selected) dismissEvidence();
  }, [dismissEvidence, evidenceSelection, selected]);
  const empty = !hostRecords.length
    ? 'No branch-operation records are published for this host configuration.'
    : !records.length
      ? 'No branch-operation records match the search and filters.'
      : 'No branch-operation measurements are recorded in this selection.';
  return (
    <section
      className="suite-view microbench"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <div className="micro-table-tools">
        <div>
          <p className="table-caption">
            Each cell shows {statistic} latency from one run per condition. Only
            successful timed repetitions count. Warm-ups are excluded and
            separate runs are not pooled. The second line shows signed median
            storage change. Open a cell for its sample counts and raw record.
          </p>
          <p className="micro-source">
            Source: verified <code>microbench.verbs</code> records from the
            pinned BranchBench2 engine.
            {records.some((record) => !record.native_only) &&
              ' Under Simulation enabled (§4.4), the adapter supplies operation logic over the system’s own versioned read, snapshot, or clone without copying rows or state outside the database.'}
          </p>
        </div>
        <div className="micro-table-actions">
          <div className="micro-statistic">
            <span id="micro-statistic-label">Latency</span>
            <Modes
              label="Latency statistic"
              options={Object.entries(STATISTICS) as [Statistic, string][]}
              value={statistic}
              onChange={setStatistic}
            />
          </div>
          <a className="link" href="#methodology">
            Methodology
          </a>
          {(hostRecords.length > 0 ||
            bootstrap.dataOps.some((record) => onHost(record))) && (
            <BoardControls />
          )}
        </div>
      </div>
      {available.length > 0 && (
        <OperationHeatmap
          measurements={available}
          columns={columns}
          grid={paperGrid}
          statistic={statistic}
          selected={selected?.lane === 'branch' ? selected.measurement : null}
          onOpen={(measurement, opener) =>
            openEvidence({ lane: 'branch', measurement }, opener)
          }
        />
      )}
      {!available.length && (
        <ScrollRegion
          label="Branching operation costs"
          remember={{ group: 'micro-all', key: 'operations' }}
        >
          <div className="micro-empty" role="status">
            <strong>No verified engine results.</strong>
            <span>{empty}</span>
            {bootstrap.phase === 'local' && (
              <a className="link" href="run.html#microbench">
                Run the microbenchmark
              </a>
            )}
          </div>
        </ScrollRegion>
      )}
      {available.length > 0 && (
        <div className="key" aria-label="Key">
          <p>
            <Ramp /> Each condition and execution mode has its own latency
            scale. Darker cells are faster within that scale.
          </p>
          <p>
            <span className="na-chip" aria-hidden="true" /> Unsupported or
            failed
          </p>
          <p>— Not recorded</p>
        </div>
      )}
      {available.length > 0 && (
        <MicroFigures
          measurements={available}
          columns={columns}
          grid={paperGrid}
        />
      )}
      <DataOperations
        records={dataRecords}
        statistic={statistic}
        selected={selected?.lane === 'data' ? selected.measurement : null}
        onOpen={(measurement, opener) =>
          openEvidence({ lane: 'data', measurement }, opener)
        }
      />
      {selected?.lane === 'branch' && (
        <EvidencePanel
          measurement={selected.measurement}
          statistic={statistic}
          onClose={closeEvidence}
        />
      )}
      {selected?.lane === 'data' && (
        <DataOpsEvidencePanel
          key={dataOpsKey(selected.measurement)}
          measurement={selected.measurement}
          statistic={statistic}
          onClose={closeEvidence}
        />
      )}
    </section>
  );
}

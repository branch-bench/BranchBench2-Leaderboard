import { clsx } from 'clsx';
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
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
import { useTip } from '../../components/tip';
import type { PublishedRecord } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { branchModeLabel } from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { STATUS_LABELS } from '../../domain/status';
import { Disclosure } from '../macrobench/attempt';
import type { VerbPoint } from '../macrobench/types';
import { DataOperations, DataOpsEvidencePanel } from './dataops';
import { dataOpsKey, type DataOpsMeasurement } from './dataops-model';
import { LatencyEvidence } from './evidence';
import {
  buildFigure3Panel,
  buildFigure4Data,
  collectLegendEntries,
  ConcurrentDeletePlot,
  LatencyStoragePlot,
  resolvePaperAxis,
  SeriesLegend,
  sharedFigure3LatencyValues,
} from './figures';
import {
  conditionValue,
  count,
  latencyParts,
  latencyText,
  storageText,
} from './format';
import {
  branchLatency,
  branchProtocolKey,
  branchRecordMeasuresStorage,
  branchStorageMedian,
  branchStorageScope,
  cellKey,
  columnsFor,
  failedRuns,
  isOkBranchPoint,
  isTimedRep,
  measurementsFor,
  paperAxes,
  sourceKey,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import {
  axisKey,
  axisNote,
  BRANCH_OPERATIONS,
  CONCURRENT_DELETE_AXIS,
  FIGURE_3_HIGHLIGHTED_KEYS,
  isBatchAxis,
  isBranchOperation,
  matchOperationCondition,
  OPERATION_DESCRIPTIONS,
  operationAxesMeta,
  PAPER_SINGLE_CLIENT_AXES,
  paperAxisMeta,
  type BranchOperation,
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

const SIMULATION_HELP_TEXT =
  'When checked, the benchmark adapter may implement missing or differing branch operations over the database’s own snapshots or clones without copying rows outside the database. Uncheck to view native-only runs.';

type MicroTab = '' | BranchOperation | 'data';

/** The timed unit of a condition: one call, or one whole batch for concurrent delete. */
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

export const storageScopeText = (measurement: Measurement) => {
  const scope = branchStorageScope(measurement.record, measurement.point);
  if (scope === null) {
    return isBatchAxis(measurement.axis)
      ? 'Batch measurement: storage read before and after the whole batch, outside the timer, not per deleted branch.'
      : 'Storage read before and after each timed run, outside the timer.';
  }
  const noun = SCOPE_NOUN[scope];
  return isBatchAxis(measurement.axis)
    ? `Batch measurement: the ${noun}’s storage overhead across the whole batch, not per deleted branch.`
    : `The ${noun}’s storage, read before and after each timed run, outside the timer.`;
};

const conditionText = (measurement: Measurement) =>
  `${measurement.axis.label}: ${conditionValue(measurement.axis, measurement.value)}`;

const cellId = (measurement: Measurement) =>
  `micro-cell-${encodeURIComponent(sourceKey(measurement))}`;

export const pointKind = (point: VerbPoint) =>
  point.status === 'unsupported'
    ? 'unsupported'
    : point.status === 'timed_out'
      ? 'timed_out'
      : 'failed';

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
  const timedReps = point.reps?.filter(isTimedRep) ?? [];
  if (!timedReps.length) return null;
  return (
    <Disclosure title={`Timed runs (${timedReps.length})`}>
      <DetailTable
        label="Timed runs"
        className="micro-repetitions"
        head={['Run', 'Status', 'Latency', 'Storage overhead']}
      >
        {timedReps.map((rep, index) => (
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
                <span className="rank-status">
                  <span
                    className="outcome-mark outcome-fail"
                    aria-hidden="true"
                  >
                    ✗
                  </span>
                  <StatusChip kind={pointKind(point)} />
                </span>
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
              ['Median storage overhead', storageText(storageMedian)],
              [
                'Storage scope',
                storageMedian === null
                  ? null
                  : `${storageScopeText(measurement)} ${count(point.storage?.n ?? 0, 'reading')}.`,
              ],
              ['Data size', `W = ${record.scale}`],
              ['Execution mode', branchModeLabel(record.native_only)],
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
  const ok = isOkBranchPoint(point),
    summary = branchLatency(point),
    value = ok ? statisticOf(summary, statistic) : null,
    measured = ok ? latencyParts(value) : null,
    storageMedian = branchStorageMedian(record, point),
    storageQuiet = storageMedian === null || storageMedian === 0,
    kind = pointKind(point);
  const level = ok ? heat.level(value) : undefined;
  const timed = ok && summary.count > 0;
  return (
    <td className={`tile ${level ? `h${level}` : timed ? '' : 'na'}`}>
      <button
        type="button"
        id={cellId(measurement)}
        className={`micro-cell${ok && value !== null && heat.fastest === value ? ' fast' : ''}${selected ? ' sel' : ''}`}
        aria-expanded={selected || undefined}
        onClick={(event) => onOpen(measurement, event.currentTarget)}
      >
        {measured ? (
          <>
            <strong>
              {measured.value} <span>{measured.unit}</span>
            </strong>
            <small className={storageQuiet ? 'is-quiet' : undefined}>
              {storageText(storageMedian)}
            </small>
          </>
        ) : timed ? (
          <small className="is-quiet">No {statistic} recorded</small>
        ) : (
          <span className="rank-status">
            <span className="outcome-mark outcome-fail" aria-hidden="true">
              ✗
            </span>
            <StatusChip kind={kind} />
          </span>
        )}
        <span className="sr-only">
          . {record.system}, {operation}, {conditionText(measurement)}.{' '}
          {measured
            ? samplingText(measurement, statistic)
            : timed
              ? `No ${statistic} recorded.`
              : `Status ${STATUS_LABELS[kind]}.`}{' '}
          Storage overhead {storageText(storageMedian)}.
        </span>
      </button>
    </td>
  );
}

/** Shared protocol summary when every visible column ran the same timed/warm-up counts. */
function sharedProtocolSummary(
  columns: readonly SystemColumn[],
): string | null {
  if (!columns.length) return null;
  const first = columns[0]!.record;
  const same = columns.every(
    ({ record }) =>
      record.reps === first.reps && record.warmup === first.warmup,
  );
  if (!same) return null;
  return `${count(first.reps, 'timed repetition')} after ${count(first.warmup, 'warm-up')}`;
}

/** Focused 4-to-9-row sweep heatmap for one (operation, condition) axis. */
function SweepHeatmap({
  axis,
  measurements,
  columns,
  statistic,
  selected,
  showOperationInHead = false,
  hoverValue = null,
  onHoverValue,
  onOpen,
  scrollKey,
}: {
  axis: VerbAxis;
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  statistic: Statistic;
  selected: Measurement | null;
  showOperationInHead?: boolean;
  hoverValue?: number | null;
  onHoverValue?: (value: number | null) => void;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
  scrollKey: string;
}) {
  if (!columns.length) return null;
  const meta = paperAxisMeta(axis);
  const titleLabel = meta?.titleLabel ?? axis.label;
  const headLabel = showOperationInHead
    ? `${axis.verb} · ${titleLabel}`
    : titleLabel;
  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  const sharedProtocol = sharedProtocolSummary(columns);
  const duplicateSystems = new Set(
    columns
      .filter(
        (column) =>
          columns.filter(
            (other) => other.record.system === column.record.system,
          ).length > 1,
      )
      .map((column) => column.record.system),
  );
  const colWidthRem = columns.length <= 3 ? 11 : 9.5;
  const condWidthRem = 11;

  return (
    <div className="micro-sweep-wrap">
      <ScrollRegion
        label={`${axis.verb} ${titleLabel}: ${statistic} latency and storage overhead`}
        remember={{ group: 'micro-sweep', key: scrollKey }}
      >
        <table
          className="micro-matrix micro-sweep-table"
          aria-label={`Branching operation costs: ${axis.verb}, ${titleLabel}`}
          style={{ width: `${condWidthRem + columns.length * colWidthRem}rem` }}
        >
          <colgroup>
            <col style={{ width: `${condWidthRem}rem` }} />
            {columns.map((column) => (
              <col key={column.key} style={{ width: `${colWidthRem}rem` }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col">{headLabel}</th>
              {columns.map(({ key, record }) => {
                const showMachine = duplicateSystems.has(record.system);
                const sampling = `${count(record.reps, 'timed repetition')} after ${count(record.warmup, 'warm-up')}`;
                const metaLine = [
                  `v${record.version}`,
                  showMachine ? record.machine : null,
                  sharedProtocol === null ? `${record.reps} runs` : null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <th
                    scope="col"
                    key={key}
                    aria-label={`${record.system} v${record.version}, ${branchModeLabel(record.native_only)}${showMachine ? `, ${record.machine}` : ''}, ${sampling}`}
                  >
                    <span>{record.system}</span>
                    <small>{metaLine}</small>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody aria-label={`${axis.verb} ${titleLabel}`}>
            {axis.values.map((value) => {
              const row = columns.map((column) =>
                byCell.get(lookupKey(column, axis, value)),
              );
              const protocolKeys = columns.map((column) =>
                branchProtocolKey(column.record),
              );
              const heatByProtocol = new Map<
                string,
                ReturnType<typeof heatColumn>
              >();
              for (const protocolKey of new Set(protocolKeys)) {
                heatByProtocol.set(
                  protocolKey,
                  heatColumn(
                    row.map((measurement, index) =>
                      measurement &&
                      isOkBranchPoint(measurement.point) &&
                      protocolKeys[index] === protocolKey
                        ? statisticOf(
                            branchLatency(measurement.point),
                            statistic,
                          )
                        : null,
                    ),
                  ),
                );
              }
              return (
                <tr
                  key={value}
                  className={hoverValue === value ? 'is-hl' : undefined}
                  onPointerEnter={() => onHoverValue?.(value)}
                  onPointerLeave={() => onHoverValue?.(null)}
                >
                  <th scope="row">{conditionValue(axis, value)}</th>
                  {row.map((measurement, index) =>
                    measurement ? (
                      <MeasurementCell
                        key={columns[index]!.key}
                        measurement={measurement}
                        statistic={statistic}
                        heat={heatByProtocol.get(protocolKeys[index]!)!}
                        selected={
                          selected !== null &&
                          sourceKey(selected) === sourceKey(measurement)
                        }
                        onOpen={onOpen}
                      />
                    ) : (
                      <td key={columns[index]!.key} className="tile missing">
                        <span aria-label="Not recorded">—</span>
                      </td>
                    ),
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      {axisNote(axis) && <p className="micro-sweep-note">{axisNote(axis)}</p>}
    </div>
  );
}

function HeatmapKey({ sharedProtocol }: { sharedProtocol: string | null }) {
  return (
    <div className="key micro-key" aria-label="Key">
      <p>
        <Ramp /> Darker is faster within each row and protocol.
      </p>
      {sharedProtocol && <p>{sharedProtocol}</p>}
      <p>
        <span className="na-chip" aria-hidden="true" />
        <span className="outcome-mark outcome-fail" aria-hidden="true">
          ✗
        </span>{' '}
        Unsupported, failed, or timed out
      </p>
      <p>— Not recorded</p>
    </div>
  );
}

function SimulationCheckbox({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  const id = useId();
  const helpId = useId();
  const tip = useTip();
  const tipContent = () => (
    <>
      <b>Simulation</b>
      {SIMULATION_HELP_TEXT}
    </>
  );
  const hoverTarget = tip.target(tipContent);
  return (
    <div
      className="micro-sim-control"
      onPointerEnter={hoverTarget.onPointerEnter}
      onPointerLeave={hoverTarget.onPointerLeave}
    >
      <label className="micro-sim-label" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          className="micro-sim-check"
          checked={checked}
          aria-describedby={helpId}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>Simulation</span>
      </label>
      <button
        type="button"
        className="micro-info-btn"
        aria-label="About simulation mode"
        aria-describedby={helpId}
        onFocus={hoverTarget.onFocus}
        onBlur={hoverTarget.onBlur}
        onClick={(event) => {
          hoverTarget.onFocus({ currentTarget: event.currentTarget });
        }}
      >
        <span aria-hidden="true">?</span>
      </button>
      <span id={helpId} className="sr-only">
        {SIMULATION_HELP_TEXT}
      </span>
    </div>
  );
}

function OperationTabBar({
  tabs,
  active,
  onSelect,
}: {
  tabs: readonly {
    readonly id: MicroTab;
    readonly label: string;
    readonly separated?: boolean;
  }[];
  active: MicroTab;
  onSelect: (tab: MicroTab) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Map<MicroTab, HTMLButtonElement>>(new Map());

  useEffect(() => {
    const el = tabRefs.current.get(active);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [active]);

  const onKeyDown = (
    index: number,
    event: KeyboardEvent<HTMLButtonElement>,
  ) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft')
      nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const target = tabs[nextIndex]!;
    onSelect(target.id);
    tabRefs.current.get(target.id)?.focus();
  };

  return (
    <div className="micro-op-bar">
      <div
        ref={listRef}
        className="micro-op-tabs"
        role="tablist"
        aria-label="Branch operations"
      >
        {tabs.map((tab, index) => {
          const isSelected = tab.id === active;
          return (
            <button
              key={tab.id || 'overview'}
              ref={(node) => {
                if (node) tabRefs.current.set(tab.id, node);
                else tabRefs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              id={`micro-tab-${tab.id || 'overview'}`}
              className={clsx(
                'micro-op-tab',
                tab.separated && 'has-sep',
                tab.id !== '' && tab.id !== 'data' && 'is-verb',
              )}
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onSelect(tab.id)}
              onKeyDown={(event) => onKeyDown(index, event)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function MicrobenchView() {
  const { bootstrap, state, dispatch } = useApp();
  const { filters, search, statistic, simulation, operation, condition } =
    state.micro;
  const {
    selection: evidenceSelection,
    open: openEvidence,
    close: closeEvidence,
    dismiss: dismissEvidence,
  } = useCellEvidence<MicroSelection>('micro-evidence-title');
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const [hoverParallel, setHoverParallel] = useState<number | null>(null);

  const onHost = (record: PublishedRecord) => hostKey(record) === state.host;
  const hostRecords = bootstrap.verbs.filter(onHost);
  const hostHasDataOps = bootstrap.dataOps.some(onHost);
  const matchingRecords = hostRecords.filter(
    (record) =>
      matchesFilters(record, filters) && matchesSearch(record, search),
  );
  const modeRecords = matchingRecords.filter(
    (record) => record.native_only !== simulation,
  );
  const otherModeExists = matchingRecords.some(
    (record) => record.native_only === simulation,
  );

  const paperGrid = useMemo(
    () => paperAxes(bootstrap.verbsGrid),
    [bootstrap.verbsGrid],
  );
  const available = useMemo(
    () => measurementsFor(modeRecords, paperGrid),
    [modeRecords, paperGrid],
  );
  const columns = useMemo(() => columnsFor(available), [available]);
  const sharedProtocol = useMemo(
    () => sharedProtocolSummary(columns),
    [columns],
  );

  const dataRecords = bootstrap.dataOps.filter(
    (record) =>
      onHost(record) &&
      matchesFilters(record, filters) &&
      matchesSearch(record, search),
  );

  const activeTab: MicroTab =
    operation === 'data' && hostHasDataOps
      ? 'data'
      : isBranchOperation(operation)
        ? operation
        : '';

  const tabs = useMemo(() => {
    const list: {
      readonly id: MicroTab;
      readonly label: string;
      readonly separated?: boolean;
    }[] = [
      { id: '', label: 'Overview' },
      ...BRANCH_OPERATIONS.map((op, index) => ({
        id: op as MicroTab,
        label: op,
        separated: index === 0,
      })),
    ];
    if (hostHasDataOps) {
      list.push({ id: 'data', label: 'Data ops', separated: true });
    }
    return list;
  }, [hostHasDataOps]);

  // Compute one shared log-decade latency scale across all 20 single-client sweeps.
  const allSingleClientPanels = useMemo(
    () =>
      PAPER_SINGLE_CLIENT_AXES.map((meta) =>
        resolvePaperAxis(meta.key, paperGrid),
      )
        .filter((axis): axis is VerbAxis => axis !== null)
        .map((axis) => buildFigure3Panel(axis, available, columns)),
    [available, columns, paperGrid],
  );
  const panelByKey = useMemo(
    () => new Map(allSingleClientPanels.map((p) => [p.meta.key, p])),
    [allSingleClientPanels],
  );
  const sharedLatencyValues = useMemo(
    () => sharedFigure3LatencyValues(allSingleClientPanels),
    [allSingleClientPanels],
  );
  const fig4Data = useMemo(
    () => buildFigure4Data(available, columns, paperGrid),
    [available, columns, paperGrid],
  );
  const parallelAxis = useMemo(
    () => resolvePaperAxis(CONCURRENT_DELETE_AXIS.key, paperGrid)!,
    [paperGrid],
  );

  // Resolve the active condition for Overview or an Operation sheet.
  const overviewPanels = useMemo(
    () =>
      FIGURE_3_HIGHLIGHTED_KEYS.map((key) => panelByKey.get(key)).filter(
        (panel): panel is NonNullable<typeof panel> => panel !== undefined,
      ),
    [panelByKey],
  );
  const activeOverviewKey = FIGURE_3_HIGHLIGHTED_KEYS.some(
    (key) => key === condition,
  )
    ? condition
    : FIGURE_3_HIGHLIGHTED_KEYS[0];
  const activeOverviewPanel =
    panelByKey.get(activeOverviewKey) ?? overviewPanels[0] ?? null;

  const opAxisMetas = useMemo(
    () =>
      activeTab !== '' && activeTab !== 'data'
        ? operationAxesMeta(activeTab)
        : [],
    [activeTab],
  );
  const activeOpMeta = useMemo(() => {
    if (!opAxisMetas.length) return null;
    return (
      opAxisMetas.find((meta) => meta.name === condition) ?? opAxisMetas[0]!
    );
  }, [opAxisMetas, condition]);
  const activeOpAxis = useMemo(
    () => (activeOpMeta ? resolvePaperAxis(activeOpMeta.key, paperGrid) : null),
    [activeOpMeta, paperGrid],
  );

  // Track the currently visible axis key so switching operations preserves condition family.
  const currentAxisKey =
    activeTab === ''
      ? activeOverviewKey
      : activeTab === 'data'
        ? null
        : (activeOpMeta?.key ?? null);

  const selectTab = (nextTab: MicroTab) => {
    setHoverValue(null);
    setHoverParallel(null);
    if (nextTab === '' || nextTab === 'data') {
      dispatch({
        type: 'microView',
        patch: { operation: nextTab, condition: '' },
      });
      return;
    }
    const nextCond = matchOperationCondition(nextTab, currentAxisKey);
    dispatch({
      type: 'microView',
      patch: { operation: nextTab, condition: nextCond },
    });
  };

  // Validate open evidence drawer against currently displayed tab/records.
  const shown =
    evidenceSelection?.lane === 'branch'
      ? activeTab !== 'data' &&
        available.some(
          (measurement) =>
            sourceKey(measurement) ===
              sourceKey(evidenceSelection.measurement) &&
            (activeTab === ''
              ? axisKey(measurement.axis) === activeOverviewKey ||
                axisKey(measurement.axis) === CONCURRENT_DELETE_AXIS.key
              : activeOpAxis !== null &&
                axisKey(measurement.axis) === axisKey(activeOpAxis)),
        )
      : evidenceSelection?.lane === 'data'
        ? activeTab === 'data' &&
          dataRecords.includes(evidenceSelection.measurement.record)
        : false;
  const selected = shown ? evidenceSelection : null;
  useEffect(() => {
    if (evidenceSelection && !selected) dismissEvidence();
  }, [dismissEvidence, evidenceSelection, selected]);

  const overviewLegend = useMemo(
    () => collectLegendEntries([...overviewPanels, fig4Data]),
    [overviewPanels, fig4Data],
  );
  const opPanels = useMemo(
    () =>
      opAxisMetas
        .filter((meta) => meta.kind === 'single-client')
        .map((meta) => panelByKey.get(meta.key))
        .filter(
          (panel): panel is NonNullable<typeof panel> => panel !== undefined,
        ),
    [opAxisMetas, panelByKey],
  );
  const opLegend = useMemo(
    () =>
      collectLegendEntries(
        activeTab === 'delete' ? [...opPanels, fig4Data] : opPanels,
      ),
    [activeTab, opPanels, fig4Data],
  );
  const opOmittedStorage = useMemo(
    () =>
      opPanels.reduce((sum, panel) => sum + panel.omittedUnmeasuredStorage, 0),
    [opPanels],
  );
  const overviewOmittedStorage = useMemo(
    () =>
      overviewPanels.reduce(
        (sum, panel) => sum + panel.omittedUnmeasuredStorage,
        0,
      ),
    [overviewPanels],
  );

  const emptyMessage = !hostRecords.length
    ? 'No branch-operation records are published for this host configuration.'
    : !matchingRecords.length
      ? 'No branch-operation records match the search and filters.'
      : simulation
        ? 'No simulation-enabled branch-operation records are published for this host configuration.'
        : 'No native-only branch-operation records are published for this host configuration.';

  const activeTabId = `micro-tab-${activeTab || 'overview'}`;

  return (
    <section
      className="suite-view microbench"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <div className="micro-table-tools">
        <div className="micro-intro-copy">
          <p className="table-caption">
            Each cell shows {statistic} latency and signed median storage
            overhead from one run. Select a cell for evidence and raw JSON.
          </p>
          <p className="micro-source">
            Source: verified branch-operation records from the pinned
            BranchBench2 engine ·{' '}
            <a className="micro-inline-link" href="#methodology">
              Measurement rules
            </a>
          </p>
        </div>
        <div className="micro-table-actions">
          <div className="micro-statistic">
            <span id="micro-statistic-label">Latency</span>
            <Modes
              label="Latency statistic"
              variant="segmented"
              options={Object.entries(STATISTICS) as [Statistic, string][]}
              value={statistic}
              onChange={(next) =>
                dispatch({ type: 'microView', patch: { statistic: next } })
              }
            />
          </div>
          {activeTab !== 'data' && (
            <SimulationCheckbox
              checked={simulation}
              onChange={(next) => {
                setHoverValue(null);
                setHoverParallel(null);
                dispatch({ type: 'microView', patch: { simulation: next } });
              }}
            />
          )}
          {(hostRecords.length > 0 || hostHasDataOps) && <BoardControls />}
        </div>
      </div>

      {(hostRecords.length > 0 || hostHasDataOps) && (
        <OperationTabBar tabs={tabs} active={activeTab} onSelect={selectTab} />
      )}

      <div
        className="micro-stage"
        key={activeTab || 'overview'}
        role="tabpanel"
        aria-labelledby={activeTabId}
      >
        {activeTab === 'data' ? (
          <DataOperations
            records={dataRecords}
            statistic={statistic}
            selected={selected?.lane === 'data' ? selected.measurement : null}
            onOpen={(measurement, opener) =>
              openEvidence({ lane: 'data', measurement }, opener)
            }
          />
        ) : !available.length ? (
          <div className="micro-empty" role="status">
            <strong>
              {otherModeExists
                ? simulation
                  ? 'No simulation records for this host.'
                  : 'No native-only records for this host.'
                : 'No verified engine results.'}
            </strong>
            <span>{emptyMessage}</span>
            {otherModeExists ? (
              <button
                type="button"
                className="link"
                onClick={() =>
                  dispatch({
                    type: 'microView',
                    patch: { simulation: !simulation },
                  })
                }
              >
                {simulation
                  ? 'Switch to native-only runs'
                  : 'Enable simulation'}
              </button>
            ) : (
              bootstrap.phase === 'local' && (
                <a className="link" href="run.html#microbench">
                  Run the microbenchmark
                </a>
              )
            )}
          </div>
        ) : activeTab === '' ? (
          <div className="micro-overview" id="micro-overview">
            <div className="micro-sheet-head">
              <div>
                <h2>Key sweeps</h2>
                <p className="micro-op-desc">
                  Median latency against signed immediate storage overhead
                  across six primary sweeps. Select a plot to inspect its
                  measurements below.
                </p>
              </div>
              <SeriesLegend
                entries={overviewLegend}
                showSizeKey={overviewLegend.length > 0}
                medianNote={statistic === 'mean'}
              />
            </div>
            <div
              className="micro-plate-grid is-overview"
              id="micro-tradeoff-grid"
            >
              {overviewPanels.map((panel) => {
                const isSelected = panel.meta.key === activeOverviewKey;
                const pick = () => {
                  setHoverValue(null);
                  dispatch({
                    type: 'microView',
                    patch: { condition: panel.meta.key },
                  });
                };
                return (
                  <figure
                    key={panel.meta.key}
                    className={clsx('micro-plate', isSelected && 'is-active')}
                  >
                    <button
                      type="button"
                      className="micro-plate-btn"
                      aria-pressed={isSelected}
                      onClick={pick}
                    >
                      <span className="micro-plate-op">{panel.meta.verb}</span>
                      <span className="micro-plate-title">
                        {panel.meta.titleLabel}
                      </span>
                    </button>
                    <div className="micro-plate-plot" onClick={pick}>
                      <LatencyStoragePlot
                        data={panel}
                        sharedLatencyValues={sharedLatencyValues}
                        compact
                        hoverValue={isSelected ? hoverValue : null}
                        onHoverValue={isSelected ? setHoverValue : undefined}
                      />
                    </div>
                  </figure>
                );
              })}
            </div>
            {overviewOmittedStorage > 0 && (
              <p className="micro-fig-note">
                Omitted {count(overviewOmittedStorage, 'point')} where storage
                was not measured.
              </p>
            )}
            {activeOverviewPanel && (
              <section
                className="micro-sweep-section"
                key={activeOverviewPanel.meta.key}
              >
                <div className="micro-sweep-bar">
                  <p className="micro-sweep-label">
                    <strong>{activeOverviewPanel.meta.verb}</strong>
                    <span> · {activeOverviewPanel.meta.titleLabel}</span>
                  </p>
                  <button
                    type="button"
                    className="micro-inline-btn"
                    onClick={() =>
                      dispatch({
                        type: 'microView',
                        patch: {
                          operation: activeOverviewPanel.meta.verb,
                          condition: activeOverviewPanel.meta.name,
                        },
                      })
                    }
                  >
                    All{' '}
                    {count(
                      operationAxesMeta(activeOverviewPanel.meta.verb).length,
                      'condition',
                    )}{' '}
                    for {activeOverviewPanel.meta.verb}
                  </button>
                </div>
                <SweepHeatmap
                  axis={activeOverviewPanel.axis}
                  measurements={available}
                  columns={columns}
                  statistic={statistic}
                  selected={
                    selected?.lane === 'branch' ? selected.measurement : null
                  }
                  showOperationInHead
                  hoverValue={hoverValue}
                  onHoverValue={setHoverValue}
                  onOpen={(measurement, opener) =>
                    openEvidence({ lane: 'branch', measurement }, opener)
                  }
                  scrollKey={`overview-${activeOverviewPanel.meta.key}`}
                />
                <HeatmapKey sharedProtocol={sharedProtocol} />
              </section>
            )}

            <section
              className="micro-concurrent-band"
              id="micro-concurrent-delete"
              aria-labelledby="micro-concurrent-title"
            >
              <div className="micro-sheet-head">
                <div>
                  <h2 id="micro-concurrent-title">
                    Concurrent branch deletion
                  </h2>
                  <p className="micro-op-desc">
                    Median batch wall-clock elapsed time against <em>k</em>{' '}
                    branches deleted at once, one client per branch (
                    <code>W = 1</code>, 100 rows and one commit per branch).
                  </p>
                </div>
                <button
                  type="button"
                  className="micro-inline-btn"
                  onClick={() =>
                    dispatch({
                      type: 'microView',
                      patch: { operation: 'delete', condition: 'parallel' },
                    })
                  }
                >
                  Open delete sheet
                </button>
              </div>
              <div
                className={clsx(
                  'micro-concurrent-layout',
                  columns.length <= 3 && 'is-split',
                )}
              >
                <div className="micro-concurrent-plot">
                  <ConcurrentDeletePlot
                    data={fig4Data}
                    hoverValue={hoverParallel}
                    onHoverValue={setHoverParallel}
                  />
                </div>
                <div className="micro-concurrent-table">
                  <SweepHeatmap
                    axis={parallelAxis}
                    measurements={available}
                    columns={columns}
                    statistic={statistic}
                    selected={
                      selected?.lane === 'branch' ? selected.measurement : null
                    }
                    hoverValue={hoverParallel}
                    onHoverValue={setHoverParallel}
                    onOpen={(measurement, opener) =>
                      openEvidence({ lane: 'branch', measurement }, opener)
                    }
                    scrollKey="overview-parallel"
                  />
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div className="micro-op-sheet" id={`micro-sheet-${activeTab}`}>
            <div className="micro-sheet-head">
              <div>
                <h2>{activeTab}</h2>
                <p className="micro-op-desc">
                  {OPERATION_DESCRIPTIONS[activeTab]}
                </p>
              </div>
              <SeriesLegend
                entries={opLegend}
                showSizeKey={opPanels.some((p) => p.series.length > 0)}
                medianNote={statistic === 'mean'}
              />
            </div>

            <div
              className={clsx(
                'micro-plate-grid',
                `is-cols-${opAxisMetas.length}`,
              )}
            >
              {opAxisMetas.map((meta) => {
                const isSelected = activeOpMeta?.key === meta.key;
                const isParallel = meta.kind === 'concurrent';
                const pick = () => {
                  setHoverValue(null);
                  dispatch({
                    type: 'microView',
                    patch: { condition: meta.name },
                  });
                };
                const panel = isParallel ? null : panelByKey.get(meta.key);
                return (
                  <figure
                    key={meta.key}
                    className={clsx(
                      'micro-plate',
                      isSelected && 'is-active',
                      isParallel && 'is-batch',
                    )}
                  >
                    <button
                      type="button"
                      className="micro-plate-btn"
                      aria-pressed={isSelected}
                      onClick={pick}
                    >
                      <span className="micro-plate-title">
                        {meta.titleLabel}
                      </span>
                      {isParallel && (
                        <span className="micro-plate-sub">
                          Batch wall-clock
                        </span>
                      )}
                    </button>
                    <div className="micro-plate-plot" onClick={pick}>
                      {isParallel ? (
                        <ConcurrentDeletePlot
                          data={fig4Data}
                          compact
                          hoverValue={isSelected ? hoverValue : null}
                          onHoverValue={isSelected ? setHoverValue : undefined}
                        />
                      ) : panel ? (
                        <LatencyStoragePlot
                          data={panel}
                          sharedLatencyValues={sharedLatencyValues}
                          compact={opAxisMetas.length >= 3}
                          hoverValue={isSelected ? hoverValue : null}
                          onHoverValue={isSelected ? setHoverValue : undefined}
                        />
                      ) : null}
                    </div>
                  </figure>
                );
              })}
            </div>
            {opOmittedStorage > 0 && (
              <p className="micro-fig-note">
                Omitted {count(opOmittedStorage, 'point')} where storage was not
                measured.
              </p>
            )}

            {activeOpAxis && (
              <section
                className="micro-sweep-section"
                key={axisKey(activeOpAxis)}
              >
                <SweepHeatmap
                  axis={activeOpAxis}
                  measurements={available}
                  columns={columns}
                  statistic={statistic}
                  selected={
                    selected?.lane === 'branch' ? selected.measurement : null
                  }
                  hoverValue={hoverValue}
                  onHoverValue={setHoverValue}
                  onOpen={(measurement, opener) =>
                    openEvidence({ lane: 'branch', measurement }, opener)
                  }
                  scrollKey={`op-${axisKey(activeOpAxis)}`}
                />
                <HeatmapKey sharedProtocol={sharedProtocol} />
              </section>
            )}
          </div>
        )}
      </div>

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

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { BoardControls } from '../../app/board-controls';
import { useApp } from '../../app/context';
import { DetailTable } from '../../components/detail-table';
import { Icon } from '../../components/icon';
import { Ramp } from '../../components/marks';
import { MetaGrid } from '../../components/meta';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import type { PublishedRecord } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { heatColumn } from '../../domain/heat';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { Disclosure } from '../macrobench/attempt';
import type { VerbPoint, VerbRecord } from '../macrobench/types';
import {
  cellKey,
  columnsFor,
  measurementsFor,
  sourceKey,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import {
  BRANCH_OPERATIONS,
  DESCRIPTION,
  type BranchOperation,
} from './operations';

export { MicroMethodology } from './methodology';

const number = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 3,
});
const bytesNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});

const modeLabel = (nativeOnly: boolean) =>
  nativeOnly ? 'Native only' : 'Simulation enabled';

const latency = (seconds: number | undefined) => {
  if (seconds === undefined) return null;
  return seconds < 1
    ? { value: number.format(seconds * 1000), unit: 'ms' }
    : { value: number.format(seconds), unit: 's' };
};

const latencyText = (seconds: number | undefined) => {
  const formatted = latency(seconds);
  return formatted ? `${formatted.value} ${formatted.unit}` : 'Not recorded';
};

const storageText = (bytes: number | undefined) =>
  bytes === undefined ? 'Not recorded' : `${bytesNumber.format(bytes)} B`;

const conditionValue = (axis: VerbAxis, value: number) =>
  axis.name === 'scale' ? `R = ${number.format(value)}` : number.format(value);

const conditionText = (measurement: Measurement) =>
  `${measurement.axis.label}: ${conditionValue(measurement.axis, measurement.value)}`;

const cellId = (measurement: Measurement) =>
  `micro-cell-${encodeURIComponent(sourceKey(measurement))}`;

const pointKind = (point: VerbPoint) =>
  point.status === 'unsupported' ? 'unsupported' : 'failed';

function useMicroEvidence() {
  const [selection, setSelection] = useState<Measurement | null>(null);
  const focus = useRef<'title' | 'source' | null>(null);
  const source = useRef<string | null>(null);
  const open = (measurement: Measurement, opener: HTMLButtonElement) => {
    source.current = opener.id;
    focus.current = 'title';
    setSelection(measurement);
  };
  const close = useCallback(() => {
    focus.current = 'source';
    setSelection(null);
  }, []);
  const dismiss = useCallback(() => {
    focus.current = null;
    setSelection(null);
  }, []);
  useLayoutEffect(() => {
    const target = focus.current;
    focus.current = null;
    if (target === 'title')
      document
        .getElementById('micro-evidence-title')
        ?.focus({ preventScroll: true });
    if (target === 'source' && source.current)
      document.getElementById(source.current)?.focus({ preventScroll: true });
  }, [selection]);
  useEffect(() => {
    document.body.classList.toggle('has-ev', selection !== null);
    if (!selection) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open]'))
        close();
    };
    addEventListener('keydown', escape);
    return () => {
      removeEventListener('keydown', escape);
      document.body.classList.remove('has-ev');
    };
  }, [selection, close]);
  return { selection, open, close, dismiss };
}

function TimedRuns({ point }: { point: VerbPoint }) {
  if (!point.reps?.length) return null;
  return (
    <Disclosure title={`Timed runs (${point.reps.length})`}>
      <DetailTable
        label="Timed runs"
        className="micro-repetitions"
        head={['Run', 'Status', 'Latency', 'Storage overhead']}
      >
        {point.reps.map((rep, index) => (
          <tr key={index}>
            <th scope="row">{index + 1}</th>
            <td>{rep.status ?? 'Not recorded'}</td>
            <td>{latencyText(rep.latency)}</td>
            <td>{storageText(rep.storage_delta)}</td>
          </tr>
        ))}
      </DetailTable>
    </Disclosure>
  );
}

function EvidencePanel({
  measurement,
  onClose,
}: {
  measurement: Measurement;
  onClose: () => void;
}) {
  const { record, point, operation } = measurement;
  const measuredLatency = latency(point.latency?.p50);
  const reason = point.unsupported ?? point.errors?.[0];
  return (
    <section
      className="pair ev micro-evidence"
      aria-labelledby="micro-evidence-title"
    >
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
              ) : (
                <StatusChip kind={pointKind(point)} />
              )}
            </span>
            <span className="r">
              {measuredLatency ? 'Median of 10 timed runs.' : reason}
            </span>
            <span className="n">
              {measuredLatency
                ? 'Median latency for this condition.'
                : 'No measured latency for this condition.'}
            </span>
          </div>
          <MetaGrid
            className="facts"
            items={[
              ['Condition', conditionText(measurement)],
              ['Median storage overhead', storageText(point.storage?.p50)],
              ['Data size', `R = ${record.scale}`],
              ['Mode', modeLabel(record.native_only)],
              ['Version', record.version],
              ['Warmup runs', record.warmup],
            ]}
          />
          <p className="ev-prov">
            Engine {record.engine_commit.slice(0, 7)}. Recorded {record.date}.
          </p>
          <div className="record-details">
            <TimedRuns point={point} />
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
    </section>
  );
}

const lookupKey = (column: SystemColumn, axis: VerbAxis, value: number) =>
  `${column.key}\u0000${axis.name}\u0000${value}`;

function MeasurementCell({
  measurement,
  heat,
  selected,
  onOpen,
}: {
  measurement: Measurement;
  heat: ReturnType<typeof heatColumn>;
  selected: boolean;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
}) {
  const { point, record, operation } = measurement;
  const measured = latency(point.latency?.p50);
  const level = heat.level(point.latency?.p50 ?? null);
  const status = point.status === 'ok' && measured ? 'ok' : pointKind(point);
  return (
    <td className={`tile ${level ? `h${level}` : status === 'ok' ? '' : 'na'}`}>
      <button
        type="button"
        id={cellId(measurement)}
        className={`micro-cell${heat.fastest === point.latency?.p50 ? ' fast' : ''}${selected ? ' sel' : ''}`}
        aria-expanded={selected || undefined}
        onClick={(event) => onOpen(measurement, event.currentTarget)}
      >
        {measured ? (
          <>
            <strong>
              {measured.value} <span>{measured.unit}</span>
            </strong>
            <small>{storageText(point.storage?.p50)}</small>
          </>
        ) : (
          <StatusChip kind={pointKind(point)} />
        )}
        <span className="sr-only">
          . {record.system}, {operation}, {conditionText(measurement)}.{' '}
          {measured ? 'Median over 10 runs.' : `Status ${pointKind(point)}.`}{' '}
          Storage overhead {storageText(point.storage?.p50)}.
        </span>
      </button>
    </td>
  );
}

function ModeTable({
  nativeOnly,
  records,
  grid,
  operation,
  selected,
  onOpen,
}: {
  nativeOnly: boolean;
  records: readonly VerbRecord[];
  grid: readonly VerbAxis[];
  operation: BranchOperation;
  selected: Measurement | null;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
}) {
  const axes = grid.filter((axis) => axis.verb === operation);
  const measurements = measurementsFor(records, grid, operation, nativeOnly);
  const columns = columnsFor(measurements);
  if (!columns.length) return null;
  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  const duplicateNames = new Set(
    columns
      .filter(
        (column) =>
          columns.filter(
            (other) => other.record.system === column.record.system,
          ).length > 1,
      )
      .map((column) => column.record.system),
  );
  return (
    <section
      className="micro-mode"
      aria-labelledby={`micro-mode-${nativeOnly}`}
    >
      <h3 id={`micro-mode-${nativeOnly}`}>{modeLabel(nativeOnly)}</h3>
      <ScrollRegion
        label={`${operation}, ${modeLabel(nativeOnly)}: median latency and storage overhead`}
        remember={{ group: `micro-${operation}`, key: String(nativeOnly) }}
      >
        <table
          className="micro-matrix"
          aria-label={`${operation}, ${modeLabel(nativeOnly)}`}
        >
          <thead>
            <tr>
              <th scope="col">Condition</th>
              {columns.map(({ key, record }) => (
                <th
                  scope="col"
                  key={key}
                  aria-label={`${record.system} v${record.version}${
                    duplicateNames.has(record.system)
                      ? `, ${record.machine}`
                      : ''
                  }`}
                >
                  <span>{record.system}</span>
                  <small>
                    v{record.version}
                    {duplicateNames.has(record.system)
                      ? `, ${record.machine}`
                      : ''}
                  </small>
                </th>
              ))}
            </tr>
          </thead>
          {axes.map((axis) => (
            <tbody key={axis.name} aria-label={axis.label}>
              <tr className="micro-axis-row">
                <th scope="rowgroup" colSpan={columns.length + 1}>
                  {axis.label}
                </th>
              </tr>
              {axis.values.map((value) => {
                const row = columns.map((column) =>
                  byCell.get(lookupKey(column, axis, value)),
                );
                const heat = heatColumn(
                  row.map(
                    (measurement) => measurement?.point.latency?.p50 ?? null,
                  ),
                );
                return (
                  <tr key={value}>
                    <th scope="row">{conditionValue(axis, value)}</th>
                    {row.map((measurement, index) =>
                      measurement ? (
                        <MeasurementCell
                          key={columns[index].key}
                          measurement={measurement}
                          heat={heat}
                          selected={
                            selected !== null &&
                            sourceKey(selected) === sourceKey(measurement)
                          }
                          onOpen={onOpen}
                        />
                      ) : (
                        <td key={columns[index].key} className="tile missing">
                          <span aria-label="Not recorded">—</span>
                        </td>
                      ),
                    )}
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

export function MicrobenchView() {
  const { bootstrap, state, dispatch } = useApp();
  const { operation, filters, search } = state.micro;
  const {
    selection: evidenceSelection,
    open: openEvidence,
    close: closeEvidence,
    dismiss: dismissEvidence,
  } = useMicroEvidence();
  const onHost = (record: PublishedRecord) =>
    hostKey(record, bootstrap.phase) === state.host;
  const hostRecords = bootstrap.verbs.filter(onHost);
  const tenRunRecords = hostRecords.filter((record) => record.reps === 10);
  const records = tenRunRecords.filter(
    (record) =>
      matchesFilters(record, filters) && matchesSearch(record, search),
  );
  const axes = bootstrap.verbsGrid.filter((axis) => axis.verb === operation);
  const modes = ([false, true] as const).filter(
    (nativeOnly) =>
      measurementsFor(records, bootstrap.verbsGrid, operation, nativeOnly)
        .length,
  );
  const available = modes.flatMap((nativeOnly) =>
    measurementsFor(records, bootstrap.verbsGrid, operation, nativeOnly),
  );
  const selected =
    evidenceSelection &&
    available.some(
      (measurement) => sourceKey(measurement) === sourceKey(evidenceSelection),
    )
      ? evidenceSelection
      : null;
  useEffect(() => {
    if (evidenceSelection && !selected) dismissEvidence();
  }, [dismissEvidence, evidenceSelection, selected]);
  const choose = (next: BranchOperation) => {
    dismissEvidence();
    dispatch({ type: 'operation', operation: next });
  };
  const empty = !hostRecords.length
    ? 'No branch-operation records are published for this host configuration.'
    : !tenRunRecords.length
      ? 'No record on this host uses the paper’s 10 timed runs.'
      : !records.length
        ? 'No branch-operation records match the search and filters.'
        : `No ${operation} measurements are recorded in this selection.`;
  return (
    <section
      className="suite-view microbench"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <div
        className="micro-operations"
        role="group"
        aria-label="Branch operations"
      >
        {BRANCH_OPERATIONS.map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={operation === name}
            onClick={() => choose(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="micro-operation-head">
        <div>
          <h2>{operation}</h2>
          <p>{DESCRIPTION[operation]}</p>
          {axes.length > 0 && (
            <p className="micro-conditions">
              <strong>Conditions:</strong>{' '}
              {axes.map((axis) => axis.label).join(', ')}.
            </p>
          )}
        </div>
        <a className="link" href="#methodology">
          Methodology
        </a>
      </div>
      <div className="micro-table-tools">
        <div>
          <p className="table-caption">
            Each cell shows median latency. Its second line shows median storage
            overhead. Both use 10 timed runs.
          </p>
          <p className="micro-source">
            Source: verified <code>microbench.verbs</code> records from the
            pinned BranchBench2 engine.
          </p>
        </div>
        {hostRecords.length > 0 && <BoardControls />}
      </div>
      {modes.map((nativeOnly) => (
        <ModeTable
          key={String(nativeOnly)}
          nativeOnly={nativeOnly}
          records={records}
          grid={bootstrap.verbsGrid}
          operation={operation}
          selected={selected}
          onOpen={openEvidence}
        />
      ))}
      {!modes.length && (
        <p className="micro-empty" role="status">
          {empty}
        </p>
      )}
      {modes.length > 0 && (
        <div className="key" aria-label="Key">
          <p>
            <Ramp /> Five color steps per condition. Darker cells are faster.
          </p>
          <p>
            <span className="na-chip" aria-hidden="true" /> Unsupported or
            failed
          </p>
          <p>— Not recorded</p>
        </div>
      )}
      {selected && (
        <EvidencePanel measurement={selected} onClose={closeEvidence} />
      )}
    </section>
  );
}

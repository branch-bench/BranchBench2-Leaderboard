import { Heatmap } from '../../components/heatmap';
import { Ramp } from '../../components/marks';
import { OutcomeMark, OutcomeStatus } from '../../components/status';
import type { RecordedHeatCell } from '../../domain/heat';
import { STATUS_LABELS } from '../../domain/status';
import { conditionText, samplingText } from './branch-text';
import { latencyParts, storageText } from './format';
import { MatrixCell, SystemHead } from './matrix-cell';
import {
  branchLatency,
  branchStorageMedian,
  pointKind,
  sourceKey,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import { axisNote, paperAxisMeta } from './operations';
import { statisticOf, type Statistic } from './stats';
import { sweepColumnHeads, sweepRows } from './sweep-model';

const cellId = (scrollKey: string, measurement: Measurement) =>
  `micro-cell-${scrollKey}-${encodeURIComponent(sourceKey(measurement))}`;

/** What one cell prints: the latency over the storage overhead, or the state of a condition without a latency. */
export function MeasurementReading({
  cell,
  statistic,
}: {
  cell: RecordedHeatCell<Measurement>;
  statistic: Statistic;
}) {
  const measurement = cell.subject,
    { point, record, operation } = measurement;
  // A point without a successful timed run has an empty summary, so it has neither a latency nor a count.
  const summary = branchLatency(point),
    measured = latencyParts(statisticOf(summary, statistic)),
    timed = summary.count > 0,
    storageMedian = branchStorageMedian(record, point),
    kind = pointKind(point);
  return (
    <>
      {measured ? (
        <>
          <strong
            key={`${measured.value}${measured.unit}`}
            className="micro-val-fade"
          >
            {measured.value} <span>{measured.unit}</span>
          </strong>
          <small
            className={
              storageMedian === null || storageMedian === 0
                ? 'is-quiet'
                : undefined
            }
          >
            {storageText(storageMedian)}
          </small>
        </>
      ) : timed ? (
        <small key={`no-${statistic}`} className="is-quiet micro-val-fade">
          No {statistic} recorded
        </small>
      ) : (
        <OutcomeStatus kind={kind} />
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
    </>
  );
}

/** Focused 4-to-9-row sweep heatmap for one (operation, condition) axis. */
export function SweepHeatmap({
  axis,
  measurements,
  columns,
  scaleColumns = columns,
  statistic,
  selected,
  showOperationInHead = false,
  showNote = true,
  hoverValue = null,
  onHoverValue,
  onOpen,
  scrollKey,
}: {
  axis: VerbAxis;
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  scaleColumns?: readonly SystemColumn[];
  statistic: Statistic;
  selected: Measurement | null;
  showOperationInHead?: boolean;
  showNote?: boolean;
  hoverValue?: number | null;
  onHoverValue?: (value: number | null) => void;
  onOpen: (measurement: Measurement, opener: HTMLButtonElement) => void;
  scrollKey: string;
}) {
  if (!columns.length) return null;
  const titleLabel = paperAxisMeta(axis)?.titleLabel ?? axis.label;
  return (
    <div className="micro-sweep-wrap">
      <Heatmap
        variant="matrix"
        regionLabel={`${axis.verb} ${titleLabel}: ${statistic} latency and storage overhead`}
        remember={{ group: 'micro-sweep', key: scrollKey }}
        aria-label={`Branching operation costs: ${axis.verb}, ${titleLabel}`}
        widths={{ head: 11, column: columns.length <= 3 ? 11 : 9.5 }}
        corner={
          showOperationInHead ? `${axis.verb} · ${titleLabel}` : titleLabel
        }
        columns={sweepColumnHeads(columns).map(
          ({ key, system, meta, label }) => ({
            key,
            label,
            head: <SystemHead system={system}>{meta}</SystemHead>,
          }),
        )}
        groups={[
          {
            key: 'sweep',
            label: `${axis.verb} ${titleLabel}`,
            rows: sweepRows(
              axis,
              measurements,
              columns,
              statistic,
              scaleColumns,
            ),
          },
        ]}
        isSelected={(measurement) =>
          selected !== null && sourceKey(selected) === sourceKey(measurement)
        }
        highlight={hoverValue === null ? null : String(hoverValue)}
        onHighlight={
          onHoverValue &&
          ((key) => onHoverValue(key === null ? null : Number(key)))
        }
        renderCell={(cell, open) => (
          <MatrixCell
            id={cellId(scrollKey, cell.subject)}
            fastest={cell.kind === 'value' && cell.fastest}
            selected={open}
            onOpen={(opener) => onOpen(cell.subject, opener)}
          >
            <MeasurementReading cell={cell} statistic={statistic} />
          </MatrixCell>
        )}
      />
      {showNote && axisNote(axis) && (
        <p className="micro-sweep-note">{axisNote(axis)}</p>
      )}
    </div>
  );
}

/** The key under a sweep heatmap: the color ramp, the shared protocol and the two marks without a latency. */
export function HeatmapKey({
  sharedProtocol,
}: {
  sharedProtocol: string | null;
}) {
  return (
    <div className="key micro-key" aria-label="Key">
      <p>
        <Ramp /> Darker is faster within each row and protocol.
      </p>
      {sharedProtocol && <p>{sharedProtocol}</p>}
      <p>
        <span className="na-chip" aria-hidden="true" />
        <OutcomeMark /> Unsupported, failed, or timed out
      </p>
      <p>— Not recorded</p>
      <p>
        <a className="micro-inline-link" href="#methodology">
          Measurement rules
        </a>
      </p>
    </div>
  );
}

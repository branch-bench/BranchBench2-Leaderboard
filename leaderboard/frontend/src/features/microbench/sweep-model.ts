import { branchModeLabel, shortVersion } from '../../domain/format';
import {
  heatByGroup,
  valueCell,
  type HeatCell,
  type HeatColumn,
  type HeatmapRow,
} from '../../domain/heat';
import { conditionValue, count } from './format';
import {
  branchLatency,
  branchProtocolKey,
  measurementLookup,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import { statisticOf, type Statistic } from './stats';

const protocolText = (record: SystemColumn['record']) =>
  `${count(record.reps, 'timed repetition')} after ${count(record.warmup, 'warm-up')}`;

/** Shared protocol summary when every visible column ran the same timed/warm-up counts. */
export function sharedProtocolSummary(
  columns: readonly SystemColumn[],
): string | null {
  if (!columns.length) return null;
  const first = columns[0]!.record;
  const same = columns.every(
    ({ record }) =>
      record.reps === first.reps && record.warmup === first.warmup,
  );
  return same ? protocolText(first) : null;
}

/** What the head of one system column says. */
export interface SweepColumnHead {
  readonly key: string;
  readonly system: string;
  /** The version, then the machine when the system has several columns, then the runs when protocols differ. */
  readonly meta: string;
  /** The column's full name: system, version, execution mode, machine and protocol. */
  readonly label: string;
}

export function sweepColumnHeads(
  columns: readonly SystemColumn[],
): readonly SweepColumnHead[] {
  const sharedProtocol = sharedProtocolSummary(columns);
  return columns.map(({ key, record }) => {
    const sameSystemVersion = columns.filter(
      (other) =>
        other.record.system === record.system &&
        other.record.version === record.version,
    );
    const showMachine =
      new Set(sameSystemVersion.map((other) => other.record.machine)).size > 1;
    return {
      key,
      system: record.system,
      meta: [
        record.version ? `v${shortVersion(record.version)}` : null,
        showMachine ? record.machine : null,
        sharedProtocol === null ? count(record.reps, 'run') : null,
      ]
        .filter(Boolean)
        .join(' · '),
      label: `${record.system} v${record.version}, ${branchModeLabel(record.native_only)}${showMachine ? `, ${record.machine}` : ''}, ${protocolText(record)}`,
    };
  });
}

/**
 * One cell of a sweep. A point without a successful timed run has no value on the scale. A timed point without the
 * chosen statistic keeps a plain tile.
 */
function sweepCell(
  measurement: Measurement,
  value: number | null,
  heat: HeatColumn,
): HeatCell<Measurement> {
  const cell = valueCell(measurement, value, heat);
  return cell.level !== undefined || branchLatency(measurement.point).count > 0
    ? cell
    : { kind: 'na', subject: measurement };
}

/**
 * The rows of one sweep: a row per condition value and a cell per column. Each row has its own heat scale for each
 * execution mode and repetition protocol, so only comparable runs share a scale.
 */
export function sweepRows(
  axis: VerbAxis,
  measurements: readonly Measurement[],
  columns: readonly SystemColumn[],
  statistic: Statistic,
): readonly HeatmapRow<Measurement>[] {
  const lookup = measurementLookup(measurements),
    protocols = columns.map((column) => branchProtocolKey(column.record));
  return axis.values.map((value) => {
    const row = columns.map((column) => lookup(column, axis, value)),
      // The latency of a point without a successful timed run is empty, so its value is null.
      values = row.map((measurement) =>
        measurement
          ? statisticOf(branchLatency(measurement.point), statistic)
          : null,
      ),
      heat = heatByGroup(values, protocols);
    return {
      key: String(value),
      head: conditionValue(axis, value),
      cells: row.map((measurement, index) =>
        measurement
          ? sweepCell(
              measurement,
              values[index] ?? null,
              heat.get(protocols[index]!)!,
            )
          : { kind: 'missing' },
      ),
    };
  });
}

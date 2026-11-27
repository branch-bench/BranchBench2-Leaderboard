import type { Bootstrap } from '../../data/types';
import type { VerbPoint, VerbRecord } from '../macrobench/types';
import { isBranchOperation, type BranchOperation } from './operations';
import { latencySummary, type LatencySummary } from './stats';

export type VerbAxis = Bootstrap['verbsGrid'][number];

export interface Measurement {
  readonly record: VerbRecord;
  readonly point: VerbPoint;
  readonly operation: BranchOperation;
  readonly axis: VerbAxis;
  readonly value: number;
}

const POINT_ID = /^([a-z_]+):([a-z_]+)=(-?(?:\d+(?:\.\d+)?|\.\d+))$/;

export const configurationKey = (record: VerbRecord) =>
  [
    record.system,
    String(record.native_only),
    record.machine,
    record.version,
    record.execution_profile,
    record.engine_commit,
    record.commit,
    record.reps,
    record.warmup,
  ].join('\u0000');

export const cellKey = (measurement: Measurement) =>
  `${configurationKey(measurement.record)}\u0000${measurement.operation}\u0000${measurement.axis.name}\u0000${measurement.value}`;

/**
 * The latency of a condition from its successful timed repetitions. A record lists only timed repetitions, and a
 * concurrent-delete batch is one repetition: its latency is the batch's, not one per deleted branch.
 */
export const branchLatency = (point: VerbPoint): LatencySummary =>
  latencySummary(
    point.reps
      ? point.reps
          .filter((rep) => rep.status === 'OK' && rep.latency !== undefined)
          .map((rep) => rep.latency!)
      : null,
    point.latency ?? {},
  );

/** Timed repetitions that did not succeed. */
export const failedRuns = (point: VerbPoint) =>
  point.failed ??
  point.reps?.filter((rep) => rep.status !== undefined && rep.status !== 'OK')
    .length ??
  0;

export const sourceKey = (measurement: Measurement) =>
  `${measurement.record.source}\u0000${measurement.point.id}`;

const newer = (left: Measurement, right: Measurement) =>
  (left.record.started ?? left.record.date ?? left.record.run_id).localeCompare(
    right.record.started ?? right.record.date ?? right.record.run_id,
  );

/** Engine points for the paper's eight operations. Records with different sampling stay in separate columns. */
export function measurementsFor(
  records: readonly VerbRecord[],
  grid: readonly VerbAxis[],
): readonly Measurement[] {
  const axes = new Map(
    grid
      .filter((axis) => isBranchOperation(axis.verb))
      .map((axis) => [`${axis.verb}\u0000${axis.name}`, axis]),
  );
  const latest = new Map<string, Measurement>();
  for (const record of records) {
    for (const point of record.points) {
      const match = POINT_ID.exec(point.id);
      if (!match || !isBranchOperation(match[1])) continue;
      const operation: BranchOperation = match[1];
      if (point.verb && point.verb !== operation) continue;
      const axis = axes.get(`${operation}\u0000${match[2]}`);
      const value = Number(match[3]);
      if (!axis || !Number.isFinite(value) || !axis.values.includes(value))
        continue;
      const measurement = { record, point, operation, axis, value };
      const key = cellKey(measurement);
      const previous = latest.get(key);
      if (!previous || newer(previous, measurement) <= 0)
        latest.set(key, measurement);
    }
  }
  return [...latest.values()];
}

export interface SystemColumn {
  readonly key: string;
  readonly record: VerbRecord;
}

export function columnsFor(
  measurements: readonly Measurement[],
): readonly SystemColumn[] {
  const columns = new Map<string, VerbRecord>();
  for (const measurement of measurements)
    columns.set(configurationKey(measurement.record), measurement.record);
  return [...columns.entries()]
    .map(([key, record]) => ({ key, record }))
    .sort(
      (left, right) =>
        left.record.system.localeCompare(right.record.system) ||
        Number(left.record.native_only) - Number(right.record.native_only) ||
        left.record.machine.localeCompare(right.record.machine),
    );
}

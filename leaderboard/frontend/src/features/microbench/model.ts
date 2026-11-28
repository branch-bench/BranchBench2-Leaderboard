import type { Bootstrap } from '../../data/types';
import type { VerbPoint, VerbRecord } from '../macrobench/types';
import {
  isBranchOperation,
  isPaperBranchAxis,
  isStorageScope,
  type BranchOperation,
  type StorageScope,
} from './operations';
import { latencySummary, type LatencySummary } from './stats';

export type VerbAxis = Bootstrap['verbsGrid'][number];

export interface Measurement {
  readonly record: VerbRecord;
  readonly point: VerbPoint;
  readonly operation: BranchOperation;
  readonly axis: VerbAxis;
  readonly value: number;
}

type VerbRecordWithStorage = VerbRecord & {
  readonly setup_storage_bytes?: number | null;
  readonly storage_scope?: string | null;
};

type VerbStorageWithScope = NonNullable<VerbPoint['storage']> & {
  readonly scope?: string | null;
};

const POINT_ID = /^([a-z_]+):([a-z_]+)=(-?(?:\d+(?:\.\d+)?|\.\d+))$/;

/** Filter an engine grid down to the exact 21 paper branch axes (excluding `delete:live` and `control`). */
export const paperAxes = <
  T extends { readonly verb: string; readonly name: string },
>(
  grid: readonly T[],
): readonly T[] => grid.filter((axis) => isPaperBranchAxis(axis));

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
 * concurrent-delete batch is one repetition: its latency is the batch's wall-clock time, never per-client `per_delete`.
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

/**
 * Whether a verbs record has valid storage measurement instrumentation.
 * When `setup_storage_bytes` is present, storage counts as measured strictly when `setup_storage_bytes > 0`.
 * Values `0` or `null` always indicate unmeasured storage ("Not measured", never "0 B").
 * Legacy records/fixtures where `setup_storage_bytes === undefined` fall back to checking `point.storage?.p50`.
 */
export function branchRecordMeasuresStorage(record: VerbRecord): boolean {
  const setupBytes = (record as VerbRecordWithStorage).setup_storage_bytes;
  if (setupBytes === undefined) return true;
  return setupBytes !== null && Number.isFinite(setupBytes) && setupBytes > 0;
}

/**
 * Signed median immediate storage overhead in bytes, or null when unmeasured.
 * Uses only immediate `point.storage`, never `point.deferred`.
 */
export function branchStorageMedian(
  record: VerbRecord,
  point: VerbPoint,
): number | null {
  if (!branchRecordMeasuresStorage(record)) return null;
  const p50 = point.storage?.p50;
  return typeof p50 === 'number' && Number.isFinite(p50) ? p50 : null;
}

/** Storage scope for a verbs measurement (`database`, `server`, or `project`). */
export function branchStorageScope(
  record: VerbRecord,
  point: VerbPoint,
): StorageScope {
  const pointScope = (point.storage as VerbStorageWithScope | undefined)?.scope;
  if (isStorageScope(pointScope)) return pointScope;
  const recordScope = (record as VerbRecordWithStorage).storage_scope;
  if (isStorageScope(recordScope)) return recordScope;
  return 'database';
}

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

/**
 * Measurements for the paper's 21 branch axes (20 single-client pairs plus Figure 4's `delete:parallel`).
 * Non-paper engine points (`delete:live`, `control`) are excluded unconditionally.
 * Records with different execution modes or sampling stay in separate columns.
 */
export function measurementsFor(
  records: readonly VerbRecord[],
  grid: readonly VerbAxis[],
): readonly Measurement[] {
  const axes = new Map(
    paperAxes(grid).map((axis) => [`${axis.verb}\u0000${axis.name}`, axis]),
  );
  const latest = new Map<string, Measurement>();
  for (const record of records) {
    for (const point of record.points) {
      const match = POINT_ID.exec(point.id);
      if (!match || !isBranchOperation(match[1])) continue;
      const operation: BranchOperation = match[1];
      const axisName = match[2];
      if (!isPaperBranchAxis({ verb: operation, name: axisName })) continue;
      if (point.verb && point.verb !== operation) continue;
      const axis = axes.get(`${operation}\u0000${axisName}`);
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

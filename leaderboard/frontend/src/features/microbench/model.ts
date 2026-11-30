import type { Bootstrap } from '../../data/types';
import { compareVersions } from '../../domain/format';
import type {
  VerbPoint,
  VerbRecord,
  VerbRepetition,
} from '../macrobench/types';
import {
  axisKey,
  isBranchOperation,
  isPaperBranchAxis,
  isStorageScope,
  paperAxisMetaByKey,
  type BranchOperation,
  type StorageScope,
} from './operations';
import { conditionValue } from './format';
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

type VerbRepetitionWithTimed = VerbRepetition & {
  readonly timed?: boolean;
};

const EMPTY_LATENCY: LatencySummary = {
  samples: [],
  count: 0,
  median: null,
  mean: null,
};

/** Whether a branch-operation point succeeded with zero failed timed repetitions. */
export const isOkBranchPoint = (point: VerbPoint): boolean =>
  point.status === 'ok' && (point.failed ?? 0) === 0;

/** Whether a recorded repetition is timed (excludes explicit `timed: false` warm-ups). */
export const isTimedRep = (rep: VerbRepetition): boolean =>
  (rep as VerbRepetitionWithTimed).timed !== false;

/** The unsuccessful state a branch-operation point shows when it has no latency. */
export const pointKind = (point: VerbPoint) =>
  point.status === 'unsupported'
    ? 'unsupported'
    : point.status === 'timed_out'
      ? 'timed_out'
      : 'failed';

/** Grouping key for per-row branch heatmap scales: execution mode plus repetition/warm-up protocol. */
export const branchProtocolKey = (
  record: Pick<VerbRecord, 'native_only' | 'reps' | 'warmup'>,
): string =>
  `${record.native_only ? 'native' : 'sim'}\u0000${record.reps}\u0000${record.warmup}`;

const POINT_ID = /^([a-z_]+):([a-z_]+)=(-?(?:\d+(?:\.\d+)?|\.\d+))$/;

/** Filter an engine grid down to the exact 21 paper branch axes (excluding `delete:live` and `control`). */
export const paperAxes = <
  T extends { readonly verb: string; readonly name: string },
>(
  grid: readonly T[],
): readonly T[] => grid.filter((axis) => isPaperBranchAxis(axis));

/** Resolve a canonical axis from the engine grid, or construct its definition when absent. */
export function resolvePaperAxis(
  key: string,
  grid: readonly VerbAxis[],
): VerbAxis | null {
  const meta = paperAxisMetaByKey(key);
  if (!meta) return null;
  const match = grid.find((axis) => axisKey(axis) === key);
  if (match) return match;
  return {
    verb: meta.verb,
    name: meta.name,
    label: meta.defaultLabel,
    values: meta.defaultValues,
  };
}

export interface AxisFilterOption {
  readonly name: string;
  readonly label: string;
}

/** Distinct condition axes available for the selected operation (or across all operations). */
export function axisFilterOptions(
  grid: readonly VerbAxis[],
  operation: BranchOperation | 'all',
): readonly AxisFilterOption[] {
  const matching = paperAxes(grid).filter(
    (axis) => operation === 'all' || axis.verb === operation,
  );
  if (operation !== 'all')
    return matching.map((axis) => ({ name: axis.name, label: axis.label }));
  const seen = new Map<string, string>();
  for (const axis of matching) {
    if (!seen.has(axis.name)) {
      seen.set(axis.name, axis.name === 'rows' ? 'rows changed' : axis.label);
    }
  }
  return [...seen.entries()].map(([name, label]) => ({ name, label }));
}

/** Filter paper branch axes by operation and condition axis name. */
export function filterGridAxes(
  grid: readonly VerbAxis[],
  operation: BranchOperation | 'all',
  axisName: string | 'all',
): readonly VerbAxis[] {
  return paperAxes(grid).filter(
    (axis) =>
      (operation === 'all' || axis.verb === operation) &&
      (axisName === 'all' || axis.name === axisName),
  );
}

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
 * The latency of a condition from its successful timed repetitions. Non-ok points, points with
 * failed repetitions, untimed warm-ups (`timed: false`), and failed reps are excluded. A
 * concurrent-delete batch is one repetition: its latency is the batch's wall-clock time, never
 * per-client `per_delete`.
 */
export const branchLatency = (point: VerbPoint): LatencySummary => {
  if (!isOkBranchPoint(point)) return EMPTY_LATENCY;
  if (point.reps?.length) {
    const timedOk = point.reps
      .filter(
        (rep): rep is VerbRepetitionWithTimed & { readonly latency: number } =>
          isTimedRep(rep) &&
          (rep.status === undefined || rep.status === 'OK') &&
          typeof rep.latency === 'number' &&
          Number.isFinite(rep.latency),
      )
      .map((rep) => rep.latency);
    return timedOk.length ? latencySummary(timedOk, {}) : EMPTY_LATENCY;
  }
  return latencySummary(null, point.latency ?? {});
};

/**
 * Whether a verbs record has valid storage measurement instrumentation.
 * Storage counts as measured strictly when `setup_storage_bytes > 0`.
 * Missing, `0`, or `null` values indicate unmeasured storage ("Not measured", never "0 B").
 */
export function branchRecordMeasuresStorage(record: VerbRecord): boolean {
  const setupBytes = (record as VerbRecordWithStorage).setup_storage_bytes;
  return (
    typeof setupBytes === 'number' &&
    Number.isFinite(setupBytes) &&
    setupBytes > 0
  );
}

/**
 * Signed median immediate storage overhead in bytes, or null when unmeasured or non-ok.
 * Uses only immediate `point.storage`, never `point.deferred`.
 */
export function branchStorageMedian(
  record: VerbRecord,
  point: VerbPoint,
): number | null {
  if (!isOkBranchPoint(point)) return null;
  if (!branchRecordMeasuresStorage(record)) return null;
  const p50 = point.storage?.p50;
  return typeof p50 === 'number' && Number.isFinite(p50) ? p50 : null;
}

/** Storage scope for a verbs measurement (`database`, `server`, or `project`), or null when unrecorded. */
export function branchStorageScope(
  record: VerbRecord,
  point: VerbPoint,
): StorageScope | null {
  const pointScope = (point.storage as VerbStorageWithScope | undefined)?.scope;
  if (isStorageScope(pointScope)) return pointScope;
  const recordScope = (record as VerbRecordWithStorage).storage_scope;
  if (isStorageScope(recordScope)) return recordScope;
  return null;
}

/**
 * The other conditions of the operation at the values that this record ran with, such as the rows a commit carried
 * in a data size sweep. They are the parameters that the engine recorded for the point, never a default. The data
 * size has its own fact.
 */
export function recordedSettings(
  { point, operation, axis }: Measurement,
  grid: readonly VerbAxis[],
): string | null {
  const params = point.params ?? {};
  return (
    paperAxes(grid)
      .filter(
        (held) =>
          held.verb === operation &&
          held.name !== axis.name &&
          held.name !== 'scale' &&
          typeof params[held.name] === 'number',
      )
      .map(
        (held) => `${held.label}: ${conditionValue(held, params[held.name]!)}`,
      )
      .join('; ') || null
  );
}

/** Timed repetitions that did not succeed. */
export const failedRuns = (point: VerbPoint) =>
  point.failed ??
  point.reps?.filter(
    (rep) => isTimedRep(rep) && rep.status !== undefined && rep.status !== 'OK',
  ).length ??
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
        compareVersions(left.record.version, right.record.version) ||
        Number(left.record.native_only) - Number(right.record.native_only) ||
        left.record.machine.localeCompare(right.record.machine),
    );
}

/** Finds the measurement of one column at one value of an axis. */
export function measurementLookup(measurements: readonly Measurement[]) {
  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  return (column: SystemColumn, axis: VerbAxis, value: number) =>
    byCell.get(
      `${column.key}\u0000${axis.verb}\u0000${axis.name}\u0000${value}`,
    );
}

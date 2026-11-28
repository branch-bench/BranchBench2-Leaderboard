import type { PublishedRecord } from '../../data/types';
import type { VerbQuantiles } from '../macrobench/types';
import { isStorageScope, type StorageScope } from './operations';
import { latencySummary, type LatencySummary } from './stats';

/** The point and range data operations of the extension lane, in the order the table lists them. */
export const DATA_OPERATIONS = {
  point_read: 'Point read',
  range_read: 'Range read',
  point_update: 'Point update',
  range_update: 'Range update',
} as const;
export type DataOperation = keyof typeof DATA_OPERATIONS;
export const isDataOperation = (value: string): value is DataOperation =>
  value in DATA_OPERATIONS;

export interface DataOpsStorage {
  readonly scope: StorageScope;
  readonly n: number;
  readonly p50: number;
  readonly min: number;
  readonly max: number;
}

/** One operation at one client count: its calls, its timed wall-clock interval and what follows from them. */
export interface DataOpsPoint {
  readonly id: string;
  readonly operation: string;
  readonly clients: number;
  readonly range_size: number | null;
  readonly intended: number;
  readonly successful: number;
  readonly failed: number;
  readonly interval_sec: number | null;
  readonly throughput_ops_per_sec: number | null;
  readonly latency: VerbQuantiles | null;
  /** The latency of every successful timed call, in seconds. */
  readonly samples_sec?: readonly number[];
  readonly summed_latency_sec?: number | null;
  /** The signed storage overhead per call, or null when it was not measured or cannot be attributed to one call. */
  readonly storage?: {
    readonly scope: string;
    readonly n: number;
    readonly p50: number;
    readonly min: number;
    readonly max: number;
  } | null;
}

export interface DataOpsRecord extends PublishedRecord {
  readonly run_id: string;
  readonly date: string;
  readonly started: string;
  readonly commit: string;
  readonly engine_commit: string;
  readonly workload: {
    readonly dataset: string;
    readonly table: string;
    readonly operations: readonly string[];
    readonly clients: readonly number[];
    readonly range_size: number;
    readonly calls_per_client: number;
    readonly warmup_calls_per_client: number;
  };
  readonly points: readonly DataOpsPoint[];
}

export interface DataOpsMeasurement {
  readonly record: DataOpsRecord;
  readonly point: DataOpsPoint;
}

export const dataOpsKey = (measurement: DataOpsMeasurement) =>
  `${measurement.record.source}\u0000${measurement.point.id}`;

const EMPTY_DATA_LATENCY: LatencySummary = {
  samples: [],
  count: 0,
  median: null,
  mean: null,
};

export const dataLatency = (point: DataOpsPoint): LatencySummary => {
  if (point.successful === 0) return EMPTY_DATA_LATENCY;
  return latencySummary(point.samples_sec ?? null, point.latency ?? {});
};

/** Throughput in successful calls per wall-clock second, or null when no call succeeded. */
export const dataThroughput = (point: DataOpsPoint): number | null =>
  point.successful === 0 ? null : point.throughput_ops_per_sec;

/**
 * Validated per-call storage reading for a single-client data operation point.
 * Accepts `database`, `server`, and `project` scopes cleanly. Returns null for
 * zero-success points or multi-client points where storage cannot be attributed to one call.
 */
export function dataStorage(point: DataOpsPoint): DataOpsStorage | null {
  if (point.successful === 0 || point.clients !== 1 || !point.storage)
    return null;
  if (
    !isStorageScope(point.storage.scope) ||
    !Number.isFinite(point.storage.p50)
  ) {
    return null;
  }
  return {
    scope: point.storage.scope,
    n: point.storage.n,
    p50: point.storage.p50,
    min: point.storage.min,
    max: point.storage.max,
  };
}

/** One client measures latency. Several clients measure throughput. */
export const isThroughputPoint = (point: DataOpsPoint) => point.clients > 1;

export const isRangeOperation = (operation: string): boolean =>
  operation === 'range_read' || operation === 'range_update';

/**
 * Compatible workload signature for data-operation row heat scaling.
 * Range operations isolate by `(range_size, calls_per_client, warmup_calls_per_client)`;
 * point operations isolate by `(calls_per_client, warmup_calls_per_client)`.
 */
export function dataOpsHeatGroupKey(
  record: DataOpsRecord,
  operation: string,
  point?: DataOpsPoint,
): string {
  const { calls_per_client, warmup_calls_per_client } = record.workload;
  if (isRangeOperation(operation)) {
    const rangeSize = point?.range_size ?? record.workload.range_size;
    return `range\u0000${rangeSize}\u0000${calls_per_client}\u0000${warmup_calls_per_client}`;
  }
  return `point\u0000${calls_per_client}\u0000${warmup_calls_per_client}`;
}

/** The rows of the table: every operation at every client count that some record measured. */
export function dataOpsRows(records: readonly DataOpsRecord[]) {
  const clients = [
    ...new Set(records.flatMap((record) => record.workload.clients)),
  ].sort((a, b) => a - b);
  return (Object.keys(DATA_OPERATIONS) as DataOperation[])
    .filter((operation) =>
      records.some((record) => record.workload.operations.includes(operation)),
    )
    .map((operation) => ({ operation, clients }));
}

/** The records as table columns, by system and then machine. */
export const dataOpsColumns = (records: readonly DataOpsRecord[]) =>
  [...records].sort(
    (left, right) =>
      left.system.localeCompare(right.system) ||
      left.machine.localeCompare(right.machine) ||
      left.started.localeCompare(right.started),
  );

export const pointOf = (
  record: DataOpsRecord,
  operation: DataOperation,
  clients: number,
) =>
  record.points.find(
    (point) => point.operation === operation && point.clients === clients,
  );

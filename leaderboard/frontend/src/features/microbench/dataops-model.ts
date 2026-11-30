import type { PublishedRecord } from '../../data/types';
import { compareVersions, systemLabel } from '../../domain/format';
import {
  heatByGroup,
  valueCell,
  type HeatCell,
  type HeatmapGroup,
} from '../../domain/heat';
import type { VerbQuantiles } from '../macrobench/types';
import { count } from './format';
import { isStorageScope, type StorageScope } from './operations';
import {
  latencySummary,
  STATISTICS,
  statisticOf,
  type LatencySummary,
  type Statistic,
} from './stats';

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

export interface DataOpsBarEntry {
  readonly key: string;
  readonly system: string;
  readonly columnIndex: number;
  readonly value: number | null;
  readonly fraction: number;
  readonly failed: number;
  readonly zeroSuccess: boolean;
  readonly measurement: DataOpsMeasurement;
}

export interface DataOpsBarRow {
  readonly key: string;
  readonly label: string;
  readonly entries: readonly DataOpsBarEntry[];
}

export interface DataOpsLane {
  readonly kind: 'single' | 'concurrent';
  readonly title: string;
  readonly clientsLabel: string;
  readonly subtitle: string;
  readonly metricLabel: string;
  readonly corner: string;
  readonly clients: readonly number[];
  readonly groups: readonly HeatmapGroup<DataOpsMeasurement>[];
  readonly bars: readonly DataOpsBarRow[];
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

/** The records as table columns, by system, version, and then machine. */
export const dataOpsColumns = (records: readonly DataOpsRecord[]) =>
  [...records].sort(
    (left, right) =>
      left.system.localeCompare(right.system) ||
      compareVersions(left.version, right.version) ||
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

function rowCells(
  columns: readonly DataOpsRecord[],
  operation: DataOperation,
  clientCount: number,
  statistic: Statistic,
): readonly HeatCell<DataOpsMeasurement>[] {
  const points = columns.map((record) =>
      pointOf(record, operation, clientCount),
    ),
    workloads = columns.map((record, index) =>
      dataOpsHeatGroupKey(record, operation, points[index]),
    ),
    // Only fully successful runs (zero failed calls) compete on the row heat scale.
    heat = heatByGroup(
      points.map((point) =>
        point && point.successful > 0 && point.failed === 0
          ? statisticOf(dataLatency(point), statistic)
          : null,
      ),
      workloads,
    );

  return columns.map((record, index) => {
    const point = points[index];
    if (!point) return { kind: 'missing' };
    const subject = { record, point },
      value = statisticOf(dataLatency(point), statistic);
    if (value === null) return { kind: 'na', subject };
    // Partial failures keep their numeric reading visible without receiving fastest-run heat shading.
    if (point.failed > 0) {
      return { kind: 'value', subject, level: undefined, fastest: false };
    }
    return valueCell(subject, value, heat.get(workloads[index]!)!);
  });
}

function laneBars(
  columns: readonly DataOpsRecord[],
  operations: readonly DataOperation[],
  clients: readonly number[],
  kind: 'single' | 'concurrent',
  statistic: Statistic,
): readonly DataOpsBarRow[] {
  const showClientSuffix = clients.length > 1;
  return operations.flatMap((operation) =>
    clients.map((clientCount) => {
      const raw = columns.flatMap((record, columnIndex) => {
        const point = pointOf(record, operation, clientCount);
        if (!point) return [];
        const zeroSuccess = point.successful === 0;
        const value = zeroSuccess
          ? null
          : kind === 'concurrent'
            ? dataThroughput(point)
            : statisticOf(dataLatency(point), statistic);
        return [
          {
            key: `${record.source}:${operation}:${clientCount}`,
            system: systemLabel(record, columns),
            columnIndex,
            value,
            failed: point.failed,
            zeroSuccess,
            measurement: { record, point },
          },
        ];
      });
      const max = raw.reduce(
        (hi, entry) =>
          entry.value !== null && entry.value > hi ? entry.value : hi,
        0,
      );
      return {
        key: `${operation}:${clientCount}`,
        label: showClientSuffix
          ? `${DATA_OPERATIONS[operation]} (${count(clientCount, 'client')})`
          : DATA_OPERATIONS[operation],
        entries: raw.map((entry) => ({
          ...entry,
          fraction:
            entry.value !== null && max > 0
              ? Math.max(0.03, entry.value / max)
              : 0,
        })),
      };
    }),
  );
}

/**
 * Split data-operation records into two measurement lanes:
 * 1. Single client (1 client): per-call latency + signed median storage overhead.
 * 2. Concurrent clients (> 1 clients): per-call latency + aggregate throughput (ops/s).
 */
export function dataOpsLanes(
  columns: readonly DataOpsRecord[],
  statistic: Statistic,
): readonly DataOpsLane[] {
  const operations = (Object.keys(DATA_OPERATIONS) as DataOperation[]).filter(
    (operation) =>
      columns.some((record) => record.workload.operations.includes(operation)),
  );
  const allClients = [
    ...new Set(columns.flatMap((record) => record.workload.clients)),
  ].sort((a, b) => a - b);

  const singleClients = allClients.filter((c) => c === 1);
  const concurrentClients = allClients.filter((c) => c > 1);
  const lanes: DataOpsLane[] = [];

  const buildGroups = (
    laneClients: readonly number[],
    laneLabel: string,
  ): readonly HeatmapGroup<DataOpsMeasurement>[] =>
    laneClients.length === 1
      ? [
          {
            key: laneLabel,
            label: laneLabel,
            rows: operations.map((operation) => ({
              key: operation,
              head: DATA_OPERATIONS[operation],
              cells: rowCells(columns, operation, laneClients[0]!, statistic),
            })),
          },
        ]
      : operations.map((operation) => ({
          key: operation,
          label: DATA_OPERATIONS[operation],
          heading: DATA_OPERATIONS[operation],
          rows: laneClients.map((clientCount) => ({
            key: String(clientCount),
            head: count(clientCount, 'client'),
            cells: rowCells(columns, operation, clientCount, statistic),
          })),
        }));

  if (singleClients.length > 0) {
    lanes.push({
      kind: 'single',
      title: 'Single client',
      clientsLabel: '1 client',
      subtitle: 'Per-call latency and signed median storage overhead.',
      metricLabel: `${STATISTICS[statistic]} latency (lower is faster)`,
      corner: 'Operation',
      clients: singleClients,
      groups: buildGroups(singleClients, 'Single client'),
      bars: laneBars(columns, operations, singleClients, 'single', statistic),
    });
  }

  if (concurrentClients.length > 0) {
    const clientsLabel =
      concurrentClients.length === 1
        ? count(concurrentClients[0]!, 'client')
        : `${concurrentClients.join(', ')} clients`;
    lanes.push({
      kind: 'concurrent',
      title: 'Concurrent clients',
      clientsLabel,
      subtitle: 'Per-call latency and aggregate throughput (ops/s).',
      metricLabel: 'Throughput (ops/s, higher is faster)',
      corner: concurrentClients.length === 1 ? 'Operation' : 'Clients',
      clients: concurrentClients,
      groups: buildGroups(concurrentClients, 'Concurrent clients'),
      bars: laneBars(
        columns,
        operations,
        concurrentClients,
        'concurrent',
        statistic,
      ),
    });
  }

  return lanes;
}

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { VerbRecord } from '../macrobench/types';
import { storageScopeText } from './branch-text';
import { DataOperations, DataOpsEvidencePanel } from './dataops';
import {
  dataLatency,
  dataOpsHeatGroupKey,
  dataStorage,
  dataThroughput,
  type DataOpsPoint,
  type DataOpsRecord,
} from './dataops-model';
import {
  axisBytesText,
  compactConditionValue,
  conditionValue,
  storageText,
} from './format';
import { sanitizeExcludedEntries } from './methodology';
import {
  axisFilterOptions,
  branchLatency,
  branchProtocolKey,
  branchRecordMeasuresStorage,
  branchStorageMedian,
  branchStorageScope,
  columnsFor,
  filterGridAxes,
  measurementsFor,
  paperAxes,
  pointKind,
  recordedSettings,
  type Measurement,
  type VerbAxis,
} from './model';
import { PAPER_BRANCH_AXES, PAPER_SINGLE_CLIENT_AXES } from './operations';
import { plotsDistribution } from './stats';

const grid: readonly VerbAxis[] = [
  {
    verb: 'branch',
    name: 'scale',
    label: 'data size (warehouses)',
    values: [1, 2, 4, 8],
  },
  {
    verb: 'branch',
    name: 'age',
    label: 'source commit age (commits behind head)',
    values: [0, 1, 2],
  },
  {
    verb: 'commit',
    name: 'rows',
    label: 'rows changed',
    values: [1, 10, 100],
  },
  {
    verb: 'delete',
    name: 'live',
    label: 'live branches',
    values: [1, 2, 4],
  },
  {
    verb: 'delete',
    name: 'parallel',
    label: 'branches deleted at once',
    values: [1, 2, 4, 8, 16, 32],
  },
];

type ExtendedVerbRecord = VerbRecord & {
  readonly setup_storage_bytes?: number | null;
  readonly storage_scope?: string | null;
};

const record = (
  changes: Partial<ExtendedVerbRecord> = {},
): ExtendedVerbRecord => ({
  system: 'Dolt',
  machine: 'bench-01',
  source: 'dolt/verbs/20261125/bb_00000001.json',
  version: '1.0',
  hosted: 'no',
  tags: [],
  execution_profile: 'local_single_host',
  run_id: 'bb_00000001',
  date: '2026-11-25',
  started: '2026-11-25T10:00:00+00:00',
  scale: 1,
  native_only: false,
  verbs: ['branch'],
  axes: null,
  reps: 10,
  warmup: 3,
  engine_commit: '1'.repeat(40),
  commit: '2'.repeat(40),
  setup_storage_bytes: 67_108_864,
  storage_scope: 'database',
  points: [
    {
      id: 'branch:scale=1',
      verb: 'branch',
      status: 'ok',
      latency: { n: 10, p50: 0.012 },
      storage: { n: 10, p50: 4096 },
    },
  ],
  ...changes,
});

describe('engine-backed microbenchmark measurements', () => {
  it('formats warehouse scale with W in heatmap cells, omits W= in figure headings, and uses paper KB/MB/GB byte units', () => {
    expect(conditionValue({ name: 'scale' }, 1)).toBe('W = 1');
    expect(conditionValue({ name: 'scale' }, 8)).toBe('W = 8');
    expect(conditionValue({ name: 'rows' }, 1000)).toBe('1,000');
    expect(conditionValue({ name: 'conflict' }, 0.25)).toBe('0.25');

    expect(compactConditionValue({ name: 'scale' }, 1)).toBe('1');
    expect(compactConditionValue({ name: 'scale' }, 8)).toBe('8');
    expect(compactConditionValue({ name: 'rows' }, 10_000)).toBe('10k');

    expect(storageText(null)).toBe('Not measured');
    expect(storageText(0)).toBe('0 B');
    expect(storageText(512)).toBe('+512 B');
    expect(storageText(4096)).toBe('+4 KB');
    expect(storageText(-8192)).toBe('−8 KB');
    expect(storageText(4 * 2 ** 20)).toBe('+4 MB');
    expect(storageText(-2 * 2 ** 30)).toBe('−2 GB');
    expect(axisBytesText(4096)).toBe('4 KB');
    expect(axisBytesText(-4 * 2 ** 20)).toBe('−4 MB');
  });

  it('enforces the exact 21 paper branch axes and filters out delete:live and control', () => {
    expect(PAPER_SINGLE_CLIENT_AXES).toHaveLength(20);
    expect(PAPER_BRANCH_AXES).toHaveLength(21);
    expect(PAPER_BRANCH_AXES.map((axis) => axis.key)).toEqual([
      'branch:scale',
      'branch:age',
      'branch:live',
      'commit:rows',
      'commit:scale',
      'diff:rows',
      'diff:scale',
      'merge:rows',
      'merge:scale',
      'merge:conflict',
      'rebase:rows',
      'rebase:commits',
      'rebase:scale',
      'reset:distance',
      'reset:scale',
      'revert:rows',
      'revert:scale',
      'delete:scale',
      'delete:commits',
      'delete:written',
      'delete:parallel',
    ]);

    expect(paperAxes(grid).map((axis) => `${axis.verb}:${axis.name}`)).toEqual([
      'branch:scale',
      'branch:age',
      'commit:rows',
      'delete:parallel',
    ]);

    const measurements = measurementsFor(
      [
        record({
          points: [
            { id: 'branch:scale=1', verb: 'branch', status: 'ok' },
            { id: 'delete:live=1', verb: 'delete', status: 'ok' },
            { id: 'delete:live=4', verb: 'delete', status: 'ok' },
            { id: 'control', verb: 'control', status: 'ok' },
            { id: 'delete:parallel=8', verb: 'delete', status: 'ok' },
          ],
        }),
      ],
      grid,
    );
    expect(
      measurements.map((m) => `${m.operation}:${m.axis.name}=${m.value}`),
    ).toEqual(['branch:scale=1', 'delete:parallel=8']);
  });

  it('accepts only the engine grid and keeps other sampling in its own column', () => {
    const three = record({
      source: 'three-runs.json',
      run_id: 'bb_00000002',
      reps: 3,
      warmup: 1,
    });
    expect(
      columnsFor(measurementsFor([record(), three], grid)).map(
        (column) => column.record.reps,
      ),
    ).toEqual([10, 3]);
    const measurements = measurementsFor(
      [
        record(),
        record({
          source: 'rogue.json',
          run_id: 'bb_00000003',
          points: [
            { id: 'branch:unknown=1', verb: 'branch', status: 'ok' },
            { id: 'exec:rows=1', verb: 'exec', status: 'ok' },
          ],
        }),
      ],
      grid,
    );
    expect(measurements).toHaveLength(1);
    expect(measurements[0].axis.label).toBe('data size (warehouses)');
    expect(measurements[0].value).toBe(1);
  });

  it('combines scale records and gives each operation mode its own column', () => {
    const scaleTwo = record({
      source: 'scale-two.json',
      run_id: 'bb_00000002',
      scale: 2,
      points: [
        {
          id: 'branch:scale=2',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.02 },
        },
      ],
    });
    const measurements = measurementsFor(
      [record(), scaleTwo, record({ native_only: true })],
      grid,
    );
    expect(measurements.map((measurement) => measurement.value)).toEqual([
      1, 2, 1,
    ]);
    expect(columnsFor(measurements)).toHaveLength(2);
  });

  it('uses the newest record for a repeated point in one configuration', () => {
    const latest = record({
      source: 'latest.json',
      run_id: 'bb_00000002',
      started: '2026-11-25T11:00:00+00:00',
      points: [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.01 },
        },
      ],
    });
    const measurements = measurementsFor([record(), latest], grid);
    expect(measurements).toHaveLength(1);
    expect(measurements[0].record.source).toBe('latest.json');
  });

  it('shows the settings that a record ran with and names a row count of a data size sweep only as the default', () => {
    const rebaseGrid: readonly VerbAxis[] = [
      { verb: 'rebase', name: 'rows', label: 'rows changed', values: [1, 100] },
      { verb: 'rebase', name: 'commits', label: 'commits', values: [1, 2] },
      { verb: 'rebase', name: 'scale', label: 'data size', values: [1, 2] },
      { verb: 'commit', name: 'rows', label: 'rows changed', values: [1, 100] },
    ];
    const ran = (params?: Readonly<Record<string, number>>) =>
      measurementsFor(
        [
          record({
            points: [
              {
                id: 'rebase:scale=1',
                verb: 'rebase',
                status: 'ok',
                latency: { n: 1, p50: 0.004 },
                params,
              },
            ],
          }),
        ],
        rebaseGrid,
      )[0]!;
    expect(
      recordedSettings(
        ran({ scale: 1, rows: 1, commits: 1, upstream: 1 }),
        rebaseGrid,
      ),
    ).toBe('rows changed: 1; commits: 1');
    expect(
      recordedSettings(ran({ scale: 1, rows: 100, commits: 1 }), rebaseGrid),
    ).toBe('rows changed: 100; commits: 1');
    expect(recordedSettings(ran(), rebaseGrid)).toBeNull();

    const sweeps = PAPER_SINGLE_CLIENT_AXES.filter(
      (axis) => axis.name === 'scale' && axis.verb !== 'branch',
    );
    expect(sweeps).toHaveLength(7);
    // No number comes before the sentence that names it as the default.
    for (const axis of sweeps)
      expect(`${axis.shortDescription} ${axis.description}`).toMatch(
        /^\D*The default is [^.]*\d[^.]*\. The evidence shows the recorded settings\.$/,
      );
  });

  it('does not collide when two operations use the same axis name and value', () => {
    const measurements = measurementsFor(
      [
        record({
          points: [
            {
              id: 'branch:scale=1',
              verb: 'branch',
              status: 'ok',
            },
            {
              id: 'commit:rows=1',
              verb: 'commit',
              status: 'ok',
            },
          ],
        }),
      ],
      grid,
    );
    expect(measurements.map((measurement) => measurement.operation)).toEqual([
      'branch',
      'commit',
    ]);
  });

  it('treats storage as measured only when setup_storage_bytes > 0 and never uses deferred storage', () => {
    const zeroPoint = {
      id: 'branch:age=0',
      verb: 'branch',
      status: 'ok',
      storage: { n: 10, p50: 0 },
    };
    const unmeasuredZero = record({ setup_storage_bytes: 0 });
    expect(branchRecordMeasuresStorage(unmeasuredZero)).toBe(false);
    expect(branchStorageMedian(unmeasuredZero, zeroPoint)).toBeNull();
    expect(storageText(branchStorageMedian(unmeasuredZero, zeroPoint))).toBe(
      'Not measured',
    );

    const unmeasuredNull = record({ setup_storage_bytes: null });
    expect(branchRecordMeasuresStorage(unmeasuredNull)).toBe(false);
    expect(
      branchStorageMedian(unmeasuredNull, {
        id: 'branch:scale=1',
        verb: 'branch',
        status: 'ok',
        storage: { n: 10, p50: 4096 },
      }),
    ).toBeNull();

    const measured = record({ setup_storage_bytes: 104_857_600 });
    expect(branchRecordMeasuresStorage(measured)).toBe(true);
    expect(branchStorageMedian(measured, zeroPoint)).toBe(0);
    expect(storageText(branchStorageMedian(measured, zeroPoint))).toBe('0 B');

    // Deferred follow-up storage is never used in place of immediate storage.
    const deferredOnly = {
      id: 'branch:scale=1',
      verb: 'branch',
      status: 'ok',
      deferred: { n: 10, p50: 65_536 },
    };
    expect(branchStorageMedian(measured, deferredOnly)).toBeNull();
    expect(storageText(branchStorageMedian(measured, deferredOnly))).toBe(
      'Not measured',
    );

    // Missing setup_storage_bytes (undefined) is strictly unmeasured, never assumed valid.
    const omitted = record({ setup_storage_bytes: undefined });
    expect(branchRecordMeasuresStorage(omitted)).toBe(false);
    expect(branchStorageMedian(omitted, zeroPoint)).toBeNull();
    expect(storageText(branchStorageMedian(omitted, zeroPoint))).toBe(
      'Not measured',
    );
  });

  it('accepts database, server, and project storage scopes and returns null when unrecorded', () => {
    for (const scope of ['database', 'server', 'project'] as const) {
      const verbRec = record({ storage_scope: scope });
      expect(branchStorageScope(verbRec, verbRec.points[0])).toBe(scope);
      const measurement: Measurement = {
        record: verbRec,
        point: verbRec.points[0],
        operation: 'branch',
        axis: grid[0],
        value: 1,
      };
      expect(storageScopeText(measurement)).toBe(
        `The ${scope}’s storage, read before and after each timed run, outside the timer.`,
      );

      const dataPoint: DataOpsPoint = {
        id: 'point_read:clients=1',
        operation: 'point_read',
        clients: 1,
        range_size: null,
        intended: 200,
        successful: 200,
        failed: 0,
        interval_sec: 1,
        throughput_ops_per_sec: 200,
        latency: { n: 200, p50: 0.002 },
        summed_latency_sec: 0.4,
        storage: { scope, n: 200, p50: 0, min: 0, max: 0 },
      };
      expect(dataStorage(dataPoint)?.scope).toBe(scope);
    }

    // Unrecorded scope returns null and never claims "database".
    const unrecorded = record({ storage_scope: undefined });
    expect(branchStorageScope(unrecorded, unrecorded.points[0])).toBeNull();
    const singleMeasurement: Measurement = {
      record: unrecorded,
      point: unrecorded.points[0],
      operation: 'branch',
      axis: grid[0],
      value: 1,
    };
    expect(storageScopeText(singleMeasurement)).toBe(
      'Storage read before and after each timed run, outside the timer.',
    );
    expect(storageScopeText(singleMeasurement)).not.toContain('database');

    const batchMeasurement: Measurement = {
      record: unrecorded,
      point: { id: 'delete:parallel=8', verb: 'delete', status: 'ok' },
      operation: 'delete',
      axis: grid[4],
      value: 8,
    };
    expect(storageScopeText(batchMeasurement)).toBe(
      'Batch measurement: storage read before and after the whole batch, outside the timer, not per deleted branch.',
    );
    expect(storageScopeText(batchMeasurement)).not.toContain('database');

    // Multi-client dataops storage is never attributed to a single call.
    const multiClientPoint: DataOpsPoint = {
      id: 'point_read:clients=4',
      operation: 'point_read',
      clients: 4,
      range_size: null,
      intended: 800,
      successful: 800,
      failed: 0,
      interval_sec: 1,
      throughput_ops_per_sec: 800,
      latency: { n: 800, p50: 0.002 },
      summed_latency_sec: 1.6,
      storage: { scope: 'database', n: 800, p50: 4096, min: 0, max: 4096 },
    };
    expect(dataStorage(multiClientPoint)).toBeNull();
  });

  it('maps unsupported, timed_out, and failed statuses distinctly', () => {
    expect(
      pointKind({ id: 'merge:rows=100', verb: 'merge', status: 'unsupported' }),
    ).toBe('unsupported');
    expect(
      pointKind({
        id: 'rebase:commits=128',
        verb: 'rebase',
        status: 'timed_out',
      }),
    ).toBe('timed_out');
    expect(
      pointKind({ id: 'branch:live=128', verb: 'branch', status: 'error' }),
    ).toBe('failed');
  });

  it('filters paper branch heatmap axes by operation and condition axis', () => {
    expect(axisFilterOptions(grid, 'all').map((o) => o.name)).toEqual([
      'scale',
      'age',
      'rows',
      'parallel',
    ]);
    expect(axisFilterOptions(grid, 'branch').map((o) => o.name)).toEqual([
      'scale',
      'age',
    ]);
    expect(
      filterGridAxes(grid, 'branch', 'all').map((a) => `${a.verb}:${a.name}`),
    ).toEqual(['branch:scale', 'branch:age']);
    expect(
      filterGridAxes(grid, 'all', 'parallel').map((a) => `${a.verb}:${a.name}`),
    ).toEqual(['delete:parallel']);
    expect(
      filterGridAxes(grid, 'branch', 'age').map((a) => `${a.verb}:${a.name}`),
    ).toEqual(['branch:age']);
  });

  it('counts only timed batch wall-clock repetitions for delete:parallel, never n * k per_delete samples', () => {
    const reps = Array.from({ length: 10 }, (_, idx) => ({
      status: 'OK',
      latency: 0.1 + idx * 0.01,
      storage_delta: -16_384,
      per_delete: Array.from({ length: 32 }, (_, j) => 0.02 + j * 0.001),
    }));
    const point = {
      id: 'delete:parallel=32',
      verb: 'delete',
      status: 'ok',
      latency: { n: 10, p50: 0.145 },
      storage: { n: 10, p50: -16_384 },
      reps,
    };
    const summary = branchLatency(point);
    // 10 * 32 = 320 >= 101, but comparable raw samples must remain n = 10 timed batches.
    expect(summary.count).toBe(10);
    expect(summary.samples).toHaveLength(10);
    expect(plotsDistribution(summary)).toBe(false);
  });

  it('rejects leftover reps, latency, and storage on non-ok or partially failed branch points', () => {
    const rec = record({ setup_storage_bytes: 104_857_600 });
    const leftover = {
      latency: { n: 2, p50: 0.005, mean: 0.005 },
      storage: { n: 2, p50: 4096 },
      reps: [
        { status: 'OK', latency: 0.004, storage_delta: 4096 },
        { status: 'OK', latency: 0.006, storage_delta: 4096 },
      ],
    };
    for (const badPoint of [
      {
        id: 'merge:rows=100',
        verb: 'merge',
        status: 'unsupported',
        ...leftover,
      },
      {
        id: 'rebase:commits=128',
        verb: 'rebase',
        status: 'timed_out',
        ...leftover,
      },
      { id: 'branch:live=1', verb: 'branch', status: 'failed', ...leftover },
      { id: 'branch:live=2', verb: 'branch', status: 'crashed', ...leftover },
      {
        id: 'branch:live=4',
        verb: 'branch',
        status: 'ok',
        failed: 1,
        ...leftover,
      },
    ]) {
      expect(branchLatency(badPoint)).toEqual({
        samples: [],
        count: 0,
        median: null,
        mean: null,
      });
      expect(branchStorageMedian(rec, badPoint)).toBeNull();
    }
  });

  it('excludes untimed warm-ups and failed reps when computing branch latency from reps', () => {
    const point = {
      id: 'branch:scale=1',
      verb: 'branch',
      status: 'ok',
      latency: { n: 5, p50: 9.9 },
      reps: [
        { timed: false, status: 'OK', latency: 9.0 },
        { timed: true, status: 'ERROR', latency: 8.0 },
        { timed: true, status: 'OK', latency: 0.01 },
        { status: 'OK', latency: 0.02 },
        { latency: 0.03 },
      ],
    };
    const summary = branchLatency(point);
    expect(summary.count).toBe(3);
    expect(summary.samples).toEqual([0.01, 0.02, 0.03]);
    expect(summary.median).toBeCloseTo(0.02);
    expect(summary.mean).toBeCloseTo(0.02);

    // If reps contain only untimed warm-ups, never fall back to summary latency.
    const warmupOnly = {
      id: 'branch:scale=1',
      verb: 'branch',
      status: 'ok',
      latency: { n: 1, p50: 0.5 },
      reps: [{ timed: false, status: 'OK', latency: 0.5 }],
    };
    expect(branchLatency(warmupOnly)).toEqual({
      samples: [],
      count: 0,
      median: null,
      mean: null,
    });
  });

  it('isolates heat scaling groups across branch repetition protocols and incompatible dataops workloads', () => {
    expect(
      branchProtocolKey(record({ native_only: false, reps: 10, warmup: 3 })),
    ).not.toBe(
      branchProtocolKey(record({ native_only: false, reps: 3, warmup: 3 })),
    );
    expect(
      branchProtocolKey(record({ native_only: false, reps: 10, warmup: 3 })),
    ).not.toBe(
      branchProtocolKey(record({ native_only: false, reps: 10, warmup: 1 })),
    );
    expect(
      branchProtocolKey(record({ native_only: false, reps: 10, warmup: 3 })),
    ).not.toBe(
      branchProtocolKey(record({ native_only: true, reps: 10, warmup: 3 })),
    );

    const makeDataRecord = (
      system: string,
      rangeSize: number,
      calls = 100,
      warmup = 10,
      points: readonly DataOpsPoint[] = [],
    ): DataOpsRecord => ({
      system,
      machine: 'bench-01',
      source: `${system.toLowerCase()}/dataops.json`,
      version: '1.0',
      hosted: 'no',
      tags: [],
      execution_profile: 'local_single_host',
      run_id: 'bb_00000001',
      date: '2026-11-28',
      started: '2026-11-28T10:00:00+00:00',
      commit: '1'.repeat(40),
      engine_commit: '2'.repeat(40),
      workload: {
        dataset: 'db_setup/ch_benchmark_seed.sql',
        table: 'item',
        operations: ['point_read', 'range_read'],
        clients: [1, 4],
        range_size: rangeSize,
        calls_per_client: calls,
        warmup_calls_per_client: warmup,
      },
      points,
    });

    const smallRange = makeDataRecord('AlphaDB', 10, 100, 10, [
      {
        id: 'range_read:clients=1',
        operation: 'range_read',
        clients: 1,
        range_size: 10,
        intended: 100,
        successful: 100,
        failed: 0,
        interval_sec: 0.2,
        throughput_ops_per_sec: 500,
        latency: { n: 100, p50: 0.002, mean: 0.002 },
        samples_sec: Array.from({ length: 100 }, () => 0.002),
        storage: { scope: 'database', n: 100, p50: 0, min: 0, max: 0 },
      },
    ]);
    const largeRange = makeDataRecord('BetaDB', 1000, 100, 10, [
      {
        id: 'range_read:clients=1',
        operation: 'range_read',
        clients: 1,
        range_size: 1000,
        intended: 100,
        successful: 100,
        failed: 0,
        interval_sec: 2,
        throughput_ops_per_sec: 50,
        latency: { n: 100, p50: 0.02, mean: 0.02 },
        samples_sec: Array.from({ length: 100 }, () => 0.02),
        storage: { scope: 'database', n: 100, p50: 0, min: 0, max: 0 },
      },
    ]);

    // Same calls/warmup share point-op heat key even if range_size differs, but never share range-op heat key.
    expect(dataOpsHeatGroupKey(smallRange, 'point_read')).toBe(
      dataOpsHeatGroupKey(largeRange, 'point_read'),
    );
    expect(dataOpsHeatGroupKey(smallRange, 'range_read')).not.toBe(
      dataOpsHeatGroupKey(largeRange, 'range_read'),
    );
    expect(
      dataOpsHeatGroupKey(makeDataRecord('AlphaDB', 100, 50, 10), 'point_read'),
    ).not.toBe(
      dataOpsHeatGroupKey(makeDataRecord('BetaDB', 100, 100, 10), 'point_read'),
    );

    const html = renderToStaticMarkup(
      createElement(DataOperations, {
        records: [smallRange, largeRange],
        statistic: 'median',
        selected: null,
        onOpen: () => {},
      }),
    );
    expect(html).not.toMatch(/class="tile h[1-5]"/);
  });

  it('renders dataops zero-success as ✗ Failed, preserves throughput/storage on partial failures, and shows SQL-only execution mode without summed latency', () => {
    const partialThroughput: DataOpsPoint = {
      id: 'range_read:clients=4',
      operation: 'range_read',
      clients: 4,
      range_size: 100,
      intended: 1000,
      successful: 198,
      failed: 802,
      interval_sec: 1.214,
      throughput_ops_per_sec: 163.1,
      latency: { n: 198, p50: 0.015, mean: 0.018 },
      samples_sec: Array.from({ length: 198 }, () => 0.015),
      summed_latency_sec: 3.56,
      storage: null,
    };
    const partialSingle: DataOpsPoint = {
      id: 'point_update:clients=1',
      operation: 'point_update',
      clients: 1,
      range_size: null,
      intended: 100,
      successful: 95,
      failed: 5,
      interval_sec: 0.5,
      throughput_ops_per_sec: 190,
      latency: { n: 95, p50: 0.004, mean: 0.004 },
      samples_sec: Array.from({ length: 95 }, () => 0.004),
      storage: { scope: 'database', n: 95, p50: 4096, min: 0, max: 8192 },
    };
    const zeroSuccess: DataOpsPoint = {
      id: 'range_update:clients=4',
      operation: 'range_update',
      clients: 4,
      range_size: 100,
      intended: 400,
      successful: 0,
      failed: 400,
      interval_sec: 1,
      throughput_ops_per_sec: 0,
      latency: null,
      samples_sec: [],
      storage: { scope: 'database', n: 1, p50: 4096, min: 4096, max: 4096 },
    };

    expect(dataLatency(zeroSuccess)).toEqual({
      samples: [],
      count: 0,
      median: null,
      mean: null,
    });
    expect(dataThroughput(zeroSuccess)).toBeNull();
    expect(dataStorage(zeroSuccess)).toBeNull();

    const dataRec: DataOpsRecord = {
      system: 'Dolt',
      machine: 'bench-01',
      source: 'dolt/dataops/20261128/bb_00000001.json',
      version: '1.0',
      hosted: 'no',
      tags: [],
      execution_profile: 'local_single_host',
      run_id: 'bb_00000001',
      date: '2026-11-28',
      started: '2026-11-28T10:00:00+00:00',
      commit: '1'.repeat(40),
      engine_commit: '2'.repeat(40),
      workload: {
        dataset: 'db_setup/ch_benchmark_seed.sql',
        table: 'item',
        operations: ['range_read', 'point_update', 'range_update'],
        clients: [1, 4],
        range_size: 100,
        calls_per_client: 100,
        warmup_calls_per_client: 10,
      },
      points: [partialThroughput, partialSingle, zeroSuccess],
    };

    const tableHtml = renderToStaticMarkup(
      createElement(DataOperations, {
        records: [dataRec],
        statistic: 'median',
        selected: null,
        onOpen: () => {},
      }),
    );
    expect(tableHtml).toContain('163.1 ops/s');
    expect(tableHtml).toContain('802 failed');
    expect(tableHtml).toContain('+4 KB');
    expect(tableHtml).toContain('5 failed');
    expect(tableHtml).toContain('class="tile na"');
    expect(tableHtml).toContain('✗');
    expect(tableHtml).toContain('Failed');

    const drawerHtml = renderToStaticMarkup(
      createElement(DataOpsEvidencePanel, {
        measurement: { record: dataRec, point: partialThroughput },
        statistic: 'median',
        onClose: () => {},
      }),
    );
    expect(drawerHtml).toContain(
      'Not applicable (SQL-only calls; branch operations are not issued)',
    );
    expect(drawerHtml).toContain('163.1 ops/s');
    expect(drawerHtml).toContain('802 of 1,000');
    expect(drawerHtml).not.toContain('Summed call latency');
  });

  it('omits source links on excluded records mentioning credentials or secrets', () => {
    const entries = sanitizeExcludedEntries(
      [
        {
          system: 'Neon',
          source: 'neon/verbs/20261128/secret-run.json',
          reason: 'record contains unscrubbed secret material',
        },
        {
          source: 'dolt/verbs/20261128/cred-run.json',
          reason: 'invalid database credential in log',
        },
        {
          system: 'Dolt',
          source: 'dolt/verbs/20261128/clean-fail.json',
          reason: 'child process exited with code 1',
        },
      ],
      'Microbenchmark',
    );
    expect(entries[0].source).toBeUndefined();
    expect(entries[0].label).toBe('Neon');
    expect(entries[1].source).toBeUndefined();
    expect(entries[1].label).toBe('Microbenchmark');
    expect(entries[2].source).toBe('dolt/verbs/20261128/clean-fail.json');
  });
});

import { describe, expect, it } from 'vitest';
import type { VerbRecord } from '../macrobench/types';
import { dataStorage, type DataOpsPoint } from './dataops-model';
import {
  axisBytesText,
  compactConditionValue,
  conditionValue,
  storageText,
} from './format';
import { pointKind, storageScopeText } from './index';
import {
  axisFilterOptions,
  branchLatency,
  branchRecordMeasuresStorage,
  branchStorageMedian,
  branchStorageScope,
  columnsFor,
  filterGridAxes,
  measurementsFor,
  paperAxes,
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
});

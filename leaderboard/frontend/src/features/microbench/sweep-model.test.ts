import { describe, expect, it } from 'vitest';
import type { VerbPoint, VerbRecord } from '../macrobench/types';
import { dataOpsLanes, type DataOpsRecord } from './dataops-model';
import {
  branchLatency,
  columnsFor,
  measurementsFor,
  type VerbAxis,
} from './model';
import {
  baselineRows,
  sharedProtocolSummary,
  sweepColumnHeads,
  sweepRows,
} from './sweep-model';

const AXIS: VerbAxis = {
  verb: 'commit',
  name: 'rows',
  label: 'rows changed',
  values: [1, 10, 100, 1000],
};

const record = (
  system: string,
  points: readonly VerbPoint[],
  changes: Partial<VerbRecord> = {},
): VerbRecord => ({
  system,
  machine: 'bench-01',
  source: `${system}/verbs/bb_00000001.json`,
  version: '1.0',
  hosted: 'no',
  tags: [],
  execution_profile: 'local_single_host',
  run_id: 'bb_00000001',
  date: '2026-11-25',
  started: '2026-11-25T10:00:00+00:00',
  scale: 1,
  native_only: false,
  verbs: ['commit'],
  axes: null,
  reps: 10,
  warmup: 3,
  engine_commit: '1'.repeat(40),
  commit: '2'.repeat(40),
  points,
  ...changes,
});

const ok = (rows: number, p50: number, mean?: number): VerbPoint => ({
  id: `commit:rows=${rows}`,
  verb: 'commit',
  status: 'ok',
  latency: { n: 10, p50, ...(mean === undefined ? {} : { mean }) },
});

const sweep = (
  records: readonly VerbRecord[],
  statistic: 'median' | 'mean' = 'median',
) => {
  const measurements = measurementsFor(records, [AXIS]);
  const columns = columnsFor(measurements);
  return {
    columns,
    rows: sweepRows(AXIS, measurements, columns, statistic),
  };
};

describe('branch sweep table', () => {
  it('builds one row per condition value with a value, an unsuccessful point and a condition without a record', () => {
    const { rows } = sweep([
      record('Alpha', [
        ok(1, 0.01),
        { id: 'commit:rows=10', verb: 'commit', status: 'unsupported' },
      ]),
      record('Beta', [ok(1, 0.04), ok(10, 0.02)]),
    ]);
    expect(rows.map((row) => [row.key, row.head])).toEqual([
      ['1', '1'],
      ['10', '10'],
      ['100', '100'],
      ['1000', '1,000'],
    ]);
    expect(rows[0]!.cells).toMatchObject([
      { kind: 'value', level: 5, fastest: true },
      { kind: 'value', level: 1, fastest: false },
    ]);
    // A lone successful value takes no color. The unsupported point has no value on the scale.
    expect(rows[1]!.cells).toMatchObject([
      { kind: 'na' },
      { kind: 'value', level: undefined, fastest: false },
    ]);
    expect(rows[2]!.cells).toEqual([{ kind: 'missing' }, { kind: 'missing' }]);
  });

  it('keeps a plain tile for a timed point without the chosen statistic', () => {
    const { rows } = sweep(
      [
        record('Alpha', [ok(1, 0.01, 0.02)]),
        record('Beta', [ok(1, 0.04, 0.05)]),
        record('Gamma', [ok(1, 0.03)]),
      ],
      'mean',
    );
    expect(rows[0]!.cells).toMatchObject([
      { kind: 'value', level: 5, fastest: true },
      { kind: 'value', level: 1, fastest: false },
      { kind: 'value', level: undefined, fastest: false },
    ]);
  });

  it('gives each execution mode and repetition protocol its own scale', () => {
    const { columns, rows } = sweep([
      record('Alpha', [ok(1, 0.01)]),
      record('Beta', [ok(1, 0.04)]),
      record('Gamma', [ok(1, 5)], { native_only: true }),
      record('Delta', [ok(1, 9)], { native_only: true }),
      record('Epsilon', [ok(1, 0.001)], { reps: 30 }),
    ]);
    const cellOf = (system: string) =>
      rows[0]!.cells[
        columns.findIndex((column) => column.record.system === system)
      ];
    expect(cellOf('Alpha')).toMatchObject({ level: 5, fastest: true });
    expect(cellOf('Beta')).toMatchObject({ level: 1, fastest: false });
    // 5 s is the fastest native-only run, although every simulation run is faster.
    expect(cellOf('Gamma')).toMatchObject({ level: 5, fastest: true });
    expect(cellOf('Delta')).toMatchObject({ level: 1, fastest: false });
    // The only run of its protocol compares with nothing, although it is the fastest of all.
    expect(cellOf('Epsilon')).toMatchObject({
      level: undefined,
      fastest: false,
    });
  });

  it('keeps a one-sample smoke beside the full run of the same system and machine, whichever is newer', () => {
    const smoke = (started: string) =>
      record(
        'Alpha',
        [
          {
            id: 'commit:rows=1',
            verb: 'commit',
            status: 'ok',
            failed: 0,
            latency: { n: 1, p50: 0.5 },
            reps: [{ status: 'OK', latency: 0.5 }],
          },
        ],
        { reps: 1, warmup: 0, started, source: `smoke-${started}.json` },
      );
    for (const started of [
      '2026-11-24T10:00:00+00:00',
      '2026-11-26T10:00:00+00:00',
    ]) {
      const { columns, rows } = sweep([
        record('Alpha', [ok(1, 0.01)]),
        smoke(started),
      ]);
      expect(sweepColumnHeads(columns).map((head) => head.meta)).toEqual([
        'v1.0 · 10 runs',
        'v1.0 · 1 run',
      ]);
      // Neither column is colored or marked fastest against the other protocol.
      expect(rows[0]!.cells).toMatchObject([
        { kind: 'value', level: undefined, fastest: false },
        { kind: 'value', level: undefined, fastest: false },
      ]);
      const [, single] = rows[0]!.cells;
      expect(
        single!.kind === 'value' && branchLatency(single.subject.point),
      ).toEqual({ samples: [0.5], count: 1, median: 0.5, mean: 0.5 });
    }
  });

  it('names what tells one column from another only where the columns differ', () => {
    const same = columnsFor(
      measurementsFor(
        [record('Alpha', [ok(1, 0.01)]), record('Beta', [ok(1, 0.04)])],
        [AXIS],
      ),
    );
    expect(sharedProtocolSummary(same)).toBe(
      '10 timed repetitions after 3 warm-ups',
    );
    expect(sweepColumnHeads(same).map((head) => head.meta)).toEqual([
      'v1.0',
      'v1.0',
    ]);

    const mixed = columnsFor(
      measurementsFor(
        [
          record('Alpha', [ok(1, 0.01)]),
          record('Alpha', [ok(1, 0.02)], { machine: 'bench-02', reps: 30 }),
        ],
        [AXIS],
      ),
    );
    expect(sharedProtocolSummary(mixed)).toBeNull();
    expect(sweepColumnHeads(mixed)).toMatchObject([
      {
        system: 'Alpha',
        meta: 'v1.0 · bench-01 · 10 runs',
        label:
          'Alpha v1.0, Simulation enabled, bench-01, 10 timed repetitions after 3 warm-ups',
      },
      { meta: 'v1.0 · bench-02 · 30 runs' },
    ]);

    const multiVersion = columnsFor(
      measurementsFor(
        [
          record('Doltgres', [ok(1, 0.02)], {
            version: '1.10.0',
            source: 'dolt/verbs/v110.json',
          }),
          record('Doltgres', [ok(1, 0.03)], {
            version: '1.4.0',
            source: 'dolt/verbs/v14.json',
          }),
          record('Doltgres', [ok(1, 0.01)], {
            version: '1.5.0',
            source: 'dolt/verbs/v15.json',
          }),
        ],
        [AXIS],
      ),
    );
    expect(sweepColumnHeads(multiVersion).map((head) => head.meta)).toEqual([
      'v1.4.0',
      'v1.5.0',
      'v1.10.0',
    ]);
  });

  it('builds one W = 1 baseline row per branch operation and separates protocols and recorded parameters', () => {
    const scaleGrid: readonly VerbAxis[] = [
      {
        verb: 'branch',
        name: 'scale',
        label: 'data size (warehouses)',
        values: [1, 2, 4, 8],
      },
      {
        verb: 'commit',
        name: 'scale',
        label: 'data size (warehouses)',
        values: [1, 2, 4, 8],
      },
      {
        verb: 'commit',
        name: 'rows',
        label: 'rows changed',
        values: [1, 100],
      },
    ];
    const records = [
      record('Alpha', [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.01 },
          params: { scale: 1, live: 1 },
        },
        {
          id: 'commit:scale=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.02 },
          params: { scale: 1, rows: 100 },
        },
      ]),
      record('Beta', [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.04 },
          params: { scale: 1, live: 1 },
        },
        {
          id: 'commit:scale=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.005 },
          params: { scale: 1, rows: 1 },
        },
      ]),
    ];
    const measurements = measurementsFor(records, scaleGrid);
    const columns = columnsFor(measurements);
    const rows = baselineRows(measurements, columns, scaleGrid, 'median');
    expect(rows.map((row) => row.operation)).toEqual([
      'branch',
      'commit',
      'reset',
      'diff',
      'merge',
      'rebase',
      'revert',
      'delete',
    ]);
    // Matching W = 1 parameters share a heat scale.
    expect(rows[0]!.cells).toMatchObject([
      { kind: 'value', level: 5, fastest: true },
      { kind: 'value', level: 1, fastest: false },
    ]);
    // Different recorded row counts (100 vs. 1) stay in separate heat scales.
    expect(rows[1]!.cells).toMatchObject([
      { kind: 'value', level: undefined, fastest: false },
      { kind: 'value', level: undefined, fastest: false },
    ]);
    // Unrecorded operations show missing cells.
    expect(rows[2]!.cells).toEqual([{ kind: 'missing' }, { kind: 'missing' }]);
  });

  it('preserves full-comparison heat shading and fastest highlights when visible columns are filtered by search', () => {
    const scaleGrid: readonly VerbAxis[] = [
      {
        verb: 'branch',
        name: 'scale',
        label: 'data size (warehouses)',
        values: [1, 2],
      },
    ];
    const records = [
      record('Alpha', [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.01 },
          params: { scale: 1, live: 1 },
        },
      ]),
      record('Beta', [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.04 },
          params: { scale: 1, live: 1 },
        },
      ]),
    ];
    const measurements = measurementsFor(records, scaleGrid);
    const allColumns = columnsFor(measurements);
    const betaOnly = allColumns.filter(
      (column) => column.record.system === 'Beta',
    );
    const sweepFiltered = sweepRows(
      scaleGrid[0]!,
      measurements,
      betaOnly,
      'median',
      allColumns,
    );
    expect(sweepFiltered[0]!.cells).toMatchObject([
      { kind: 'value', level: 1, fastest: false },
    ]);
    const baselineFiltered = baselineRows(
      measurements,
      betaOnly,
      scaleGrid,
      'median',
      allColumns,
    );
    expect(baselineFiltered[0]!.cells).toMatchObject([
      { kind: 'value', level: 1, fastest: false },
    ]);
  });
});

describe('data operations table', () => {
  const dataRecord = (
    system: string,
    points: DataOpsRecord['points'],
  ): DataOpsRecord => ({
    system,
    machine: 'bench-01',
    source: `${system}/dataops/bb_00000001.json`,
    version: '1.0',
    hosted: 'no',
    tags: [],
    execution_profile: 'local_single_host',
    run_id: 'bb_00000001',
    date: '2026-11-25',
    started: '2026-11-25T10:00:00+00:00',
    commit: '2'.repeat(40),
    engine_commit: '1'.repeat(40),
    workload: {
      dataset: 'sample',
      table: 'orders',
      operations: ['point_read', 'range_update'],
      clients: [1, 4],
      range_size: 10,
      calls_per_client: 50,
      warmup_calls_per_client: 5,
    },
    points,
  });
  const point = (
    operation: string,
    clients: number,
    successful: number,
    p50: number | null,
  ): DataOpsRecord['points'][number] => ({
    id: `${operation}:clients=${clients}`,
    operation,
    clients,
    range_size: null,
    intended: 50 * clients,
    successful,
    failed: 50 * clients - successful,
    interval_sec: 1,
    throughput_ops_per_sec: successful,
    latency: p50 === null ? null : { n: successful, p50 },
  });

  it('splits single-client and concurrent lanes and keeps failed, partial-failure, and absent points off the heat scale', () => {
    const lanes = dataOpsLanes(
      [
        dataRecord('Alpha', [
          point('point_read', 1, 50, 0.001),
          point('point_read', 4, 0, null),
          point('range_update', 4, 150, 0.0005),
        ]),
        dataRecord('Beta', [
          point('point_read', 1, 50, 0.004),
          point('range_update', 4, 200, 0.008),
        ]),
      ],
      'median',
    );
    expect(lanes.map((lane) => [lane.kind, lane.clientsLabel])).toEqual([
      ['single', '1 client'],
      ['concurrent', '4 clients'],
    ]);

    const [singleLane, concurrentLane] = lanes;
    expect(
      singleLane!.groups[0]!.rows.map((row) => [row.key, row.head]),
    ).toEqual([
      ['point_read', 'Point read'],
      ['range_update', 'Range update'],
    ]);
    expect(singleLane!.groups[0]!.rows[0]!.cells).toMatchObject([
      { kind: 'value', level: 5, fastest: true },
      { kind: 'value', level: 1, fastest: false },
    ]);
    expect(singleLane!.groups[0]!.rows[1]!.cells).toEqual([
      { kind: 'missing' },
      { kind: 'missing' },
    ]);

    expect(concurrentLane!.groups[0]!.rows[0]!.cells).toMatchObject([
      { kind: 'na' },
      { kind: 'missing' },
    ]);
    // Alpha had 50 failed calls on range_update at 4 clients, so it must not receive fastest-run shading.
    expect(concurrentLane!.groups[0]!.rows[1]!.cells).toMatchObject([
      { kind: 'value', level: undefined, fastest: false },
      { kind: 'value', level: undefined, fastest: false },
    ]);
  });
});

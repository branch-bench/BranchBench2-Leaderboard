import { describe, expect, it } from 'vitest';
import type { VerbRecord } from '../macrobench/types';
import { columnsFor, measurementsFor, type VerbAxis } from './model';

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
];

const record = (changes: Partial<VerbRecord> = {}): VerbRecord => ({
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
});

import { expect, it } from 'vitest';
import {
  normalizeDataOpsPoint,
  normalizeDataOpsRecords,
  normalizeRecords,
} from './normalize';
import type { DataOpsPoint, DataOpsRecord } from './types';

it('normalizes legacy execution profiles once without changing published records', () => {
  const raw: readonly {
    readonly system: string;
    readonly execution_profile?: string;
  }[] = [
    { system: 'Legacy' },
    { system: 'Separated', execution_profile: 'paper_separated_vms' },
  ];
  const normalized = normalizeRecords(raw);
  expect(normalized.map((record) => record.execution_profile)).toEqual([
    'local_single_host',
    'paper_separated_vms',
  ]);
  expect(raw[0].execution_profile).toBeUndefined();
  expect(normalized[1]).not.toBe(raw[1]);
});

it('normalizes zero-success data-operation points to null latency and throughput', () => {
  const zeroPoint: DataOpsPoint = {
    id: 'range_update:clients=4',
    operation: 'range_update',
    clients: 4,
    range_size: 100,
    intended: 400,
    successful: 0,
    failed: 400,
    interval_sec: 1.5,
    throughput_ops_per_sec: 0,
    latency: { n: 0 },
    samples_sec: [],
    storage: null,
  };
  const okPoint: DataOpsPoint = {
    id: 'point_read:clients=1',
    operation: 'point_read',
    clients: 1,
    range_size: null,
    intended: 10,
    successful: 10,
    failed: 0,
    interval_sec: 0.1,
    throughput_ops_per_sec: 100,
    latency: { n: 10, p50: 0.002, mean: 0.002 },
    samples_sec: Array.from({ length: 10 }, () => 0.002),
    storage: null,
  };
  const normalizedPoint = normalizeDataOpsPoint(zeroPoint);
  expect(normalizedPoint.latency).toBeNull();
  expect(normalizedPoint.throughput_ops_per_sec).toBeNull();
  expect(normalizedPoint.samples_sec).toEqual([]);
  expect(normalizeDataOpsPoint(okPoint)).toBe(okPoint);

  const rawRecord: Omit<DataOpsRecord, 'execution_profile'> = {
    system: 'Dolt',
    machine: 'bench-01',
    source: 'dolt/dataops/20261128/bb_00000001.json',
    version: '1.0',
    hosted: 'no',
    tags: [],
    run_id: 'bb_00000001',
    date: '2026-11-28',
    started: '2026-11-28T10:00:00+00:00',
    commit: '1'.repeat(40),
    engine_commit: '2'.repeat(40),
    workload: {
      dataset: 'db_setup/ch_benchmark_seed.sql',
      table: 'item',
      operations: ['point_read', 'range_update'],
      clients: [1, 4],
      range_size: 100,
      calls_per_client: 100,
      warmup_calls_per_client: 10,
    },
    points: [okPoint, zeroPoint],
  };
  const [normalizedRecord] = normalizeDataOpsRecords([rawRecord]);
  expect(normalizedRecord.execution_profile).toBe('local_single_host');
  expect(normalizedRecord.points[0].latency).toEqual(okPoint.latency);
  expect(normalizedRecord.points[1].latency).toBeNull();
  expect(normalizedRecord.points[1].throughput_ops_per_sec).toBeNull();
});

import { describe, expect, it } from 'vitest';
import type { Bootstrap } from '../data/types';
import { matchesFilters } from '../domain/filter';
import { SCENARIOS } from '../features/macrobench/definitions';
import type { DataOpsRecord } from '../features/microbench/dataops-model';
import { appReducer, initialState } from './state';

const dataRecord: DataOpsRecord = {
  system: 'Doltgres',
  machine: 'data-only-box',
  source: 'dolt/dataops/20261127/bb_00000001.json',
  version: '1.4.0',
  hosted: 'no',
  tags: [],
  execution_profile: 'local_single_host',
  run_id: 'bb_00000001',
  date: '2026-11-27',
  started: '2026-11-27T12:00:00+00:00',
  commit: '0'.repeat(40),
  engine_commit: '1'.repeat(40),
  workload: {
    dataset: 'db_setup/ch_benchmark_seed.sql',
    table: 'item',
    operations: ['point_read'],
    clients: [1],
    range_size: 100,
    calls_per_client: 200,
    warmup_calls_per_client: 20,
  },
  points: [],
};

describe('microbenchmark filters', () => {
  it('start switched on for a system that only the data-operation lane measured', () => {
    const bootstrap: Bootstrap = {
      phase: 'local',
      macroCampaigns: [],
      macroExcluded: [],
      macroArchive: [],
      verbs: [],
      verbsGrid: [],
      verbsExcluded: [],
      dataOps: [dataRecord],
      dataOpsExcluded: [],
      macroSuite: { scenarios: SCENARIOS },
    };
    const { micro } = initialState(bootstrap);
    expect(micro.filters.systems).toEqual({ Doltgres: true });
    expect(micro.filters.machines).toEqual({ 'data-only-box': true });
    expect(matchesFilters(dataRecord, micro.filters)).toBe(true);
    expect(micro.statistic).toBe('median');
    expect(micro.operation).toBe('');
    expect(micro.condition).toBe('');
    expect(micro.figure3).toBe('');

    const reduce = appReducer(bootstrap);
    const updated = reduce(initialState(bootstrap), {
      type: 'microView',
      patch: {
        statistic: 'mean',
        operation: 'branch',
        condition: 'live',
        figure3: 'branch:live',
      },
    });
    expect(updated.micro).toMatchObject({
      statistic: 'mean',
      operation: 'branch',
      condition: 'live',
      figure3: 'branch:live',
    });
  });
});

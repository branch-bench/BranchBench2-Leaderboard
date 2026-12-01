import { describe, expect, it } from 'vitest';
import type { Bootstrap } from '../data/types';
import { clearFilters, matchesFilters } from '../domain/filter';
import { matchesSearch } from '../domain/search';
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
    expect(micro.simulation).toBe(true);
    expect(micro.operation).toBe('');
    expect(micro.condition).toBe('');

    const reduce = appReducer(bootstrap);
    const updated = reduce(initialState(bootstrap), {
      type: 'microView',
      patch: {
        statistic: 'mean',
        simulation: false,
        operation: 'branch',
        condition: 'live',
      },
    });
    expect(updated.micro).toMatchObject({
      statistic: 'mean',
      simulation: false,
      operation: 'branch',
      condition: 'live',
    });
  });

  it('matches displayed version, host CPU, hosting, profile, and required capabilities', () => {
    const dolt: DataOpsRecord = {
      ...dataRecord,
      system: 'Dolt',
      version: '2.4.2',
      tags: ['Go', 'MySQL protocol', 'Git-style branches'],
      environment: { cpu: 'Apple M5', cpus: 10, memory_bytes: 32 * 2 ** 30 },
    };
    const doltgres: DataOpsRecord = {
      ...dataRecord,
      system: 'Doltgres',
      version: '1.4.0',
      tags: ['Go', 'Postgres protocol', 'Git-style branches'],
      environment: { cpu: 'Apple M5', cpus: 10, memory_bytes: 32 * 2 ** 30 },
    };
    expect(matchesSearch(dolt, 'v2.4.2')).toBe(true);
    expect(matchesSearch(dolt, 'Apple M5')).toBe(true);
    expect(matchesSearch(dolt, 'Self-hosted')).toBe(true);
    expect(matchesSearch(dolt, 'Driver and server')).toBe(true);
    expect(matchesSearch(doltgres, 'v2.4.2')).toBe(false);

    const bootstrap: Bootstrap = {
      phase: 'local',
      macroCampaigns: [],
      macroExcluded: [],
      macroArchive: [],
      verbs: [],
      verbsGrid: [],
      verbsExcluded: [],
      dataOps: [dolt, doltgres],
      dataOpsExcluded: [],
      macroSuite: { scenarios: SCENARIOS },
    };
    const filters = initialState(bootstrap).micro.filters;
    expect(matchesFilters(dolt, filters)).toBe(true);
    expect(matchesFilters(doltgres, filters)).toBe(true);
    const mysqlOnly = {
      ...filters,
      tags: { ...filters.tags, 'MySQL protocol': true },
    };
    expect(matchesFilters(dolt, mysqlOnly)).toBe(true);
    expect(matchesFilters(doltgres, mysqlOnly)).toBe(false);
    expect(matchesFilters(doltgres, clearFilters(mysqlOnly))).toBe(true);
  });
});

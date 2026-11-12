import { describe, expect, it } from 'vitest';
import {
  logTicks,
  measurementRows,
  microContext,
  missingText,
  pick,
  ratioOf,
} from './domain';
import { operationGuide } from './guides';
import { operationScenes } from './scenes';
import type { MicroRecord, OperationKey, Suite, Timing, Tries } from './types';

const keys: OperationKey[] = [
  'time_to_first_query',
  'branch_create',
  'branch_connect',
  'read',
  'range_read',
  'insert',
  'update',
  'range_update',
];
const suite: Suite = {
  suite: 'test',
  seed: 7,
  tries: 3,
  table: 'item',
  chain_length: 4,
  range_size: 100,
  rows: keys.map((op) => ({
    op,
    batch:
      op === 'branch_connect'
        ? 100
        : op === 'range_read' || op === 'range_update'
          ? 200
          : 1000,
  })),
  dataset: {
    path: 'seed.sql',
    sha256: 'dataset-hash',
    row_counts: { item: 1000, region: 5 },
  },
};
const all = new Set(keys);
function record(
  system: string,
  times: readonly Timing[],
  extras: Partial<MicroRecord> = {},
): MicroRecord {
  return {
    system,
    machine: 'test-host',
    hosted: 'no',
    execution_profile: 'local_single_host',
    source: `${system}/result.json`,
    tags: [],
    version: '1',
    date: '2026-11-11',
    result: times.map((time) => [time, time, time] as Tries),
    load_time: 10,
    provision_time: 100,
    ...extras,
  };
}
const times = (value: Timing) => Array.from({ length: 8 }, () => value);

describe('microbenchmark calculations', () => {
  it('requires both repeats and does not substitute first try', () => {
    expect(pick([1, 3, 2], 'first')).toBe(1);
    expect(pick([1, 3, 2], 'best')).toBe(2);
    expect(pick([1, null, 2], 'best')).toBeNull();
    expect(pick([null, 3, 2], 'first')).toBeNull();
    expect(pick([null, 3, 2], 'best')).toBe(2);
  });
  it('uses a shifted ratio for workloads but no shift for load', () => {
    const rows = measurementRows(suite, 'first');
    expect(ratioOf(rows[0], 0.02, 0.01)).toBeCloseTo(1.5);
    expect(ratioOf(rows[8], 20, 10)).toBe(2);
    expect(ratioOf(rows[0], null, 0.01)).toBeNull();
  });
  it('reproduces the original first-query, read/write and load baseline', () => {
    const fast = record('Tagless', times(0.03), { load_time: 0.03 });
    const slow = record('Measured', times(0.06), { load_time: 0.06 });
    for (const mode of ['first', 'best'] as const) {
      const context = microContext(suite, mode, all, [slow, fast]);
      expect(context.scores.branch.scored.map((hit) => hit.score)).toEqual([
        1, 1.7499999999999998,
      ]);
      expect(context.scores.data.scored[0].score).toBe(1);
      expect(context.scores.data.scored[1].score).toBeCloseTo(1.75);
      expect(context.scores.load.scored.map((hit) => hit.score)).toEqual([
        1, 2,
      ]);
    }
  });
  it('uses the geometric mean of selected data-workload ratios only', () => {
    const a = record('A', times(1));
    const b = record('B', [1, 100, 100, 2, 4, 8, 16, 32]);
    const context = microContext(
      suite,
      'first',
      new Set(['read', 'range_read']),
      [a, b],
    );
    expect(context.counted.data.map((row) => row.op)).toEqual([
      'read',
      'range_read',
    ]);
    expect(
      context.scores.data.scored.find((hit) => hit.e === b)?.score,
    ).toBeCloseTo(Math.sqrt((2.01 / 1.01) * (4.01 / 1.01)));
    expect(context.scores.branch.scored.find((hit) => hit.e === b)?.score).toBe(
      1,
    );
    expect(context.scores.load.scored.find((hit) => hit.e === b)?.score).toBe(
      1,
    );
  });
  it('drops a workload absent in every record without ranking incomplete records', () => {
    const a = record('A', [1, 1, 1, 1, null, 1, 1, 1]);
    const b = record('B', [1, 1, 1, null, null, 1, 1, 1]);
    const context = microContext(suite, 'first', all, [a, b]);
    expect(context.scores.data.dropped.map((row) => row.op)).toEqual([
      'range_read',
    ]);
    expect(context.scores.data.scored.map((hit) => hit.e.system)).toEqual([
      'A',
    ]);
    expect(context.ranks.data.has(b)).toBe(false);
    expect(missingText(context.scores.data, b)).toBe('missing Point read');
  });
  it('uses competition ranks on unrounded values and keeps provisioning out', () => {
    const a = record('A', times(1), { provision_time: 1000 });
    const b = record('B', times(1), { provision_time: 0.001 });
    const c = record('C', times(2));
    const context = microContext(suite, 'first', all, [a, b, c]);
    expect([...context.ranks.branch.values()]).toEqual([1, 1, 3]);
    expect(context.counted.load.map((row) => row.op)).toEqual(['load']);
    expect(context.scores.load.scored.map((hit) => hit.score)).toEqual([
      1, 1, 1,
    ]);
  });
  it('has no fabricated scores when there are no measurements', () => {
    const empty = record('Missing', times(null), { load_time: null });
    const context = microContext(suite, 'first', all, [empty]);
    expect(context.scores.branch.scored).toEqual([]);
    expect(context.scores.data.scored).toEqual([]);
    expect(missingText(context.scores.branch, empty)).toBe('no measurements');
  });
  it('keeps all operation guides and diagrams tied to suite parameters', () => {
    const rows = measurementRows(suite, 'first'),
      scenes = operationScenes(suite);
    for (const row of rows) {
      const guide = operationGuide(suite, row);
      expect(guide.steps.length).toBeGreaterThan(0);
      expect(guide.timing.some(([label]) => label === 'Included')).toBe(true);
      expect(guide.source.startsWith('https://github.com/branch-bench/')).toBe(
        true,
      );
      expect(scenes[row.op].items.length).toBeGreaterThan(0);
    }
    expect(
      operationGuide(
        suite,
        rows.find((row) => row.op === 'range_read')!,
      ).code,
    ).toContain('WHERE i_id >= :first_key');
    expect(
      operationGuide(
        suite,
        rows.find((row) => row.op === 'branch_connect')!,
      ).code,
    ).toContain('repeat 100 times');
  });
  it('keeps logarithmic ticks readable and starts at the fastest ratio', () => {
    const ticks = logTicks(21);
    expect(ticks[0]).toBe(1);
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(21);
  });
});

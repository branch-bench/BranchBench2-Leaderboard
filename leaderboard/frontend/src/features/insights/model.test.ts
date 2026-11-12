import { describe, expect, it } from 'vitest';
import {
  callTimeEntries,
  insightLogTicks,
  outcomeEntries,
  repeatEntries,
  timingEntries,
} from './model';
import type { MacroRecord, OutcomeStatus } from '../macrobench/types';
import type { MeasurementRow, MicroRecord } from '../microbench/types';

function campaign(status: OutcomeStatus = 'verified'): MacroRecord {
  const outcome =
    status === 'verified'
      ? ({ status, completion_sec: 12, reasons: [] } as const)
      : { status, reasons: [] };
  return {
    system: 'Database',
    machine: 'host',
    source: 'db/campaign.json',
    folder: 'db',
    hosted: 'no',
    execution_profile: 'local_single_host',
    tags: [],
    version: '1',
    campaign_id: 'campaign-1',
    group: 'cohort',
    preset: 'full',
    native_only: true,
    commit: 'commit',
    started: '2026-11-11',
    attempts: {
      rl_env: {
        attempt_id: 'attempt',
        source: 'db/attempt.json',
        date: '2026-11-11',
        outcome,
        evidence: {
          op_status_counts: {
            BRANCH: { ok: 2, failed: 0, unsupported: 0, ok_seconds: 0.3 },
            COMMIT: { ok: 3, failed: 0, unsupported: 0, ok_seconds: 0.7 },
            EXEC: { ok: 4, failed: 0, unsupported: 0, ok_seconds: 3.2 },
            READ: { ok: 4, failed: 0, unsupported: 0, ok_seconds: 3.2 },
          },
        },
      },
    },
  };
}
function micro(): MicroRecord {
  return {
    system: 'Database',
    machine: 'host',
    source: 'db/run.json',
    hosted: 'no',
    execution_profile: 'local_single_host',
    tags: [],
    version: '1',
    date: '2026-11-11',
    load_time: 1,
    provision_time: 1,
    result: [[1, 0.4, 0.5]],
  };
}
describe('insight record projections', () => {
  it('keeps successful operation-call totals separate from nested SQL and wall time', () => {
    const entry = callTimeEntries([campaign()], 'rl_env')[0];
    expect(entry.values).toEqual([1, 3.2]);
    expect(entry.summary).toBe('4.200s');
    expect(
      entry.values.reduce<number>((sum, value) => sum + (value ?? 0), 0),
    ).not.toBe(12);
  });
  it('keeps a failed workflow missing instead of drawing a partial or zero duration', () => {
    const failed = campaign('failed');
    expect(timingEntries([failed], 'rl_env')[0].values).toEqual([null]);
    expect(callTimeEntries([failed], 'rl_env')[0].values).toEqual([null, null]);
    expect(callTimeEntries([failed], 'rl_env')[0].summary).toBe('Failed');
  });
  it('orders measured timings ahead of failures and marks only a compared fastest result', () => {
    const good = campaign(),
      failed = campaign('timed_out');
    const timed = timingEntries([failed, good], 'rl_env');
    expect(timed.map((entry) => entry.values[0])).toEqual([12, null]);
    expect(timed[0].fastest).toBe(false);
    expect(
      timingEntries([good, { ...good, source: 'second' }], 'rl_env').map(
        (entry) => entry.fastest,
      ),
    ).toEqual([true, true]);
  });
  it('uses both repeats and preserves null first attempts', () => {
    const first = micro(),
      failed = {
        ...first,
        source: 'second',
        result: [[null, 0.4, null] as const],
      };
    const row: MeasurementRow = {
      op: 'read',
      label: 'Point read',
      title: '',
      shift: 0.01,
      value: (record) => record.result[0][0],
    };
    const timed = timingEntries([failed, first], 'read', row);
    expect(repeatEntries(timed, 0).map((entry) => entry.values)).toEqual([
      [1, 0.4],
      [null, null],
    ]);
  });
  it('counts outcomes across workflows without introducing an aggregate performance score', () => {
    const record = campaign(),
      base = record.attempts.rl_env;
    const result = {
      ...record,
      attempts: {
        ...record.attempts,
        incomplete: {
          ...base,
          outcome: { status: 'incomplete', reasons: [] } as const,
        },
        failed: {
          ...base,
          outcome: { status: 'failed', reasons: [] } as const,
        },
        timeout: {
          ...base,
          outcome: { status: 'timed_out', reasons: [] } as const,
        },
      },
    };
    const entry = outcomeEntries(
      [result],
      ['rl_env', 'incomplete', 'failed', 'timeout'],
    )[0];
    expect(entry.values).toEqual([1, 1, 1, 1]);
    expect(entry.summary).toBe('1 / 4');
    expect(entry.description).toContain('Incomplete or unsupported: 1');
  });
  it('thins logarithmic scatter ticks while preserving the full axis extent', () => {
    const ticks = insightLogTicks(130000);
    expect(ticks[0]).toBe(1);
    expect(ticks.at(-1)).toBeGreaterThan(130000);
    expect(ticks.length).toBeLessThanOrEqual(6);
  });
});

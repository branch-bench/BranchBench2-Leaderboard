import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import { describe, expect, it } from 'vitest';
import {
  analysisWorkerTime,
  campaignSlots,
  checkCounts,
  checkSummary,
  completion,
  groupStats,
  opCounts,
  outcomeLabel,
  workCounts,
  workSummary,
} from './domain';
import type { Attempt, MacroRecord } from './types';
import { scenarioName, workflow, workflowKeys } from './definitions';

function attempt(patch: Partial<Attempt> = {}): Attempt {
  return {
    attempt_id: 'attempt',
    date: '2026-11-11',
    source: 'attempt.json',
    outcome: {
      status: 'verified',
      reasons: [],
      completion_sec: 10,
      setup_sec: 1,
    },
    ...patch,
  };
}
function campaign(
  id: string,
  entry = attempt(),
  patch: Partial<MacroRecord> = {},
): MacroRecord {
  return {
    system: id,
    folder: id,
    machine: 'host',
    version: '1',
    source: `${id}.json`,
    hosted: 'no',
    execution_profile: 'local_single_host',
    tags: [],
    campaign_id: id,
    group: 'cohort',
    preset: 'full',
    native_only: false,
    commit: 'commit',
    started: '2026-11-11',
    attempts: Object.fromEntries(
      KNOWN_WORKFLOW_KEYS.map((key) => [key, entry]),
    ) as Record<(typeof KNOWN_WORKFLOW_KEYS)[number], Attempt>,
    ...patch,
  };
}

describe('macro outcomes and ranks', () => {
  it('keeps upstream scenarios without inventing descriptions or diagrams', () => {
    const scenarios = {
      ...Object.fromEntries(KNOWN_WORKFLOW_KEYS.map((key) => [key, key])),
      s7_new: 'S7 New scenario',
      s8_new: 'S8 Another',
      s9_new: 'S9 Third',
    };
    expect(workflowKeys(scenarios)).toHaveLength(9);
    expect(workflowKeys({})).toEqual(KNOWN_WORKFLOW_KEYS);
    expect(scenarioName('s8_new', scenarios)).toBe('S8 Another');
    expect(scenarioName('rl_env', scenarios)).toBe('S1 Agentic RL environment');
    expect(workflow('s8_new', scenarios)).toEqual({
      name: 'S8 Another',
      head: ['S8 Another'],
      caption: '',
      summary: '',
      steps: [],
      settings: [],
      terms: [],
      story: '',
      ops: [],
      alt: '',
      summaryDiagram: null,
      diagram: null,
    });
  });
  it('ranks only verified completion times and preserves competition ties', () => {
    const fast = campaign(
      'fast',
      attempt({
        outcome: { status: 'verified', reasons: [], completion_sec: 2 },
      }),
    );
    const tie = campaign(
      'tie',
      attempt({
        outcome: { status: 'verified', reasons: [], completion_sec: 2 },
      }),
    );
    const slow = campaign(
      'slow',
      attempt({
        outcome: { status: 'verified', reasons: [], completion_sec: 4 },
      }),
    );
    const failed = campaign(
      'failed',
      attempt({
        outcome: {
          status: 'failed',
          reasons: ['worker failed'],
          elapsed_sec: 1,
        },
      }),
    );
    const stats = groupStats([slow, failed, fast, tie], 'rl_env');
    expect(completion(failed, 'rl_env')).toBeNull();
    expect(stats.timed.map((value) => value.campaign.system)).toEqual([
      'fast',
      'tie',
      'slow',
    ]);
    expect([
      stats.rank.get(fast),
      stats.rank.get(tie),
      stats.rank.get(slow),
      stats.rank.get(failed),
    ]).toEqual([1, 1, 3, undefined]);
  });
  it('names unsupported incomplete attempts without treating them as timings', () => {
    const entry = attempt({
      outcome: { status: 'incomplete', reasons: [], elapsed_sec: 10 },
      evidence: { unsupported_ops: ['rebase: native path', 'rebase: retry'] },
    });
    expect(outcomeLabel(entry)).toBe('Unsupported');
    expect(completion(campaign('unsupported', entry), 'rl_env')).toBeNull();
  });
  it('keeps profiles and operation modes in separate history slots', () => {
    const first = campaign('new', undefined, { folder: 'db' }),
      older = campaign('old', undefined, { folder: 'db' });
    const native = campaign('native', undefined, {
      folder: 'db',
      native_only: true,
    });
    const remote = campaign('remote', undefined, {
      folder: 'db',
      execution_profile: 'paper_separated_vms',
    });
    const slots = [
      ...campaignSlots([first, older, native, remote], () => 'host').values(),
    ];
    expect(
      slots.map((slot) => slot.map((record) => record.campaign_id)),
    ).toEqual([['new', 'old'], ['native'], ['remote']]);
  });
});

describe('raw evidence validation', () => {
  it('keeps unfinished units separate from succeeded, failed, and skipped units', () => {
    const entry = attempt({
      evidence: { work: { expected: 8, succeeded: 3, failed: 1, skipped: 2 } },
    });
    expect(workCounts(entry.evidence)).toEqual({
      expected: 8,
      succeeded: 3,
      failed: 1,
      skipped: 2,
    });
    expect(workSummary(entry).sub).toBe('1 failed, 2 skipped, 2 not finished');
    expect(
      workCounts({
        work: { expected: 2, succeeded: 3, failed: 0, skipped: 0 },
      }),
    ).toBeNull();
  });
  it('rejects check totals that disagree with the detailed check results', () => {
    const invariants = {
      enabled: true,
      checked: 2,
      passed: 1,
      failed: 1,
      not_applicable: 1,
      results: [
        { name: 'ok', passed: true },
        { name: 'failed', passed: false },
        { name: 'optional', passed: null },
      ],
    };
    expect(checkCounts({ invariants })?.not_applicable).toBe(1);
    expect(
      checkCounts({ invariants: { ...invariants, passed: 2, failed: 0 } }),
    ).toBeNull();
    expect(
      checkCounts({ invariants: { ...invariants, results: ['malformed'] } }),
    ).toBeNull();
    expect(
      checkSummary(
        attempt({
          evidence: { invariants: { ...invariants, enabled: false } },
        }),
      ).value,
    ).toBe('Disabled');
  });
  it('accepts bounded samples above 400 only when sampled tallies fit the declared totals', () => {
    const results = Array.from({ length: 400 }, (_, index) => ({
      name: `check ${index}`,
      passed: true,
    }));
    const invariants = {
      enabled: true,
      checked: 401,
      passed: 401,
      failed: 0,
      not_applicable: 0,
      results,
    };
    expect(checkCounts({ invariants })?.checked).toBe(401);
    expect(
      checkCounts({ invariants: { ...invariants, results: results.slice(1) } }),
    ).toBeNull();
    expect(
      checkCounts({ invariants: { ...invariants, passed: 399, failed: 2 } }),
    ).toBeNull();
  });
  it('discards all operation counts if one entry is malformed', () => {
    const valid = { ok: 2, failed: 0, unsupported: 0, ok_seconds: 4 };
    expect(
      opCounts(attempt({ evidence: { op_status_counts: { BRANCH: valid } } })),
    ).toEqual({ BRANCH: valid });
    expect(
      opCounts(
        attempt({
          evidence: {
            op_status_counts: {
              BRANCH: valid,
              EXEC: { ...valid, ok_seconds: -1 },
            },
          },
        }),
      ),
    ).toBeNull();
  });
});

describe('worker time', () => {
  it('reads worker time from the evidence and never derives it from successful-call totals', () => {
    const counts = {
      BRANCH: { ok: 1, failed: 0, unsupported: 0, ok_seconds: 3 },
      EXEC: { ok: 2, failed: 0, unsupported: 0, ok_seconds: 8 },
    };
    expect(
      analysisWorkerTime(
        campaign('db', attempt({ evidence: { op_status_counts: counts } })),
        'rl_env',
      ),
    ).toBeNull();
    expect(
      analysisWorkerTime(
        campaign(
          'db',
          attempt({
            evidence: {
              worker_time: { branch_sec: 12, data_sec: 18, total_sec: 30 },
            },
          }),
        ),
        'rl_env',
      ),
    ).toEqual({ branch_sec: 12, data_sec: 18, total_sec: 30 });
    expect(
      analysisWorkerTime(
        campaign(
          'db',
          attempt({
            evidence: {
              worker_time: { branch_sec: -1, data_sec: 18, total_sec: 30 },
            },
          }),
        ),
        'rl_env',
      ),
    ).toBeNull();
  });
});

import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import { branchModeLabel, fixed, formatBytes } from '../../domain/format';
import { describe, expect, it } from 'vitest';
import {
  analysisWorkerTime,
  branchCallCount,
  branchOperations,
  campaignSlots,
  checkCounts,
  checkSummary,
  completion,
  evidenceOutcome,
  groupStats,
  macroEngineCommit,
  macroStorageEvidence,
  opCounts,
  outcomeLabel,
  paperOutcome,
  paperOutcomeText,
  retryWaitSeconds,
  runnerAudit,
  sameModeCohortPair,
  scenarioDataWorkerSec,
  statusKind,
  table4VerbSupport,
  timetableStatus,
  VERBS,
  workCounts,
  workSummary,
} from './domain';
import type { Attempt, MacroRecord } from './types';
import { scenarioName, workflow, workflowKeys } from './definitions';
import { PAPER_DIAGRAMS, SUMMARY_DIAGRAMS } from './paper-diagrams';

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
  it('rounds the display to at most two places without creating rank ties', () => {
    expect([0, 0.004, -0.004, 0.005, 1.005, 42.5, 42].map(fixed)).toEqual([
      '0',
      '<0.01',
      '>−0.01',
      '0.01',
      '1.01',
      '42.5',
      '42',
    ]);
    const rows = [2.001, 2.004].map((value) =>
      campaign(
        String(value),
        attempt({
          outcome: { status: 'verified', reasons: [], completion_sec: value },
        }),
      ),
    );
    const stats = groupStats(rows, 'rl_env');
    expect(rows.map((row) => fixed(completion(row, 'rl_env')!))).toEqual([
      '2',
      '2',
    ]);
    expect(rows.map((row) => stats.rank.get(row))).toEqual([1, 2]);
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
  it('keeps versions, profiles, and operation modes in separate history slots', () => {
    const first = campaign('new', undefined, {
        folder: 'db',
        version: '1.4.0',
      }),
      older = campaign('old', undefined, { folder: 'db', version: '1.4.0' }),
      newerVersion = campaign('v15', undefined, {
        folder: 'db',
        version: '1.5.0',
      });
    const native = campaign('native', undefined, {
      folder: 'db',
      version: '1.4.0',
      native_only: true,
    });
    const remote = campaign('remote', undefined, {
      folder: 'db',
      version: '1.4.0',
      execution_profile: 'paper_separated_vms',
    });
    const slots = [
      ...campaignSlots(
        [first, older, newerVersion, native, remote],
        () => 'host',
      ).values(),
    ];
    expect(
      slots.map((slot) => slot.map((record) => record.campaign_id)),
    ).toEqual([['new', 'old'], ['v15'], ['native'], ['remote']]);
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
  });
  it('shows more completed work than expected as recorded, not as missing', () => {
    const entry = attempt({
      evidence: {
        work: { expected: 16, succeeded: 19, failed: 0, skipped: 0 },
      },
    });
    expect(workCounts(entry.evidence)).toEqual({
      expected: 16,
      succeeded: 19,
      failed: 0,
      skipped: 0,
    });
    expect(workSummary(entry)).toMatchObject({
      value: '19 / 16',
      sub: '3 more than expected',
      total: 19,
    });
    expect(workCounts({ work: { expected: 16, succeeded: -1 } })).toBeNull();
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

describe('paper correctness and leaderboard verification', () => {
  const passed = {
    enabled: true,
    checked: 7,
    passed: 7,
    failed: 0,
    not_applicable: 0,
    results: Array.from({ length: 7 }, (_, index) => ({
      name: `S5.${index}`,
      passed: true,
    })),
  };
  const rejected = (evidence: Attempt['evidence'], reason: string) =>
    attempt({
      outcome: { status: 'failed', reasons: [reason], elapsed_sec: 3 },
      evidence,
    });
  it('ranks work-counter-flagged runs that meet Table 5 correctness while keeping runner audit transparent', () => {
    const overcount = rejected(
      {
        status: 'completed',
        timed_out: false,
        unsupported_ops: [],
        invariants: passed,
        work: { expected: 16, succeeded: 19, failed: 0, skipped: 0 },
      },
      '19 work units finished but only 16 were expected',
    );
    expect(paperOutcome(overcount)).toBe('met');
    expect(statusKind(overcount)).toBe('verified');
    expect(outcomeLabel(overcount)).toBe('Correct');
    expect(completion(campaign('db', overcount), 'ops_agent')).toBe(3);
    expect(runnerAudit(overcount)).toBe(
      'Flagged: 19 work units finished but only 16 were expected',
    );

    const failedCheck = rejected(
      {
        status:
          'invariant_failed: S6.2 batch 1 reset to step 1 restores its rows',
        timed_out: false,
        unsupported_ops: [],
        invariants: {
          ...passed,
          checked: 2,
          passed: 0,
          failed: 2,
          results: [
            { name: 'S6.2 a', passed: false },
            { name: 'S6.2 b', passed: false },
          ],
        },
      },
      '2 correctness checks failed',
    );
    expect(paperOutcome(failedCheck)).toBe('invariant_failed');
    expect(statusKind(failedCheck)).toBe('failed');
    expect(completion(campaign('db', failedCheck), 'data_agent')).toBeNull();

    const skipped = attempt({
      outcome: {
        status: 'incomplete',
        reasons: ['8 of 16 work units skipped'],
        elapsed_sec: 4,
      },
      evidence: {
        status: 'completed',
        timed_out: false,
        unsupported_ops: [],
        invariants: passed,
      },
    });
    expect(paperOutcome(skipped)).toBe('met');
    expect(statusKind(skipped)).toBe('verified');
    expect(completion(campaign('db', skipped), 'multi_agent')).toBe(4);
    expect(runnerAudit(skipped)).toBe('Flagged: 8 of 16 work units skipped');

    const unverified = attempt({
      outcome: {
        status: 'unverified',
        reasons: ['evidence unreadable'],
        elapsed_sec: 5,
      },
      evidence: {
        status: 'completed',
        timed_out: false,
        unsupported_ops: [],
        invariants: passed,
      },
    });
    expect(completion(campaign('db', unverified), 'ops_agent')).toBeNull();
    expect(statusKind(unverified)).toBe('failed');
    expect(timetableStatus(campaign('db', unverified), 'ops_agent')).toEqual({
      kind: 'failed',
      label: 'Failed',
      reason: 'evidence unreadable',
    });
  });
  it('maps non-met outcomes strictly to Unsupported, Timed out, or Failed, and rejects missing unsupported_ops', () => {
    expect(
      paperOutcome(
        attempt({
          evidence: {
            status: 'unsupported: MERGE',
            unsupported_ops: ['MERGE: not native'],
            invariants: passed,
          },
        }),
      ),
    ).toBe('unsupported');
    expect(
      paperOutcome(
        attempt({
          evidence: {
            status: 'crashed: boom',
            unsupported_ops: [],
            invariants: passed,
          },
        }),
      ),
    ).toBe('invariant_failed');
    expect(
      paperOutcome(
        attempt({
          evidence: {
            status: 'completed',
            timed_out: false,
            invariants: passed,
          },
        }),
      ),
    ).toBe('invariant_failed');
    expect(
      paperOutcome(
        attempt({
          evidence: {
            status: 'completed',
            timed_out: true,
            unsupported_ops: [],
            invariants: passed,
          },
        }),
      ),
    ).toBe('timed_out');
    expect(
      paperOutcome(
        attempt({
          evidence: {
            status: 'interrupted',
            timed_out: false,
            unsupported_ops: [],
            invariants: passed,
          },
        }),
      ),
    ).toBe('timed_out');
    expect(paperOutcome(attempt({ evidence: null }))).toBe('missing');
  });
  it('treats completed runs with checked > 0, failed === 0, and not_applicable > 0 as Table 5 correct, and rejects zero-check runs', () => {
    const withNa = {
      status: 'completed',
      timed_out: false,
      unsupported_ops: [],
      invariants: {
        enabled: true,
        checked: 2,
        passed: 2,
        failed: 0,
        not_applicable: 1,
        results: [
          { name: 'check 1', passed: true },
          { name: 'check 2', passed: true },
          { name: 'check 3', passed: null },
        ],
      },
    };
    expect(evidenceOutcome(withNa)).toBe('met');
    expect(paperOutcomeText('met')).toBe('✓ Correct');

    const zeroChecked = {
      ...withNa,
      invariants: {
        enabled: true,
        checked: 0,
        passed: 0,
        failed: 0,
        not_applicable: 1,
        results: [{ name: 'check 1', passed: null }],
      },
    };
    expect(evidenceOutcome(zeroChecked)).toBe('invariant_failed');

    const onlyNa = {
      ...withNa,
      invariants: {
        enabled: true,
        checked: 0,
        passed: 0,
        failed: 0,
        not_applicable: 2,
        results: [
          { name: 'check 1', passed: null },
          { name: 'check 2', passed: null },
        ],
      },
    };
    expect(evidenceOutcome(onlyNa)).toBe('invariant_failed');

    expect(evidenceOutcome({ ...withNa, workflow_supported: false })).toBe(
      'unsupported',
    );
    expect(paperOutcomeText('invariant_failed')).toBe('✗ Failed');
    expect(paperOutcomeText('unsupported')).toBe('✗ Unsupported');
    expect(paperOutcomeText('timed_out')).toBe('✗ Timed out');
    expect(paperOutcomeText('missing')).toBe('Missing');
    expect(paperOutcomeText('missing')).not.toMatch(/[✓✗]/);
  });
  it('counts the successful calls of the eight branch operations only', () => {
    const count = (ok: number, ok_seconds: number) => ({
      ok,
      failed: 0,
      unsupported: 0,
      ok_seconds,
    });
    const entry = attempt({
      evidence: {
        op_status_counts: {
          BRANCH: count(3, 0.3),
          COMMIT: count(16, 0.4),
          DELETE: count(3, 0.1),
          CONNECT: count(3, 9),
          EXEC: count(75, 20),
          API_RETRY_WAIT: count(2, 1.5),
        },
      },
    });
    expect(branchOperations(entry)).toEqual({
      calls: 22,
      seconds: expect.closeTo(0.8, 6),
    });
    expect(retryWaitSeconds(entry)).toBe(1.5);
    expect(branchOperations(attempt({ evidence: {} }))).toBeNull();
  });
});

describe('imported engine evidence', () => {
  const summary = {
    status: 'completed',
    timed_out: false,
    unsupported_ops: [],
    op_status_counts: {
      BRANCH: { ok: 8, unsupported: 0, failed: 0 },
      RESET: { ok: 1, unsupported: 0, failed: 0 },
      EXEC: { ok: 400, unsupported: 0, failed: 7 },
    },
    invariants: {
      enabled: true,
      checked: 2,
      passed: 1,
      failed: 1,
      not_applicable: 0,
      results: [
        { name: 'S5.4', passed: false },
        { name: 'S5.1', passed: true },
      ],
    },
  };
  it('judges the paper outcome from the evidence alone, without an attempt record', () => {
    expect(evidenceOutcome(summary)).toBe('invariant_failed');
    expect(
      evidenceOutcome({
        ...summary,
        invariants: {
          ...summary.invariants,
          passed: 2,
          failed: 0,
          results: summary.invariants.results.map((result) => ({
            ...result,
            passed: true,
          })),
        },
      }),
    ).toBe('met');
    expect(evidenceOutcome(null)).toBe('missing');
  });
  it('counts branch calls from counts that have no summed latency', () => {
    expect(branchCallCount(summary)).toBe(9);
    expect(opCounts(attempt({ evidence: summary }))).toBeNull();
    expect(
      branchCallCount({ op_status_counts: { EXEC: { ok: 3 } } }),
    ).toBeNull();
    expect(branchCallCount({})).toBeNull();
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

  it('adds spine_sec to scenarioDataWorkerSec only for S5 (ops_agent) and returns null when S5 spine_sec is missing', () => {
    const worker = { data_sec: 6, spine_sec: 12 };
    expect(scenarioDataWorkerSec(worker, 'ops_agent')).toBe(18);
    expect(
      scenarioDataWorkerSec({ data_sec: 6, spine_sec: 0 }, 'ops_agent'),
    ).toBe(6);
    expect(scenarioDataWorkerSec(worker, 'dev_agent')).toBe(6);
    expect(scenarioDataWorkerSec(worker, 'multi_agent')).toBe(6);
    expect(scenarioDataWorkerSec(worker, 'data_agent')).toBe(6);
    expect(scenarioDataWorkerSec({ data_sec: 6 }, 'ops_agent')).toBeNull();
    expect(scenarioDataWorkerSec({ data_sec: 6 }, 'dev_agent')).toBe(6);
  });

  it('pairs opposite-mode campaigns only when revision, machine, profile, and scenario config hashes all match', () => {
    const withConfig = (sha: string) => attempt({ config_sha256: sha });
    const base = campaign('sim', withConfig('sha-1'), {
      folder: 'dolt',
      version: '1.81.2',
      machine: 'm1',
      preset: 'full',
      execution_profile: 'local_single_host',
      commit: 'c1',
      engine_commit: 'e1',
      native_only: false,
    });
    const exactMatch = campaign('nat', withConfig('sha-1'), {
      folder: 'dolt',
      version: '1.81.2',
      machine: 'm1',
      preset: 'full',
      execution_profile: 'local_single_host',
      commit: 'c1',
      engine_commit: 'e1',
      native_only: true,
    });
    expect(sameModeCohortPair(exactMatch, base, KNOWN_WORKFLOW_KEYS)).toBe(
      true,
    );
    expect(
      sameModeCohortPair(
        { ...exactMatch, native_only: false },
        base,
        KNOWN_WORKFLOW_KEYS,
      ),
    ).toBe(false);
    expect(
      sameModeCohortPair(
        { ...exactMatch, version: '1.82.0' },
        base,
        KNOWN_WORKFLOW_KEYS,
      ),
    ).toBe(false);
    expect(
      sameModeCohortPair(
        { ...exactMatch, commit: 'c2' },
        base,
        KNOWN_WORKFLOW_KEYS,
      ),
    ).toBe(false);
    expect(
      sameModeCohortPair(
        { ...exactMatch, engine_commit: 'e2' },
        base,
        KNOWN_WORKFLOW_KEYS,
      ),
    ).toBe(false);
    expect(
      sameModeCohortPair(
        {
          ...exactMatch,
          attempts: {
            ...exactMatch.attempts,
            ops_agent: withConfig('sha-different'),
          },
        },
        base,
        KNOWN_WORKFLOW_KEYS,
      ),
    ).toBe(false);
  });

  it('extracts recorded engine commits from engine_commit or engine.commit', () => {
    expect(
      macroEngineCommit(
        campaign('db', undefined, { engine_commit: 'abc1234' }),
      ),
    ).toBe('abc1234');
    expect(
      macroEngineCommit(
        campaign('db', undefined, { engine: { commit: 'def5678' } }),
      ),
    ).toBe('def5678');
    expect(macroEngineCommit(campaign('db'))).toBeNull();
  });
});

describe('paper mode labels, Table 4 filtering, and §4.3 storage predicates', () => {
  it('uses paper execution mode labels without legacy fallback terminology', () => {
    expect(branchModeLabel(true)).toBe('Native only');
    expect(branchModeLabel(false)).toBe('Simulation enabled');
    expect(branchModeLabel(undefined)).toBe('Not recorded');
  });

  it('filters Table 4 implementation.verbs strictly to the 8 paper branch operations and excludes log', () => {
    const entries = table4VerbSupport({
      implementation: {
        verbs: {
          branch: 'native',
          commit: 'native',
          reset: 'simulated',
          diff: 'simulated',
          log: 'simulated',
          merge: 'simulated',
          rebase: 'unsupported',
          revert: 'simulated',
          delete: 'native',
          commit_refs: 'native',
          multi_ref_exec: 'unsupported',
        },
        notes: {
          branch: 'FORK DATABASE',
          log: 'should be excluded',
        },
      },
    });
    expect(entries).not.toBeNull();
    expect(entries!.map((entry) => entry.verb)).toEqual([...VERBS]);
    expect(entries).toHaveLength(8);
    expect(entries!.some((entry) => (entry.verb as string) === 'log')).toBe(
      false,
    );
    expect(entries!.find((entry) => entry.verb === 'branch')).toEqual({
      verb: 'branch',
      code: 'N',
      label: 'Native',
      raw: 'native',
      note: 'FORK DATABASE',
    });
    expect(entries!.find((entry) => entry.verb === 'reset')).toMatchObject({
      code: 'S',
      label: 'Simulated',
    });
    expect(entries!.find((entry) => entry.verb === 'rebase')).toMatchObject({
      code: '—',
      label: 'Unsupported',
    });
    expect(table4VerbSupport({})).toBeNull();
  });

  it('applies §4.3 Macro storage predicates and never exposes after_cleanup', () => {
    const measured = macroStorageEvidence({
      storage: {
        scope: 'database',
        points: {
          after_setup: 633389056,
          after_workflow: 3303723008,
          after_gc: 465195008,
          after_cleanup: 0,
        },
        gc: { status: 'OK', latency_sec: 9.96 },
      },
    });
    expect(measured).toEqual({
      measured: true,
      scope: 'database',
      afterSetup: 633389056,
      beforeDelete: null,
      afterWorkflow: 3303723008,
      afterGc: 465195008,
      gcStatus: 'OK',
    });
    expect('afterCleanup' in measured).toBe(false);
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(4096)).toBe('4 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(118784)).toBe('116 KB');
    expect(formatBytes(4 * 2 ** 20)).toBe('4 MB');
    expect(formatBytes(2 * 2 ** 30)).toBe('2 GB');
    expect(formatBytes(3303723008)).toBe('3.08 GB');

    const gcUnsupported = macroStorageEvidence({
      storage: {
        scope: 'server',
        points: {
          after_setup: 1000,
          after_workflow: 2000,
          after_gc: 2000,
          after_cleanup: 0,
        },
        gc: { status: 'UNSUPPORTED' },
      },
    });
    expect(gcUnsupported.measured).toBe(true);
    expect(gcUnsupported.scope).toBe('server');
    expect(gcUnsupported.afterWorkflow).toBe(2000);
    expect(gcUnsupported.afterGc).toBeNull();

    const zeroSetup = macroStorageEvidence({
      storage: {
        scope: 'project',
        points: {
          after_setup: 0,
          after_workflow: 0,
          after_gc: 0,
          after_cleanup: 0,
        },
        gc: { status: 'OK' },
      },
    });
    expect(zeroSetup.measured).toBe(false);
    expect(zeroSetup.afterWorkflow).toBeNull();
    expect(zeroSetup.afterGc).toBeNull();
    expect(macroStorageEvidence({}).measured).toBe(false);
  });
});

describe('paper workflow symbols and Figure 1 diagrams', () => {
  it('preserves exact BranchBench2 §3.1 and Table 3 symbols with zero OCR corruption', () => {
    const s1 = workflow('rl_env');
    expect(s1.summary).toContain('T tasks');
    expect(s1.steps.join(' ')).toContain('G rollouts');
    expect(s1.steps.join(' ')).toContain('S steps');
    expect(s1.steps.join(' ')).toContain('t_i');
    expect(s1.steps.join(' ')).not.toMatch(/U_L|Q steps|S tasks/);

    const s2 = workflow('context_mgmt');
    expect(s2.steps.join(' ')).toContain('N branches (e.g., A, B, and C)');
    expect(s2.summary).toContain('select B');
    expect(s2.summary).toContain('onto branch A');
    expect(s2.steps.join(' ')).not.toMatch(/V branches|W, X, and Y/);

    const s3 = workflow('multi_agent');
    expect(s3.story).toContain('N agents');
    expect(s3.steps.join(' ')).toContain('R rounds');
    expect(s3.steps.join(' ')).toContain('K keys');
    expect(s3.steps.join(' ')).toContain('rate λ');
    expect(s3.steps.join(' ')).not.toMatch(/Z rounds|a keys|rate b/);

    const s4 = workflow('dev_agent');
    expect(s4.steps.join(' ')).toContain(
      'N feature branches, with M concurrent',
    );

    const s5 = workflow('ops_agent');
    expect(s5.steps.join(' ')).toContain('H main commits');
    expect(s5.steps.join(' ')).toContain('F commits before the head');
    expect(s5.steps.join(' ')).toContain('B investigation branches');
    expect(s5.steps.join(' ')).toContain('W_h commits');

    const s6 = workflow('data_agent');
    expect(s6.story).toContain('B batches of M order rows');
    expect(s6.story).toContain('C concurrent batches');
    expect(s6.steps.join(' ')).toContain('S execution steps');
    expect(s6.steps.join(' ')).toContain('fail T validations');
  });

  it('uses exact Figure 1 labels without invented non-paper text', () => {
    const labelTexts = (spec: (typeof PAPER_DIAGRAMS)['rl_env']) =>
      spec.marks
        .filter((mark) => mark.kind === 'label')
        .map((mark) => mark.text);

    const allPaperLabels = KNOWN_WORKFLOW_KEYS.flatMap((key) =>
      labelTexts(PAPER_DIAGRAMS[key]),
    );
    for (const forbidden of [
      'later interactions',
      'resolution strategy',
      'recovery point',
      'latest warehouse state',
      'high-volume writes, X after merge',
      'tₜ',
    ]) {
      expect(allPaperLabels).not.toContain(forbidden);
    }

    expect(labelTexts(PAPER_DIAGRAMS.rl_env)).toContain('t_1');
    expect(labelTexts(PAPER_DIAGRAMS.rl_env)).toContain('t_T');
    expect(labelTexts(PAPER_DIAGRAMS.data_agent)).toContain(
      'high-volume writes, × after merge',
    );
    expect(labelTexts(SUMMARY_DIAGRAMS.data_agent)).toContain(
      'high-volume writes, × after merge',
    );
  });
});

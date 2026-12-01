import { describe, expect, it } from 'vitest';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import { statsFor } from './board';
import {
  branchLiveMedianMs,
  FIGURE5_GROUPS,
  FIGURE5_ROWS,
  figure5Cell,
  figure5Panels,
  formatAxisTick,
  orderFigure5Systems,
} from './figure5-model';
import type {
  ArchiveRow,
  ArchiveRun,
  Attempt,
  MacroRecord,
  VerbRecord,
  WorkflowKey,
} from './types';

const ENV = {
  cpu: 'AMD EPYC',
  cpus: 8,
  memory_bytes: 32 * 2 ** 30,
};

function makeAttempt(
  elapsed: number | null,
  patch: Partial<Attempt> = {},
): Attempt {
  const status = elapsed === null ? 'failed' : 'verified';
  return {
    attempt_id: 'bb_00000001',
    date: '2026-11-28',
    source: 'attempt.json',
    outcome:
      status === 'verified'
        ? { status: 'verified', reasons: [], completion_sec: elapsed! }
        : { status: 'failed', reasons: ['invariant failed'], elapsed_sec: 5 },
    evidence:
      status === 'verified'
        ? {
            status: 'completed',
            timed_out: false,
            unsupported_ops: [],
            invariants: {
              enabled: true,
              checked: 1,
              passed: 1,
              failed: 0,
              not_applicable: 0,
              results: [{ name: 'ok', passed: true }],
            },
            worker_time: {
              branch_sec: elapsed! * 0.4,
              data_sec: elapsed! * 0.6,
              total_sec: elapsed!,
              spine_sec: 12,
            },
          }
        : {
            status: 'invariant_failed',
            timed_out: false,
            unsupported_ops: [],
            invariants: {
              enabled: true,
              checked: 1,
              passed: 0,
              failed: 1,
              not_applicable: 0,
              results: [{ name: 'bad', passed: false }],
            },
          },
    ...patch,
  };
}

function makeCampaign(
  system: string,
  times: Partial<Record<WorkflowKey, number | null>>,
  patch: Partial<MacroRecord> = {},
): MacroRecord {
  const attempts = Object.fromEntries(
    KNOWN_WORKFLOW_KEYS.map((key) => [
      key,
      makeAttempt(key in times ? (times[key] ?? null) : 10),
    ]),
  );
  return {
    system,
    folder: system.toLowerCase(),
    machine: 'bench-01',
    source: `${system.toLowerCase()}.json`,
    version: '1.0',
    hosted: 'no',
    tags: [],
    environment: ENV,
    execution_profile: 'local_single_host',
    campaign_id: `camp-${system.toLowerCase()}`,
    group: 'cohort',
    preset: 'full',
    native_only: false,
    commit: '2'.repeat(40),
    engine_commit: 'e'.repeat(40),
    started: '2026-11-28T10:00:00+00:00',
    attempts,
    ...patch,
  };
}

function makeVerb(
  system: string,
  liveSec: number | null,
  patch: Partial<VerbRecord> = {},
): VerbRecord {
  return {
    system,
    machine: 'bench-01',
    source: `${system.toLowerCase()}-verbs.json`,
    version: '1.0',
    hosted: 'no',
    tags: [],
    environment: ENV,
    execution_profile: 'local_single_host',
    run_id: 'bb_11111111',
    date: '2026-11-28',
    started: '2026-11-28T10:00:00+00:00',
    scale: 1,
    native_only: false,
    verbs: ['branch'],
    axes: null,
    reps: 10,
    warmup: 3,
    engine_commit: 'e'.repeat(40),
    commit: '2'.repeat(40),
    points:
      liveSec === null
        ? []
        : [
            {
              id: 'branch:live=1',
              verb: 'branch',
              status: 'ok',
              latency: { n: 10, p50: liveSec },
            },
          ],
    ...patch,
  };
}

function makeArchiveRow(
  system: string,
  entries: Partial<Record<WorkflowKey, { elapsed: number; failed?: boolean }>>,
): ArchiveRow {
  const runs = new Map<WorkflowKey, ArchiveRun>();
  for (const [scenario, cfg] of Object.entries(entries)) {
    if (!cfg) continue;
    runs.set(scenario, {
      archive: 'macro_20261110',
      source: `archive/${system}/${scenario}.json`,
      backend: system.toUpperCase(),
      folder: system.toLowerCase(),
      system,
      scenario,
      elapsed_sec: cfg.elapsed,
      evidence: {
        status: 'completed',
        timed_out: false,
        native_only: false,
        unsupported_ops: [],
        invariants: {
          enabled: true,
          checked: 2,
          passed: cfg.failed ? 1 : 2,
          failed: cfg.failed ? 1 : 0,
          not_applicable: 0,
          results: [
            { name: 'c1', passed: true },
            { name: 'c2', passed: !cfg.failed },
          ],
        },
      },
      unverified: ['archive'],
    });
  }
  return { id: `archive-${system}`, system, runs };
}

describe('Performance breakdown grouping, ordering, and panel metrics', () => {
  it('groups the 18 panels into Branch Intensive (S2, S3, S4) and Data Intensive (S1, S5, S6) across 3 rows', () => {
    expect(FIGURE5_GROUPS.map((g) => g.label)).toEqual([
      'Branch Intensive',
      'Data Intensive',
    ]);
    expect(FIGURE5_GROUPS[0]!.scenarios.map((s) => s.key)).toEqual([
      'context_mgmt',
      'multi_agent',
      'dev_agent',
    ]);
    expect(FIGURE5_GROUPS[1]!.scenarios.map((s) => s.key)).toEqual([
      'rl_env',
      'ops_agent',
      'data_agent',
    ]);
    expect(FIGURE5_ROWS.map((r) => r.label)).toEqual([
      'branch ops (worker-sec)',
      'data ops (worker-sec)',
      'elapsed (wall-clock s)',
    ]);
    expect(FIGURE5_ROWS.map((r) => r.unit)).toEqual([
      'worker-sec',
      'worker-sec',
      's',
    ]);
    const alpha = makeCampaign('Alpha', { rl_env: 5, context_mgmt: 50 });
    const panels = figure5Panels([alpha]);
    expect(panels).toHaveLength(18);
    const rlElapsed = panels.find(
      (p) => p.metric === 'elapsed_sec' && p.scenario.key === 'rl_env',
    )!;
    const ctxElapsed = panels.find(
      (p) => p.metric === 'elapsed_sec' && p.scenario.key === 'context_mgmt',
    )!;
    expect(rlElapsed.axisMax).not.toBe(ctxElapsed.axisMax);
    expect(rlElapsed.ticks[0]).toBe(0);
    expect(ctxElapsed.ticks[0]).toBe(0);
  });

  it('orders systems by matching W=1 branch:live=1 median latency and sorts systems without it last', () => {
    const fastElapsedSlowBranch = makeCampaign('SlowBranch', { rl_env: 5 });
    const slowElapsedFastBranch = makeCampaign('FastBranch', { rl_env: 50 });
    const noMicro = makeCampaign('NoMicro', { rl_env: 1 });
    const rows = [fastElapsedSlowBranch, slowElapsedFastBranch, noMicro];
    const verbs = [
      makeVerb('SlowBranch', 0.04),
      makeVerb('FastBranch', 0.005),
      // Mismatched cohorts must be ignored:
      makeVerb('NoMicro', 0.001, { scale: 2 }),
      makeVerb('NoMicro', 0.001, { native_only: true }),
      makeVerb('NoMicro', 0.001, { machine: 'other-box' }),
      makeVerb('NoMicro', 0.001, { execution_profile: 'economic_single_vm' }),
      makeVerb('NoMicro', 0.001, { engine_commit: '9'.repeat(40) }),
      makeVerb('NoMicro', 0.001, { version: '2.0.0' }),
      makeVerb('NoMicro', 0.001, {
        environment: { ...ENV, cpus: 16 },
      }),
    ];
    expect(branchLiveMedianMs(noMicro, verbs)).toBeNull();
    expect(branchLiveMedianMs(slowElapsedFastBranch, verbs)).toBeCloseTo(5);

    const v14 = {
      ...makeCampaign('Doltgres', { rl_env: 20 }),
      version: '1.4.0',
    };
    const v15 = {
      ...makeCampaign('Doltgres', { rl_env: 15 }),
      version: '1.5.0',
    };
    const versionedVerbs = [
      makeVerb('Doltgres', 0.02, { version: '1.4.0' }),
      makeVerb('Doltgres', 0.008, { version: '1.5.0' }),
    ];
    expect(branchLiveMedianMs(v14, versionedVerbs)).toBeCloseTo(20);
    expect(branchLiveMedianMs(v15, versionedVerbs)).toBeCloseTo(8);

    const stats = statsFor(rows, KNOWN_WORKFLOW_KEYS);
    const ordered = orderFigure5Systems(rows, verbs, stats.rl_env);
    expect(ordered.mode).toBe('branch_live');
    expect(ordered.rows.map((r) => r.system)).toEqual([
      'FastBranch',
      'SlowBranch',
      'NoMicro',
    ]);
  });

  it('falls back to elapsed time in the selected scenario when no compatible branch:live=1 record matches', () => {
    const slow = makeCampaign('Slow', { rl_env: 40 });
    const fast = makeCampaign('Fast', { rl_env: 10 });
    const rows = [slow, fast];
    const stats = statsFor(rows, KNOWN_WORKFLOW_KEYS);
    const wrongCommit = [
      makeVerb('Slow', 0.001, { engine_commit: '0'.repeat(40) }),
    ];
    const ordered = orderFigure5Systems(rows, wrongCommit, stats.rl_env);
    expect(ordered.mode).toBe('elapsed');
    expect(ordered.rows.map((r) => r.system)).toEqual(['Fast', 'Slow']);
  });

  it('adds S5 spine_sec to S5 data ops while excluding spine_sec in S3, S4, and S6, and guards missing S5 spine_sec', () => {
    const sys = makeCampaign('Alpha', { ops_agent: 10, dev_agent: 10 });
    const s5Data = figure5Cell(sys, 'ops_agent', 'data_sec');
    const s4Data = figure5Cell(sys, 'dev_agent', 'data_sec');
    expect(s5Data).toEqual({ kind: 'value', value: 18 }); // 6 + 12 spine_sec
    expect(s4Data).toEqual({ kind: 'value', value: 6 });

    const legacyS5 = makeCampaign('LegacyS5', { ops_agent: 10 });
    const opsAttempt = legacyS5.attempts.ops_agent!;
    const legacyRow: MacroRecord = {
      ...legacyS5,
      attempts: {
        ...legacyS5.attempts,
        ops_agent: {
          ...opsAttempt,
          evidence: {
            ...opsAttempt.evidence,
            worker_time: { branch_sec: 4, data_sec: 6, total_sec: 10 },
          },
        },
      },
    };
    expect(figure5Cell(legacyRow, 'ops_agent', 'branch_sec')).toEqual({
      kind: 'value',
      value: 4,
    });
    expect(figure5Cell(legacyRow, 'ops_agent', 'data_sec')).toEqual({
      kind: 'unrecorded',
    });

    const flaggedS5 = makeCampaign('FlaggedS5', { ops_agent: 10 });
    const flaggedRow: MacroRecord = {
      ...flaggedS5,
      attempts: {
        ...flaggedS5.attempts,
        ops_agent: {
          ...flaggedS5.attempts.ops_agent!,
          outcome: {
            status: 'failed',
            reasons: ['19 work units finished but only 16 were expected'],
            elapsed_sec: 10,
            completion_sec: null,
          },
        },
      },
    };
    expect(figure5Cell(flaggedRow, 'ops_agent', 'elapsed_sec')).toEqual({
      kind: 'value',
      value: 10,
    });
    expect(figure5Cell(flaggedRow, 'ops_agent', 'data_sec')).toEqual({
      kind: 'value',
      value: 18,
    });
  });

  it('marks unsuccessful runs as failed with no bar and missing worker_time as unrecorded (never 0)', () => {
    const dolt = makeArchiveRow('Dolt', { ops_agent: { elapsed: 550.25 } });
    const neon = makeArchiveRow('Neon', {
      ops_agent: { elapsed: 108.125, failed: true },
    });
    const rows = [dolt, neon];
    const panels = figure5Panels(rows);

    const opsElapsed = panels.find(
      (p) => p.metric === 'elapsed_sec' && p.scenario.key === 'ops_agent',
    )!;
    expect(opsElapsed.cells[0]).toEqual({ kind: 'value', value: 550.25 });
    expect(opsElapsed.cells[1]).toMatchObject({
      kind: 'failed',
      label: 'Failed',
    });
    expect(opsElapsed.axisMax).toBeGreaterThanOrEqual(550.25);

    const opsBranch = panels.find(
      (p) => p.metric === 'branch_sec' && p.scenario.key === 'ops_agent',
    )!;
    const opsData = panels.find(
      (p) => p.metric === 'data_sec' && p.scenario.key === 'ops_agent',
    )!;
    expect(opsBranch.cells[0]).toEqual({ kind: 'unrecorded' });
    expect(opsBranch.cells[1]).toMatchObject({ kind: 'failed' });
    expect(opsBranch.axisMax).toBeNull();
    expect(opsData.cells[0]).toEqual({ kind: 'unrecorded' });
    expect(opsData.cells[1]).toMatchObject({ kind: 'failed' });
    expect(opsData.axisMax).toBeNull();

    // Unattempted scenario is missing (neither ✓ nor ✗)
    const s2Elapsed = panels.find(
      (p) => p.metric === 'elapsed_sec' && p.scenario.key === 'context_mgmt',
    )!;
    expect(s2Elapsed.cells[0]).toEqual({ kind: 'missing' });
    expect(formatAxisTick(12000)).toBe('12k');
    expect(formatAxisTick(0)).toBe('0');
  });
});

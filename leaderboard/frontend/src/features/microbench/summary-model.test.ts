import { describe, expect, it } from 'vitest';
import { dataOpsFixture, verbFixture } from '../../../browser-fixtures';
import { summaryGroups } from './summary-model';

function branch(system: string, median: number) {
  return {
    ...verbFixture[0],
    system,
    source: `${system}/branch.json`,
    reps: 2,
    warmup: 1,
    points: [
      {
        id: 'branch:live=1',
        status: 'ok',
        reps: [
          { status: 'OK', latency: 100, timed: false },
          { status: 'OK', latency: median, timed: true },
          { status: 'OK', latency: median, timed: true },
        ],
      },
    ],
  };
}

function query(system: string, median: number) {
  const base = dataOpsFixture[0];
  return {
    ...base,
    system,
    source: `${system}/read.json`,
    workload: {
      ...base.workload,
      calls_per_client: 2,
      warmup_calls_per_client: 1,
    },
    points: [
      {
        ...base.points[0],
        intended: 2,
        successful: 2,
        failed: 0,
        samples_sec: [median, median],
      },
    ],
  };
}

describe('branch creation vs. point reads', () => {
  it('keeps cloud medians visible but never normalizes them without a recorded run phase', () => {
    const branches = ['A', 'B'].map((system) => ({
      ...branch(system, 1),
      execution_profile: 'economic_single_vm',
    }));
    const reads = ['A', 'B'].map((system) => ({
      ...query(system, 2),
      execution_profile: 'economic_single_vm',
    }));
    const [legacy] = summaryGroups(branches, reads);
    expect(legacy.missingSetting).toContain('recorded benchmark configuration');
    expect(legacy.missingSetting).not.toMatch(/phase/i);
    expect(legacy.rows[0].branch).toMatchObject({ seconds: 1 });
    expect(legacy.rows[0].query).toMatchObject({ seconds: 2 });
    expect(legacy.rows.every((row) => row.speed === null)).toBe(true);
    const [production] = summaryGroups(
      branches.map((r) => ({ ...r, phase: 'prod' })),
      reads.map((r) => ({ ...r, phase: 'prod' })),
    );
    expect(production.matchedSystems).toBe(2);
  });
  it('normalizes unrounded successful medians against only systems with both operations', () => {
    const [group] = summaryGroups(
      [branch('A', 0.014321), branch('B', 0.032168), branch('C', 0.00001)],
      [query('A', 0.000423), query('B', 0.000141)],
    );
    expect(group.matchedSystems).toBe(2);
    expect(group.rows[0].branch).toMatchObject({ seconds: 0.014321, calls: 2 });
    expect(group.rows[0].speed).toEqual({
      branch: 1,
      query: 0.000141 / 0.000423,
    });
    expect(group.rows[1].speed).toEqual({
      branch: 0.014321 / 0.032168,
      query: 1,
    });
    expect(group.rows[2].speed).toBeNull();
    expect(group.rows[2].query).toEqual({
      reason: 'Not measured at this setting',
    });
  });

  it('never substitutes another phase, version, hardware, machine, or deployment', () => {
    const read = query('B', 1);
    for (const different of [
      { phase: 'prod' as const },
      { version: '2.0' },
      { environment: { ...read.environment, cpus: 2 } },
      { machine: 'other-machine' },
      { execution_profile: 'economic_single_vm' },
    ]) {
      const groups = summaryGroups(
        [branch('A', 1), branch('B', 1)],
        [query('A', 1), { ...read, ...different }],
      );
      expect(
        groups
          .flatMap((group) => group.rows)
          .every((row) => row.speed === null),
      ).toBe(true);
    }
    const [acrossRevisions] = summaryGroups(
      [branch('A', 1), branch('B', 2)],
      [query('A', 1), { ...read, engine_commit: '3'.repeat(40) }],
    );
    expect(acrossRevisions.matchedSystems).toBe(2);
    expect(acrossRevisions.rows[1].speed).toEqual({ branch: 0.5, query: 1 });
  });

  it('separates branch modes and both sampling protocols, including the read dataset', () => {
    const b = branch('B', 1),
      q = query('B', 1);
    for (const [otherBranch, otherRead] of [
      [{ ...b, native_only: true }, q],
      [{ ...b, warmup: 3 }, q],
      [{ ...b, reps: 4 }, q],
      [b, { ...q, workload: { ...q.workload, calls_per_client: 5 } }],
      [b, { ...q, workload: { ...q.workload, warmup_calls_per_client: 3 } }],
      [b, { ...q, workload: { ...q.workload, dataset: 'another seed' } }],
    ] as const) {
      const groups = summaryGroups(
        [branch('A', 1), otherBranch],
        [query('A', 1), otherRead],
      );
      expect(groups).toHaveLength(2);
      expect(groups.every((group) => group.matchedSystems === 1)).toBe(true);
    }
  });

  it('does not resurrect an earlier success after a failed retry or replace it with an unrelated partial run', () => {
    const old = branch('B', 1);
    const rerun = {
      ...old,
      started: '2026-11-26T15:00:00Z',
      source: 'B/rerun.json',
    };
    const readers = [query('A', 1), query('B', 2)];
    const [partial] = summaryGroups(
      [branch('A', 2), old, { ...rerun, scale: 2 }],
      readers,
    );
    expect(partial.rows[1].branch.record?.source).toBe(old.source);
    const [failed] = summaryGroups(
      [
        branch('A', 2),
        old,
        { ...rerun, points: [{ ...old.points[0], status: 'timed_out' }] },
      ],
      readers,
    );
    expect(failed.rows[1].branch).toMatchObject({
      reason: 'Timed out',
      record: { source: rerun.source },
    });
    expect(failed.rows.every((row) => row.speed === null)).toBe(true);
  });

  it('keeps zero, unsupported, unsuccessful and absent readings off the chart', () => {
    const unsupported = branch('B', 1),
      failed = query('C', 1),
      zero = query('D', 0);
    const [group] = summaryGroups(
      [
        branch('A', 1),
        {
          ...unsupported,
          points: [{ ...unsupported.points[0], status: 'unsupported' }],
        },
        branch('C', 1),
        branch('D', 1),
      ],
      [
        query('B', 1),
        { ...failed, points: [{ ...failed.points[0], failed: 1 }] },
        zero,
      ],
    );
    expect(group.matchedSystems).toBe(0);
    expect(group.rows[0].query).toMatchObject({
      reason: 'Not measured at this setting',
    });
    expect(group.rows[1].branch).toMatchObject({ reason: 'Not supported' });
    expect(group.rows[2].query).toMatchObject({ reason: 'Failed calls' });
    expect(group.rows[3].query).toMatchObject({
      reason: 'No positive timed measurement',
    });
    expect(group.rows.every((row) => row.speed === null)).toBe(true);
  });

  it('switches to mean latency and excludes records without a recorded mean', () => {
    const skewedBranchA = {
      ...branch('A', 0.01),
      reps: 3,
      points: [
        {
          id: 'branch:live=1',
          status: 'ok',
          reps: [
            { status: 'OK', latency: 0.01, timed: true },
            { status: 'OK', latency: 0.01, timed: true },
            { status: 'OK', latency: 0.07, timed: true },
          ],
        },
      ],
    };
    const steadyBranchB = {
      ...branch('B', 0.02),
      reps: 3,
      points: [
        {
          id: 'branch:live=1',
          status: 'ok',
          reps: [
            { status: 'OK', latency: 0.02, timed: true },
            { status: 'OK', latency: 0.02, timed: true },
            { status: 'OK', latency: 0.02, timed: true },
          ],
        },
      ],
    };
    const summaryOnlyBranchC = {
      ...branch('C', 0.005),
      reps: 3,
      points: [
        {
          id: 'branch:live=1',
          status: 'ok',
          latency: { n: 3, p50: 0.005 },
        },
      ],
    };
    const baseQueryA = query('A', 0.001);
    const skewedQueryA = {
      ...baseQueryA,
      workload: { ...baseQueryA.workload, calls_per_client: 3 },
      points: [
        {
          ...baseQueryA.points[0],
          intended: 3,
          successful: 3,
          samples_sec: [0.001, 0.001, 0.004],
        },
      ],
    };
    const baseQueryB = query('B', 0.0015);
    const steadyQueryB = {
      ...baseQueryB,
      workload: { ...baseQueryB.workload, calls_per_client: 3 },
      points: [
        {
          ...baseQueryB.points[0],
          intended: 3,
          successful: 3,
          samples_sec: [0.0015, 0.0015, 0.0015],
        },
      ],
    };
    const baseQueryC = query('C', 0.001);
    const steadyQueryC = {
      ...baseQueryC,
      workload: { ...baseQueryC.workload, calls_per_client: 3 },
      points: [
        {
          ...baseQueryC.points[0],
          intended: 3,
          successful: 3,
          samples_sec: [0.001, 0.001, 0.001],
        },
      ],
    };

    const [medianGroup] = summaryGroups(
      [skewedBranchA, steadyBranchB, summaryOnlyBranchC],
      [skewedQueryA, steadyQueryB, steadyQueryC],
      'median',
    );
    expect(medianGroup.matchedSystems).toBe(3);
    expect(medianGroup.rows[0].branch).toMatchObject({ seconds: 0.01 });
    expect(medianGroup.rows[0].speed?.branch).toBeCloseTo(0.5);
    expect(medianGroup.rows[2].speed?.branch).toBe(1);

    const [meanGroup] = summaryGroups(
      [skewedBranchA, steadyBranchB, summaryOnlyBranchC],
      [skewedQueryA, steadyQueryB, steadyQueryC],
      'mean',
    );
    expect(meanGroup.matchedSystems).toBe(2);
    expect(meanGroup.rows[0].branch).toMatchObject({
      seconds: expect.closeTo(0.03),
    });
    expect(meanGroup.rows[0].query).toMatchObject({
      seconds: expect.closeTo(0.002),
    });
    expect(meanGroup.rows[0].speed?.branch).toBeCloseTo(0.02 / 0.03);
    expect(meanGroup.rows[0].speed?.query).toBeCloseTo(0.0015 / 0.002);
    expect(meanGroup.rows[1].speed).toEqual({ branch: 1, query: 1 });
    expect(meanGroup.rows[2].branch).toMatchObject({
      reason: 'No mean recorded',
    });
    expect(meanGroup.rows[2].speed).toBeNull();
  });
});

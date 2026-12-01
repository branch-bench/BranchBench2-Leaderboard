import { describe, expect, it } from 'vitest';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import { DRIVER_TERMS, workflow } from './definitions';
import { BRANCH_DIAGRAMS, SUMMARY_DIAGRAMS } from './branch-diagrams';
import type { BranchMark, BranchNodeKind, BranchSpec } from './types';

type PathMark = Extract<BranchMark, { readonly kind: 'path' }>;
type NodeMark = Extract<BranchMark, { readonly kind: 'node' }>;
type LabelMark = Extract<BranchMark, { readonly kind: 'label' }>;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface Segment {
  readonly start: Point;
  readonly end: Point;
}

const pathsOf = (spec: BranchSpec): readonly PathMark[] =>
  spec.marks.filter((mark): mark is PathMark => mark.kind === 'path');

const nodesOf = (
  spec: BranchSpec,
  kind?: BranchNodeKind,
): readonly NodeMark[] =>
  spec.marks.filter(
    (mark): mark is NodeMark =>
      mark.kind === 'node' && (kind === undefined || mark.node === kind),
  );

const labelsOf = (spec: BranchSpec): readonly LabelMark[] =>
  spec.marks.filter((mark): mark is LabelMark => mark.kind === 'label');

const pathEndpoints = (d: string): Segment => {
  const commands = d.match(/[MLHVC][^MLHVC]*/g) ?? [];
  let start: Point | null = null;
  let x = 0;
  let y = 0;
  for (const command of commands) {
    const op = command[0];
    const nums = command
      .slice(1)
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    switch (op) {
      case 'M':
      case 'L':
        x = nums[0]!;
        y = nums[1]!;
        if (start === null) start = { x, y };
        break;
      case 'H':
        x = nums[0]!;
        break;
      case 'V':
        y = nums[0]!;
        break;
      case 'C':
        x = nums[4]!;
        y = nums[5]!;
        break;
      default:
        throw new Error(`Unsupported path command ${String(op)} in "${d}"`);
    }
  }
  if (start === null) throw new Error(`Path "${d}" has no start coordinate`);
  return { start, end: { x, y } };
};

const linearSegments = (d: string): readonly Segment[] => {
  const commands = d.match(/[MLHVC][^MLHVC]*/g) ?? [];
  const segments: Segment[] = [];
  let x = 0;
  let y = 0;
  for (const command of commands) {
    const op = command[0];
    const nums = command
      .slice(1)
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (op === 'M') {
      x = nums[0]!;
      y = nums[1]!;
    } else if (op === 'L') {
      const next = { x: nums[0]!, y: nums[1]! };
      segments.push({ start: { x, y }, end: next });
      x = next.x;
      y = next.y;
    } else if (op === 'H') {
      const next = { x: nums[0]!, y };
      segments.push({ start: { x, y }, end: next });
      x = next.x;
    } else if (op === 'V') {
      const next = { x, y: nums[0]! };
      segments.push({ start: { x, y }, end: next });
      y = next.y;
    } else if (op === 'C') {
      x = nums[4]!;
      y = nums[5]!;
    }
  }
  return segments;
};

const pointToSegmentDistance = (p: Point, seg: Segment): number => {
  const dx = seg.end.x - seg.start.x;
  const dy = seg.end.y - seg.start.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - seg.start.x, p.y - seg.start.y);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - seg.start.x) * dx + (p.y - seg.start.y) * dy) / lenSq),
  );
  return Math.hypot(p.x - (seg.start.x + t * dx), p.y - (seg.start.y + t * dy));
};

const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

describe('Workflow and summary branch diagrams', () => {
  it('keeps all coordinates inside viewBox and all animation timings ordered', () => {
    for (const suite of [BRANCH_DIAGRAMS, SUMMARY_DIAGRAMS]) {
      for (const key of KNOWN_WORKFLOW_KEYS) {
        const spec = suite[key];
        for (const mark of spec.marks) {
          if (mark.kind === 'path') {
            expect(mark.from).toBeGreaterThanOrEqual(0);
            expect(mark.to).toBeLessThanOrEqual(1);
            expect(mark.from).toBeLessThanOrEqual(mark.to);
          } else {
            expect(mark.at).toBeGreaterThanOrEqual(0);
            expect(mark.at).toBeLessThanOrEqual(1);
            expect(mark.x).toBeGreaterThanOrEqual(0);
            expect(mark.x).toBeLessThanOrEqual(spec.width);
            expect(mark.y).toBeGreaterThanOrEqual(0);
            expect(mark.y).toBeLessThanOrEqual(spec.height);
          }
        }
      }
    }
  });

  it('(a) S1 rl_env has zero merge arrows and positions S steps cleanly above its bracket', () => {
    for (const spec of [BRANCH_DIAGRAMS.rl_env, SUMMARY_DIAGRAMS.rl_env]) {
      const arrows = pathsOf(spec).filter((mark) => mark.arrow);
      expect(arrows).toHaveLength(0);

      const bracket = pathsOf(spec).find(
        (mark) => mark.tone === 'operation' && mark.line === undefined,
      );
      expect(bracket).toBeDefined();
      const bracketY = pathEndpoints(bracket!.d).start.y;
      const stepsLabel = labelsOf(spec).find((mark) => mark.text === 'S steps');
      expect(stepsLabel).toBeDefined();
      expect(stepsLabel!.y).toBeLessThanOrEqual(bracketY - 5);
    }

    expect(nodesOf(BRANCH_DIAGRAMS.rl_env, 'read')).toHaveLength(6);
    expect(nodesOf(BRANCH_DIAGRAMS.rl_env, 'deleted')).toHaveLength(1);
    expect(nodesOf(SUMMARY_DIAGRAMS.rl_env, 'read')).toHaveLength(3);
    expect(nodesOf(SUMMARY_DIAGRAMS.rl_env, 'deleted')).toHaveLength(1);
  });

  it('(b) S2 context_mgmt has open branch B first, ends at revert B, and uses one dashed rebase arrow', () => {
    expect(SUMMARY_DIAGRAMS.context_mgmt).toBe(BRANCH_DIAGRAMS.context_mgmt);
    const spec = BRANCH_DIAGRAMS.context_mgmt;

    const dashedArrows = pathsOf(spec).filter(
      (mark) => mark.line === 'dash' && mark.arrow,
    );
    expect(dashedArrows).toHaveLength(1);
    const rebase = pathEndpoints(dashedArrows[0]!.d);
    expect(rebase.end.x).toBeLessThan(rebase.start.x);
    expect(rebase.end.y).toBeLessThan(rebase.start.y);

    const ffLabel = labelsOf(spec).find((mark) => mark.text === 'ff');
    expect(ffLabel).toBeDefined();

    const mainY = nodesOf(spec, 'start')[0]!.y;
    const branchANode = nodesOf(spec, 'branch').find((n) => n.y < mainY);
    const branchBNode = nodesOf(spec, 'branch').find((n) => n.y === mainY);
    const branchCNode = nodesOf(spec, 'branch').find((n) => n.y > mainY);
    expect(branchANode).toBeDefined();
    expect(branchBNode).toBeDefined();
    expect(branchCNode).toBeDefined();
    expect(branchBNode!.x).toBe(branchANode!.x);
    expect(
      nodesOf(spec, 'main').some(
        (n) => n.x === branchBNode!.x && n.y === mainY,
      ),
    ).toBe(false);

    // Branch B ends at revert B (the start of the rebase arrow), with no extra commits after it.
    const mainCommitsOnB = nodesOf(spec, 'main').filter((n) => n.y === mainY);
    const maxBMainX = Math.max(...mainCommitsOnB.map((n) => n.x));
    expect(rebase.start).toEqual({ x: maxBMainX, y: mainY });
    expect(rebase.end).toEqual({ x: branchANode!.x, y: branchANode!.y });
  });

  it('(c) S3 multi_agent lands all 4 merge arrows on distinct main commits without crossing branch commits', () => {
    const spec = BRANCH_DIAGRAMS.multi_agent;
    const mainCommits = nodesOf(spec, 'main');
    const mergeArrows = pathsOf(spec).filter(
      (mark) => mark.arrow && mark.tone === 'branch' && mark.line === undefined,
    );
    expect(mergeArrows).toHaveLength(4);

    const landedMainKeys = new Set<string>();
    for (const arrow of mergeArrows) {
      const { end } = pathEndpoints(arrow.d);
      const target = mainCommits.find((commit) => samePoint(commit, end));
      expect(target).toBeDefined();
      landedMainKeys.add(`${target!.x},${target!.y}`);
    }
    expect(landedMainKeys.size).toBe(4);
    expect(nodesOf(spec, 'conflict')).toHaveLength(3);

    // No side-branch segment may pass through a non-incident side-branch commit.
    const branchCommits = nodesOf(spec, 'branch');
    const sideBranchPaths = pathsOf(spec).filter(
      (mark) => mark.tone === 'branch',
    );
    for (const branchPath of sideBranchPaths) {
      for (const seg of linearSegments(branchPath.d)) {
        for (const commit of branchCommits) {
          if (samePoint(commit, seg.start) || samePoint(commit, seg.end)) {
            continue;
          }
          // Commits on the same horizontal branch line belong to that path; disallow diagonal crossings.
          const isHorizontalSameRow =
            seg.start.y === seg.end.y && commit.y === seg.start.y;
          if (isHorizontalSameRow) continue;
          expect(pointToSegmentDistance(commit, seg)).toBeGreaterThan(8);
        }
      }
    }

    const summaryMerges = pathsOf(SUMMARY_DIAGRAMS.multi_agent).filter(
      (mark) => mark.arrow && mark.tone === 'branch',
    );
    expect(summaryMerges).toHaveLength(1);
    const summaryTarget = nodesOf(SUMMARY_DIAGRAMS.multi_agent, 'main').find(
      (commit) => samePoint(commit, pathEndpoints(summaryMerges[0]!.d).end),
    );
    expect(summaryTarget).toBeDefined();
  });

  it('(d) S4 dev_agent points both rebase arrows from main onto dev branches and extends upper branch through review', () => {
    const spec = BRANCH_DIAGRAMS.dev_agent;
    const mainY = nodesOf(spec, 'start')[0]!.y;
    const mainPaths = pathsOf(spec).filter(
      (mark) => mark.tone === 'main' && mark.weight === 'heavy',
    );
    expect(mainPaths).toHaveLength(1);

    const rebaseArrows = pathsOf(spec).filter(
      (mark) => mark.line === 'dash' && mark.arrow,
    );
    expect(rebaseArrows).toHaveLength(2);
    const endpoints = rebaseArrows.map((arrow) => pathEndpoints(arrow.d));
    for (const { start, end } of endpoints) {
      expect(start.y).toBe(mainY);
      expect(
        nodesOf(spec, 'branch').some((commit) => samePoint(commit, end)),
      ).toBe(true);
    }
    expect(endpoints.some(({ end }) => end.y < mainY)).toBe(true);
    expect(endpoints.some(({ end }) => end.y > mainY)).toBe(true);

    // Upper branch continues past review phase and has its deleted mark attached beside its end.
    const upperCommits = nodesOf(spec, 'branch').filter((n) => n.y < mainY);
    const reviewBracket = pathsOf(spec)
      .filter((mark) => mark.tone === 'operation' && mark.line === undefined)
      .sort(
        (a, b) => pathEndpoints(a.d).start.x - pathEndpoints(b.d).start.x,
      )[1]!;
    const reviewStartX = pathEndpoints(reviewBracket.d).start.x;
    const reviewCommits = upperCommits.filter((n) => n.x >= reviewStartX);
    expect(reviewCommits.length).toBeGreaterThanOrEqual(2);

    // Both phase labels sit cleanly above their brackets.
    const bracketY = pathEndpoints(reviewBracket.d).start.y;
    for (const phase of ['dev phase', 'review phase']) {
      const phaseLabel = labelsOf(spec).find((mark) => mark.text === phase);
      expect(phaseLabel).toBeDefined();
      expect(phaseLabel!.y).toBeLessThanOrEqual(bracketY - 5);
    }

    // Compact summary keeps 1 heavy main line and 1 upward rebase arrow from main.
    const summary = SUMMARY_DIAGRAMS.dev_agent;
    const summaryMainY = nodesOf(summary, 'start')[0]!.y;
    expect(
      pathsOf(summary).filter((mark) => mark.weight === 'heavy'),
    ).toHaveLength(1);
    const summaryRebases = pathsOf(summary).filter(
      (mark) => mark.line === 'dash' && mark.arrow,
    );
    expect(summaryRebases).toHaveLength(1);
    const summaryRebase = pathEndpoints(summaryRebases[0]!.d);
    expect(summaryRebase.start.y).toBe(summaryMainY);
    expect(summaryRebase.end.y).toBeLessThan(summaryMainY);
  });

  it('(e) S5 ops_agent separates incident and head labels and resets backward on main', () => {
    for (const spec of [
      BRANCH_DIAGRAMS.ops_agent,
      SUMMARY_DIAGRAMS.ops_agent,
    ]) {
      const texts = labelsOf(spec).map((mark) => mark.text);
      expect(texts).toContain('incident');
      expect(texts).toContain('head');
      expect(texts).not.toContain('incident head');

      const resetArrows = pathsOf(spec).filter(
        (mark) => mark.line === 'dash' && mark.arrow,
      );
      expect(resetArrows).toHaveLength(1);
      const reset = pathEndpoints(resetArrows[0]!.d);
      expect(reset.end.x).toBeLessThan(reset.start.x);
      expect(reset.end.y).toBe(reset.start.y);
    }
  });

  it('(f) S6 data_agent draws heavy batch edges, backward reset, rebases from main, and merges back to main', () => {
    const spec = BRANCH_DIAGRAMS.data_agent;
    const mainY = nodesOf(spec, 'start')[0]!.y;
    const mainCommits = nodesOf(spec, 'main');
    const branchCommits = nodesOf(spec, 'branch');

    // Main plus both upper and lower batch branches are heavy traffic.
    expect(
      pathsOf(spec).filter((mark) => mark.weight === 'heavy'),
    ).toHaveLength(3);
    expect(
      pathsOf(spec).filter(
        (mark) => mark.tone === 'branch' && mark.weight === 'heavy',
      ),
    ).toHaveLength(2);

    const dashedArrows = pathsOf(spec)
      .filter((mark) => mark.line === 'dash' && mark.arrow)
      .map((mark) => pathEndpoints(mark.d));
    expect(dashedArrows).toHaveLength(3);

    // 1 backward reset on the upper batch branch.
    const resets = dashedArrows.filter(({ start }) => start.y < mainY);
    expect(resets).toHaveLength(1);
    expect(resets[0]!.end.x).toBeLessThan(resets[0]!.start.x);
    expect(
      branchCommits.some((commit) => samePoint(commit, resets[0]!.end)),
    ).toBe(true);

    // 2 rebases starting on main and ending on the upper and lower batch branches.
    const rebases = dashedArrows.filter(({ start }) => start.y === mainY);
    expect(rebases).toHaveLength(2);
    expect(rebases.some(({ end }) => end.y < mainY)).toBe(true);
    expect(rebases.some(({ end }) => end.y > mainY)).toBe(true);
    for (const { start, end } of rebases) {
      expect(mainCommits.some((commit) => samePoint(commit, start))).toBe(true);
      expect(branchCommits.some((commit) => samePoint(commit, end))).toBe(true);
    }

    // 2 solid merge arrows returning from batch branches onto distinct main commits.
    const merges = pathsOf(spec)
      .filter(
        (mark) =>
          mark.arrow && mark.tone === 'branch' && mark.line === undefined,
      )
      .map((mark) => pathEndpoints(mark.d));
    expect(merges).toHaveLength(2);
    expect(merges.some(({ start }) => start.y < mainY)).toBe(true);
    expect(merges.some(({ start }) => start.y > mainY)).toBe(true);
    for (const { end } of merges) {
      expect(mainCommits.some((commit) => samePoint(commit, end))).toBe(true);
    }

    // Compact summary keeps thick main + 1 thick batch, backward reset, upward rebase, downward merge.
    const summary = SUMMARY_DIAGRAMS.data_agent;
    const summaryMainY = nodesOf(summary, 'start')[0]!.y;
    expect(
      pathsOf(summary).filter((mark) => mark.weight === 'heavy'),
    ).toHaveLength(2);
    const summaryDashed = pathsOf(summary)
      .filter((mark) => mark.line === 'dash' && mark.arrow)
      .map((mark) => pathEndpoints(mark.d));
    expect(summaryDashed).toHaveLength(2);
    expect(
      summaryDashed.some(
        ({ start, end }) => start.y < summaryMainY && end.x < start.x,
      ),
    ).toBe(true);
    expect(
      summaryDashed.some(
        ({ start, end }) => start.y === summaryMainY && end.y < summaryMainY,
      ),
    ).toBe(true);
    const summaryMerges = pathsOf(summary).filter(
      (mark) => mark.arrow && mark.tone === 'branch' && mark.line === undefined,
    );
    expect(summaryMerges).toHaveLength(1);
    expect(pathEndpoints(summaryMerges[0]!.d).end.y).toBe(summaryMainY);
  });

  it('defines exec(), states scenario defaults and symbols, and drops the duplicate Rollouts glossary entry', () => {
    const terms = new Map(DRIVER_TERMS);
    expect(terms.get('exec()')).toContain('exec(O, S)');
    expect(terms.get('Data scale')).toContain('W = 1');
    expect(terms.get('Branch intensity')).toContain('1');
    expect(terms.get('Data intensity')).toContain('1');
    expect(terms.get('spine')).toContain('main branch');
    expect(terms.get('Invariant checks')).toContain('assertions');
    expect(terms.get('GC')).toContain('Garbage collection');
    const rlTerms = workflow('rl_env').terms;
    expect(rlTerms.map(([symbol]) => symbol)).toEqual([
      'T',
      't_i',
      'G',
      'S',
      'GRPO',
    ]);
    expect(new Map(rlTerms).has('Rollouts')).toBe(false);
  });
});

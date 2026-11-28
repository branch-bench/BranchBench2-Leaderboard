import { describe, expect, it } from 'vitest';
import { statsFor } from './board';
import {
  endLabels,
  LABEL_STEP,
  rankScale,
  ROW,
  storyText,
  TOP,
} from './rankchart-layout';
import type { Attempt, MacroRecord } from './types';

const keys = ['rl_env', 'dev_agent'] as const;
const outcome = (time: number | null): Attempt['outcome'] =>
  time === null
    ? { status: 'failed', reasons: ['worker failed'] }
    : { status: 'verified', reasons: [], completion_sec: time };
function campaign(system: string, times: readonly (number | null)[]) {
  const record: MacroRecord = {
    system,
    folder: system,
    machine: 'host',
    version: '1',
    source: `${system}.json`,
    hosted: 'no',
    execution_profile: 'local_single_host',
    tags: [],
    campaign_id: system,
    group: 'cohort',
    preset: 'full',
    native_only: false,
    commit: 'commit',
    started: '2026-11-11',
    attempts: Object.fromEntries(
      keys.map((key, c) => [
        key,
        {
          attempt_id: `${system}-${key}`,
          date: '2026-11-11',
          source: 'attempt.json',
          outcome: outcome(times[c] ?? null),
        },
      ]),
    ),
  };
  return record;
}
const fast = campaign('Fast', [1, 4]),
  tied = campaign('Tied', [1, 2]),
  slow = campaign('Slow', [3, null]),
  rows = [fast, tied, slow],
  stats = statsFor(rows, keys),
  scale = rankScale(rows, keys, stats),
  middle = (place: number) => TOP + (place - 1) * ROW + ROW / 2;

describe('rank chart layout', () => {
  it('places systems one row per rank, tied systems together, and missing times in the lane', () => {
    expect(scale.target('rank')).toEqual([
      [middle(1), middle(2)],
      [middle(1), middle(1)],
      [middle(3), scale.lane],
    ]);
  });

  it('places the gap view on a log scale whose guides reach the widest gap', () => {
    const [first, , third] = scale.target('gap');
    expect(first?.[0]).toBe(middle(1));
    expect(third?.[0]).toBeCloseTo(scale.yGap(3));
    expect(scale.guides).toEqual([1, 1.5, 2, 3]);
  });

  it('separates tied or close names and stacks missing names below the lane title', () => {
    const labels = endLabels(
      rows,
      [
        [0, 100],
        [0, 104],
        [0, 500],
      ],
      1,
      500,
      false,
    );
    expect(labels.get(fast)).toBe(104);
    expect(labels.get(tied)).toBe(104 + LABEL_STEP);
    expect(labels.get(slow)).toBe(504);
  });

  it('fits every unranked name when both ends have no times', () => {
    const missing = rows.map((row) => campaign(row.system, [null, null]));
    const plot = rankScale(missing, keys, statsFor(missing, keys));
    const labels = endLabels(missing, plot.target('rank'), 0, plot.lane, true);
    expect([...labels.values()]).toEqual(
      missing.map((_, i) => plot.lane + 4 + (i + 1) * LABEL_STEP),
    );
    expect(Math.max(...labels.values()) + 8).toBeLessThan(plot.height);
  });

  it('introduces the leader until the reader follows a system', () => {
    const story = (focus: MacroRecord | null, leader: MacroRecord | null) =>
      storyText({
        focus,
        leader,
        keys,
        lows: scale.lows,
        stats,
        mode: 'rank',
        sortedName: 'Agentic RL environment',
      });
    expect(story(fast, fast)).toBe(
      'Fast is fastest on Agentic RL environment. It ranks 1st and 2nd across the two workflows.',
    );
    expect(story(slow, null)).toBe(
      'Slow ranks 3rd and no verified time across the two workflows.',
    );
    expect(story(null, null)).toBe(
      'No system has a verified attempt to compare.',
    );
  });
});

import { ordinal } from '../../domain/format';
import { count, spoken, type Stats } from './board';
import { timetableSeconds } from './domain';
import type { TimetableRow, WorkflowKey } from './types';

export type Mode = 'rank' | 'gap';
export const TOP = 64,
  ROW = 32,
  LABEL_STEP = 26;
const GAPS = [1.5, 2, 3, 4, 6, 8, 10, 15, 20];

/**
 * The chart's vertical positions. Rank puts each system one row per place; Gap to fastest puts it on a log scale of its
 * time over the fastest time. A system without a plotted time drops to the lane below the ranks.
 */
export function rankScale<Row extends TimetableRow>(
  rows: readonly Row[],
  keys: readonly WorkflowKey[],
  stats: Readonly<Record<WorkflowKey, Stats<Row>>>,
) {
  const lane = TOP + rows.length * ROW + 24,
    lows = keys.map((key) => stats[key].fastest);
  const leftMissing = rows.length - stats[keys[0]].timed.length,
    rightMissing = rows.length - stats[keys.at(-1)!].timed.length;
  const widest = Math.max(
    1,
    ...keys.map((key) => {
      const { fastest, timed } = stats[key],
        slowest = timed.at(-1)?.time;
      return fastest && slowest ? slowest / fastest : 1;
    }),
  );
  const maxGap = GAPS.find((step) => step >= widest) ?? widest;
  const yGap = (gap: number) =>
    TOP +
    ROW / 2 +
    (Math.log(gap) / Math.log(maxGap)) * Math.max(0, rows.length - 1) * ROW;
  const target = (mode: Mode) =>
    rows.map((row) =>
      keys.map((key, c) => {
        const time = timetableSeconds(row, key),
          low = lows[c];
        if (time === null || low === null) return lane;
        return mode === 'rank'
          ? TOP + ((stats[key].rank.get(row) ?? 1) - 1) * ROW + ROW / 2
          : yGap(time / low);
      }),
    );
  return {
    lane,
    height: lane + 16 + Math.max(leftMissing, rightMissing - 1, 0) * LABEL_STEP,
    lows,
    yGap,
    target,
    /** The ×1, ×1.5, ×2 … guides of the gap view, up to the widest gap. */
    guides: [1, ...GAPS].filter((step) => step <= maxGap),
  };
}

/** Separate the names around tied or close times, and keep them above the no-time lane. */
export function endLabels<Row extends TimetableRow>(
  rows: readonly Row[],
  ys: readonly (readonly number[])[],
  column: number,
  lane: number,
  hasLaneTitle: boolean,
): ReadonlyMap<Row, number> {
  const placed = new Map<Row, number>();
  const ends = rows.map((row, i) => [row, ys[i]?.[column] ?? lane] as const);
  const timed = ends.filter(([, y]) => y < lane).sort((a, b) => a[1] - b[1]);
  let last = -Infinity;
  timed.forEach(([row, y], i) => {
    const ceiling = lane + 4 - (timed.length - i) * LABEL_STEP;
    last = Math.min(Math.max(y + 4, last + LABEL_STEP), ceiling);
    placed.set(row, last);
  });
  const inLane = ends.filter(([, y]) => y === lane);
  inLane.forEach(([row], i) =>
    placed.set(row, lane + 4 + (i + Number(hasLaneTitle)) * LABEL_STEP),
  );
  return placed;
}

/** One sentence that reads the followed system's rank or gap in every workflow. */
export function storyText<Row extends TimetableRow>({
  focus,
  leader,
  keys,
  lows,
  stats,
  mode,
  sortedName,
  preview = false,
}: {
  focus: Row | null;
  /** The sorted workflow's fastest system while nothing is followed, which the story introduces. */
  leader: Row | null;
  keys: readonly WorkflowKey[];
  lows: readonly (number | null)[];
  stats: Readonly<Record<WorkflowKey, Stats<Row>>>;
  mode: Mode;
  sortedName: string;
  preview?: boolean;
}) {
  if (!focus)
    return preview
      ? 'No system has an archive time to compare.'
      : 'No system has a verified attempt to compare.';
  const each = keys.map((key, c) => {
    const time = timetableSeconds(focus, key),
      low = lows[c];
    return time === null || !low
      ? preview
        ? 'no preview time'
        : 'no verified time'
      : mode === 'rank'
        ? ordinal(stats[key].rank.get(focus) ?? 0)
        : `×${(time / low).toFixed(2)}`;
  });
  const intro =
    focus === leader ? `${focus.system} is fastest on ${sortedName}. ` : '';
  return mode === 'rank'
    ? `${intro}${intro ? 'It' : focus.system} ranks ${spoken(each)} across the ${count(keys.length)} workflows.`
    : `${intro}${intro ? 'Its' : `${focus.system}'s`} times are ${spoken(each)} the fastest, workflow by workflow.`;
}

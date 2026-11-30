import type { Stats } from './board';
import { timetableSeconds } from './domain';
import type { TimetableRow, WorkflowKey } from './types';

export type Mode = 'rank' | 'gap';
export const TOP = 64,
  ROW = 32,
  LABEL_STEP = 26;
export const GAP_GUIDES = [
  1, 2, 3, 5, 10, 20, 50, 100, 200, 500, 1000,
] as const;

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
      return fastest !== null &&
        fastest > 0 &&
        slowest !== undefined &&
        slowest > 0
        ? slowest / fastest
        : 1;
    }),
  );
  const maxGap =
    GAP_GUIDES.find((step) => step > 1 && step >= widest) ??
    Math.max(2, widest);
  const logMax = Math.log(maxGap);
  const yGap = (gap: number) => {
    if (
      !Number.isFinite(gap) ||
      gap <= 1 ||
      !Number.isFinite(logMax) ||
      logMax <= 0
    )
      return TOP + ROW / 2;
    return (
      TOP +
      ROW / 2 +
      (Math.log(gap) / logMax) * Math.max(0, rows.length - 1) * ROW
    );
  };
  const target = (mode: Mode) =>
    rows.map((row) =>
      keys.map((key, c) => {
        const time = timetableSeconds(row, key),
          low = lows[c];
        if (time === null || low === null) return lane;
        if (mode === 'rank')
          return TOP + ((stats[key].rank.get(row) ?? 1) - 1) * ROW + ROW / 2;
        if (low <= 0) return time <= 0 ? yGap(1) : lane;
        return yGap(time / low);
      }),
    );
  return {
    lane,
    height: lane + 16 + Math.max(leftMissing, rightMissing - 1, 0) * LABEL_STEP,
    lows,
    yGap,
    target,
    /** The ×1, ×2, ×3 … guides of the gap view, up to the widest gap. */
    guides: GAP_GUIDES.filter((step) => step <= maxGap),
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

/** Short status line naming the system currently followed in the chart. */
export function storyText<Row extends TimetableRow>({
  focus,
  leader,
  sortedName,
  preview = false,
  label,
}: {
  focus: Row | null;
  /** The sorted scenario's fastest system while nothing is followed. */
  leader: Row | null;
  sortedName: string;
  preview?: boolean;
  label?: string;
}) {
  if (!focus)
    return preview
      ? 'No system has an archive time to compare.'
      : 'No system has a correct (✓) run to compare.';
  return `Following ${label ?? focus.system}${focus === leader ? ` (fastest on ${sortedName})` : ''}.`;
}

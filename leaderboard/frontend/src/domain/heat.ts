import { extent } from 'd3-array';
import { scaleQuantize } from 'd3-scale';

export type HeatLevel = 1 | 2 | 3 | 4 | 5;
export interface HeatColumn {
  /** The ColorBrewer class of a value within its column, fastest darkest, or undefined when fewer than two values compare. */
  readonly level: (value: number | null) => HeatLevel | undefined;
  /** The fastest value when at least two values compare, otherwise null. */
  readonly fastest: number | null;
}

/** The heat scale of one column or row of times. Missing values are left out of the comparison. */
export function heatColumn(values: readonly (number | null)[]): HeatColumn {
  const known = values.filter((value): value is number => value !== null);
  if (known.length < 2) return { level: () => undefined, fastest: null };
  const [lo, hi] = extent(known) as [number, number];
  const scale = scaleQuantize<HeatLevel>(
    [lo, hi],
    lo === hi ? [5] : [5, 4, 3, 2, 1],
  );
  return {
    level: (value) => (value === null ? undefined : scale(value)),
    fastest: lo,
  };
}

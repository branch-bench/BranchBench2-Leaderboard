import { extent } from 'd3-array';
import { scaleQuantize } from 'd3-scale';
import { schemeBlues } from 'd3-scale-chromatic';
import type { CSSProperties } from 'react';
export function heatStyle(
  values: readonly (number | null)[],
  value: number | null,
): { style: CSSProperties | undefined; level: number | undefined } {
  const known = values.filter((v): v is number => v !== null);
  if (value === null || known.length < 2)
    return { style: undefined, level: undefined };
  const [lo, hi] = extent(known) as [number, number];
  const level = scaleQuantize(
    [lo, hi],
    lo === hi ? [5] : [5, 4, 3, 2, 1],
  )(value);
  return {
    level,
    style: { '--cell-fill': schemeBlues[9][level - 1] } as CSSProperties,
  };
}

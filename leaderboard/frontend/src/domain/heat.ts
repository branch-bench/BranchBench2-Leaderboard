import { extent } from 'd3-array';
import { scaleQuantize } from 'd3-scale';
import type { ReactNode } from 'react';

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

/**
 * One heat scale per group of a row. Values compare only inside their own group, so runs under different
 * protocols never share a color scale. `groups` names the group of each value, in the same order.
 */
export function heatByGroup(
  values: readonly (number | null)[],
  groups: readonly string[],
): ReadonlyMap<string, HeatColumn> {
  return new Map(
    [...new Set(groups)].map((group) => [
      group,
      heatColumn(
        values.map((value, index) => (groups[index] === group ? value : null)),
      ),
    ]),
  );
}

/** A record with a value. `level` is undefined when fewer than two values compare. */
export interface ValueHeatCell<Subject> {
  readonly kind: 'value';
  readonly subject: Subject;
  readonly level: HeatLevel | undefined;
  readonly fastest: boolean;
}

/**
 * A heatmap cell that stands for a record. `subject` is what the cell opens. An `na` cell has no value on the
 * scale, such as a failed or unsupported attempt.
 */
export type RecordedHeatCell<Subject> =
  { readonly kind: 'na'; readonly subject: Subject } | ValueHeatCell<Subject>;

/** One cell of a heatmap. A missing cell has no record: it prints a dash and opens nothing. */
export type HeatCell<Subject> =
  { readonly kind: 'missing' } | RecordedHeatCell<Subject>;

/** A row's place in the sorted column, or the reason that it has none. */
export type HeatRank =
  | { readonly kind: 'ranked'; readonly place: number }
  | { readonly kind: 'unranked'; readonly reason: string };

/** One row of a heatmap: a row header, then one cell per column. */
export interface HeatmapRow<Subject> {
  readonly key: string;
  /** What the row header prints. */
  readonly head: ReactNode;
  /** One cell per column, in column order. */
  readonly cells: readonly HeatCell<Subject>[];
  /** Printed by a sortable heatmap only. */
  readonly rank?: HeatRank;
}

/** Rows that belong together. Each group is one row group of the table. */
export interface HeatmapGroup<Subject> {
  readonly key: string;
  /** The accessible name of the row group. */
  readonly label?: string;
  /** A heading row above the group's rows, across every column. */
  readonly heading?: ReactNode;
  readonly rows: readonly HeatmapRow<Subject>[];
}

/** The cell of one value on its heat scale. A null value takes no color and is never the fastest. */
export const valueCell = <Subject>(
  subject: Subject,
  value: number | null,
  heat: HeatColumn,
): ValueHeatCell<Subject> => ({
  kind: 'value',
  subject,
  level: heat.level(value),
  fastest: value !== null && heat.fastest === value,
});

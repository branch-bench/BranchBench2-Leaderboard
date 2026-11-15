import { heatColumn, type HeatColumn } from '../../domain/heat';
import { completion, groupStats } from './domain';
import type { MacroRecord, WorkflowKey } from './types';

export type Stats = ReturnType<typeof groupStats>;

/** One open result: a system's attempt at one workflow. */
export interface Pick {
  readonly id: string;
  readonly key: WorkflowKey;
}

const byName = (a: MacroRecord, b: MacroRecord) =>
  a.system.localeCompare(b.system) || a.machine.localeCompare(b.machine);

/** Ranks per workflow among the rows of one comparison; ties share a rank. */
export const statsFor = (
  rows: readonly MacroRecord[],
  keys: readonly WorkflowKey[],
): Readonly<Record<WorkflowKey, Stats>> =>
  Object.fromEntries(keys.map((key) => [key, groupStats(rows, key)]));

/** The ColorBrewer scale of each workflow column among the rows of one comparison. */
export const heatFor = (
  rows: readonly MacroRecord[],
  keys: readonly WorkflowKey[],
): Readonly<Record<WorkflowKey, HeatColumn>> =>
  Object.fromEntries(
    keys.map((key) => [
      key,
      heatColumn(rows.map((row) => completion(row, key))),
    ]),
  );

/** Rows ranked by one workflow's completion time, then the rows without a verified attempt by name. */
export function orderBy(
  rows: readonly MacroRecord[],
  stats: Stats,
  descending = false,
): readonly MacroRecord[] {
  const member = new Set(rows),
    timed = stats.timed
      .map((value) => value.campaign)
      .filter((row) => member.has(row));
  return [
    ...(descending ? [...timed].reverse() : timed),
    ...rows.filter((row) => !stats.rank.has(row)).sort(byName),
  ];
}

/** A system's place in one comparison, kept when another run of it is chosen for the board. */
export const rowKey = (row: MacroRecord) => `${row.folder}/${row.machine}`;

export const cellId = (row: MacroRecord, key: WorkflowKey) =>
  `cell-${row.campaign_id}-${key}`;

const WORDS = [
  'no',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];
/** Small counts as words, larger ones as figures. */
export const count = (n: number) => WORDS[n] ?? String(n);

const LIST = new Intl.ListFormat('en-GB', { type: 'conjunction' });
/** A list read aloud: a, b and c. */
export const spoken = (items: readonly string[]) => LIST.format(items);

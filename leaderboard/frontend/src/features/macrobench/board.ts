import { compareVersions } from '../../domain/format';
import {
  heatColumn,
  valueCell,
  type HeatCell,
  type HeatColumn,
} from '../../domain/heat';
import { groupStats, timetableSeconds, timetableStatus } from './domain';
import type { MacroRecord, TimetableRow, WorkflowKey } from './types';

export type Stats<Row extends TimetableRow = MacroRecord> = ReturnType<
  typeof groupStats<Row>
>;

/** One open result: a system's attempt at one workflow. */
export interface Pick {
  readonly id: string;
  readonly key: WorkflowKey;
}

const byName = (a: TimetableRow, b: TimetableRow) =>
  a.system.localeCompare(b.system) ||
  ('attempts' in a && 'attempts' in b
    ? compareVersions(a.version, b.version) ||
      a.machine.localeCompare(b.machine)
    : 0);

/** Ranks per workflow among the rows of one comparison; ties share a rank. */
export const statsFor = <Row extends TimetableRow>(
  rows: readonly Row[],
  keys: readonly WorkflowKey[],
): Readonly<Record<WorkflowKey, Stats<Row>>> =>
  Object.fromEntries(keys.map((key) => [key, groupStats(rows, key)]));

/** The ColorBrewer scale of each workflow column among the rows of one comparison. */
export const heatFor = (
  rows: readonly TimetableRow[],
  keys: readonly WorkflowKey[],
): Readonly<Record<WorkflowKey, HeatColumn>> =>
  Object.fromEntries(
    keys.map((key) => [
      key,
      heatColumn(rows.map((row) => timetableSeconds(row, key))),
    ]),
  );

/** What one timetable cell opens: a row's result in one workflow, as its time or as the outcome in place of one. */
export type TimetableEntry<Row extends TimetableRow> =
  | { readonly row: Row; readonly key: WorkflowKey; readonly time: number }
  | {
      readonly row: Row;
      readonly key: WorkflowKey;
      readonly status: NonNullable<ReturnType<typeof timetableStatus>>;
    };

/** One timetable cell: a time on its workflow's heat scale, an outcome without a time, or no record. */
export function timetableCell<Row extends TimetableRow>(
  row: Row,
  key: WorkflowKey,
  heat: HeatColumn,
): HeatCell<TimetableEntry<Row>> {
  const time = timetableSeconds(row, key);
  if (time !== null) return valueCell({ row, key, time }, time, heat);
  const status = timetableStatus(row, key);
  return status
    ? { kind: 'na', subject: { row, key, status } }
    : { kind: 'missing' };
}

/** Rows ranked by one workflow's completion time, then the rows without a verified attempt by name. */
export function orderBy<Row extends TimetableRow>(
  rows: readonly Row[],
  stats: Stats<Row>,
  descending = false,
): readonly Row[] {
  const member = new Set(rows),
    timed = stats.timed
      .map((value) => value.campaign)
      .filter((row) => member.has(row));
  return [
    ...(descending ? [...timed].reverse() : timed),
    ...rows.filter((row) => !stats.rank.has(row)).sort(byName),
  ];
}

/** A system version's place in one comparison, kept when another run of it is chosen for the board. */
export const rowKey = (row: TimetableRow) =>
  'attempts' in row ? `${row.folder}/${row.version}/${row.machine}` : row.id;

export const tableRowId = (row: TimetableRow) =>
  'attempts' in row ? row.campaign_id : row.id;

export const cellId = (row: TimetableRow, key: WorkflowKey) =>
  `cell-${tableRowId(row)}-${key}`;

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

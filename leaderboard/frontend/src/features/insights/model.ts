import {
  completion,
  opCounts,
  outcomeLabel,
  statusOf,
  STATUS,
  VERBS,
} from '../macrobench/domain';
import type { MacroRecord } from '../macrobench/types';
import { pick } from '../microbench/domain';
import type { MeasurementRow, MicroRecord, Timing } from '../microbench/types';
import { seconds } from '../../domain/format';

export type InsightRecord = MicroRecord | MacroRecord;
export interface BarEntry {
  readonly e: InsightRecord;
  readonly values: readonly Timing[];
  readonly missing?: string;
  readonly description?: string;
  readonly summary?: string;
  readonly fastest?: boolean;
}
export const isMacroRecord = (record: InsightRecord): record is MacroRecord =>
  'campaign_id' in record;
export function timingEntries(
  rows: readonly InsightRecord[],
  metric: string,
  row?: MeasurementRow,
): BarEntry[] {
  const timed = rows
    .map((e) => ({
      e,
      values: [isMacroRecord(e) ? completion(e, metric) : row!.value(e)],
      missing: isMacroRecord(e) ? outcomeLabel(e.attempts[metric]) : 'Failed',
    }))
    .sort((a, b) => (a.values[0] ?? Infinity) - (b.values[0] ?? Infinity));
  const successes = timed.filter((entry) => entry.values[0] !== null);
  return timed.map((entry) => ({
    ...entry,
    fastest:
      successes.length > 1 &&
      entry.values[0] !== null &&
      entry.values[0] === successes[0].values[0],
  }));
}
export function repeatEntries(
  timed: readonly BarEntry[],
  index: number,
): BarEntry[] {
  return timed
    .filter(
      (entry): entry is BarEntry & { e: MicroRecord } =>
        !isMacroRecord(entry.e),
    )
    .map(({ e }) => ({
      e,
      values: [e.result[index][0], pick(e.result[index], 'best')],
      missing: 'Failed',
    }));
}
export function callTimeEntries(
  rows: readonly MacroRecord[],
  metric: string,
): BarEntry[] {
  return rows.map((e) => {
    const counts =
      statusOf(e, metric) === 'verified' ? opCounts(e.attempts[metric]) : null;
    const values = counts?.EXEC
      ? [
          VERBS.reduce(
            (sum, verb) => sum + (counts[verb.toUpperCase()]?.ok_seconds ?? 0),
            0,
          ),
          counts.EXEC.ok_seconds,
        ]
      : [null, null];
    const missing =
      statusOf(e, metric) === 'verified'
        ? 'Not recorded'
        : outcomeLabel(e.attempts[metric]);
    return {
      e,
      values,
      missing,
      summary: values[0] === null ? missing : seconds(values[0]! + values[1]!),
    };
  });
}
export const OUTCOME_STATUSES = [
  'verified',
  'incomplete',
  'failed',
  'timed_out',
] as const;
export const outcomeStatusLabel = (
  status: (typeof OUTCOME_STATUSES)[number],
): string =>
  status === 'incomplete' ? 'Incomplete or unsupported' : STATUS[status].label;
export function outcomeEntries(
  rows: readonly MacroRecord[],
  keys: readonly string[],
): BarEntry[] {
  return rows.map((e) => {
    const values = OUTCOME_STATUSES.map(
      (status) => keys.filter((key) => statusOf(e, key) === status).length,
    );
    return {
      e,
      values,
      summary: `${values[0]} / ${keys.length}`,
      description: OUTCOME_STATUSES.map(
        (status, index) => `${outcomeStatusLabel(status)}: ${values[index]}`,
      ).join(', '),
    };
  });
}
export function insightLogTicks(maximum: number): readonly number[] {
  const ticks = [1];
  let decade = 1;
  while (ticks.at(-1)! < maximum * 1.02) {
    for (const step of [2, 5, 10]) {
      ticks.push(decade * step);
      if (ticks.at(-1)! >= maximum * 1.02) break;
    }
    decade *= 10;
  }
  const stride = Math.ceil((ticks.length - 1) / 4);
  return ticks.filter(
    (_, index) => !index || index === ticks.length - 1 || index % stride === 0,
  );
}

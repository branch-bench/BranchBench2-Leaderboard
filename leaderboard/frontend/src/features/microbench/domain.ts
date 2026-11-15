import { mean, min } from 'd3-array';
import { ranksBy } from '../../domain/rank';
import { SCORE_KEYS } from './types';
import type {
  MeasurementRow,
  MicroContext,
  MicroRecord,
  ScoredRecord,
  ScoreKey,
  ScoreResult,
  Suite,
  Timing,
  Tries,
  TryMode,
} from './types';

/** The suite's first rows are branching operations; the rows after them are reads and writes. */
const BRANCH_ROWS = 3;
export const branchRows = <T>(rows: readonly T[]) => rows.slice(0, BRANCH_ROWS);
export const dataRows = <T>(rows: readonly T[]) => rows.slice(BRANCH_ROWS);
export const isScoreKey = (value: string | undefined): value is ScoreKey =>
  SCORE_KEYS.some((key) => key === value);

export const SCORE_NAMES: Readonly<Record<ScoreKey, string>> = {
  branch: 'First query',
  data: 'Reads & writes',
  load: 'Load',
};
const OPERATION_NAMES: Readonly<Record<string, string>> = {
  time_to_first_query: 'Time to first query',
  branch_create: 'Branch create',
  branch_connect: 'Branch connect',
  read: 'Point read',
  range_read: 'Range read',
  insert: 'Insert',
  update: 'Point update',
  range_update: 'Range update',
};
export function pick(tries: Tries, mode: TryMode): Timing {
  return mode === 'first'
    ? tries[0]
    : tries[1] !== null && tries[2] !== null
      ? Math.min(tries[1], tries[2])
      : null;
}
export function measurementRows(
  suite: Suite,
  mode: TryMode,
): readonly MeasurementRow[] {
  const descriptions: Readonly<Record<string, string>> = {
    time_to_first_query:
      'Create a child branch, connect to it, and read one row. The timer spans all three steps: how soon can a new branch answer a query?',
    branch_create:
      'Create one child branch from the tip of the existing chain. This measures creation only, without connecting or querying.',
    branch_connect: `Connect to each existing branch in a chain of ${suite.chain_length}, cycling through them for the batch. No new branches are created.`,
    read: 'Look up one row by its primary key and return it.',
    range_read: `Read a consecutive range of ${suite.range_size} keys in one operation. The batch repeats that range read, not individual point reads.`,
    insert:
      'Generate and insert one new row with a unique primary key. Writes run on a dedicated child branch.',
    update:
      'Find one row by its primary key and update its values on a dedicated child branch.',
    range_update: `Update a consecutive range of ${suite.range_size} keys in one operation, on a dedicated child branch.`,
  };
  return [
    ...suite.rows.map((row, index): MeasurementRow => ({
      ...row,
      label: OPERATION_NAMES[row.op] ?? row.op,
      title: descriptions[row.op] ?? '',
      shift: 0.01,
      value: (record) => pick(record.result[index], mode),
    })),
    {
      op: 'load',
      label: 'Load',
      title:
        'Load the SQL dump into the newly provisioned database. This is measured once, before the workload trials.',
      shift: 0,
      value: (record) => record.load_time,
    },
    {
      op: 'provision',
      label: 'Provisioning',
      title:
        'Create the empty database or hosted service before loading data. Recorded separately and never included in the ranking.',
      shift: 0,
      value: (record) => record.provision_time,
    },
  ];
}
export function ratioOf(
  row: MeasurementRow,
  value: Timing,
  best: Timing,
): Timing {
  return value === null || best === null
    ? null
    : (value + row.shift) / (best + row.shift);
}
function scoresFor(
  rows: readonly MeasurementRow[],
  measured: readonly MicroRecord[],
  best: ReadonlyMap<MeasurementRow, Timing>,
): ScoreResult {
  const usable = rows.filter((row) => best.get(row) !== null);
  const dropped = rows.filter((row) => best.get(row) === null);
  const scored: ScoredRecord[] = [];
  const incomplete: {
    record: MicroRecord;
    missing: readonly MeasurementRow[];
  }[] = [];
  for (const record of usable.length ? measured : []) {
    const missing = usable.filter((row) => row.value(record) === null);
    if (missing.length) {
      incomplete.push({ record, missing });
      continue;
    }
    const logs = usable.map((row) =>
      Math.log(ratioOf(row, row.value(record), best.get(row) ?? null)!),
    );
    scored.push({
      record,
      score: Math.exp(mean(logs)!),
    });
  }
  return {
    usable,
    dropped,
    scored: scored.sort((a, b) => a.score - b.score),
    incomplete,
  };
}
export function microContext(
  suite: Suite,
  mode: TryMode,
  ticked: ReadonlySet<string>,
  measured: readonly MicroRecord[],
): MicroContext {
  const rows = measurementRows(suite, mode);
  const operations = rows.slice(0, suite.rows.length);
  const views = {
    branch: branchRows(operations),
    data: dataRows(operations),
    load: rows.slice(suite.rows.length),
  };
  const counted = {
    branch: views.branch.slice(0, 1),
    data: views.data.filter((row) => ticked.has(row.op)),
    load: views.load.slice(0, 1),
  };
  const best = new Map(
    rows.map((row) => [row, min(measured, row.value) ?? null] as const),
  );
  const scores = {
    branch: scoresFor(counted.branch, measured, best),
    data: scoresFor(counted.data, measured, best),
    load: scoresFor(counted.load, measured, best),
  };
  const rank = (result: ScoreResult) =>
    ranksBy(
      result.scored,
      (hit) => hit.score,
      (hit) => hit.record,
    );
  return {
    measured,
    rows,
    views,
    counted,
    best,
    scores,
    ranks: {
      branch: rank(scores.branch),
      data: rank(scores.data),
      load: rank(scores.load),
    },
  };
}
export function missingText(result: ScoreResult, record: MicroRecord): string {
  const hit = result.incomplete.find((item) => item.record === record);
  return hit
    ? `missing ${hit.missing.map((row) => row.label).join(', ')}`
    : result.usable.length
      ? 'not scored'
      : 'no measurements';
}
/** Why a score leaves out a workload or a system, one sentence each. */
export function scoreNotes(
  context: MicroContext,
  name: (record: MicroRecord) => string,
): string[] {
  return SCORE_KEYS.flatMap((key) => [
    ...(context.scores[key].dropped.length
      ? [
          `${SCORE_NAMES[key]}: no measurements for ${context.scores[key].dropped.map((row) => row.label).join(', ')}.`,
        ]
      : []),
    ...context.scores[key].incomplete.map(
      (hit) =>
        `${name(hit.record)} has no ${SCORE_NAMES[key]} score: missing ${hit.missing.map((row) => row.label).join(', ')}.`,
    ),
  ]);
}
export function scoreName(key: ScoreKey, context: MicroContext): string {
  return key === 'data' &&
    context.counted.data.length < context.views.data.length
    ? `${SCORE_NAMES.data} (${context.counted.data.length} of ${context.views.data.length})`
    : SCORE_NAMES[key];
}
export function logTicks(maximum: number): readonly number[] {
  const steps = [
    1, 1.1, 1.2, 1.5, 2, 3, 5, 10, 20, 30, 50, 100, 200, 300, 500, 1000,
  ];
  const top = steps.find((tick) => tick >= maximum * 1.02) ?? maximum * 1.02;
  const within = steps.filter((tick) => tick <= top);
  const mantissa = (tick: number) =>
    Number((tick / 10 ** Math.floor(Math.log10(tick))).toFixed(3));
  return [[1, 1.1, 1.2, 1.5, 2, 3, 5], [1, 2, 5], [1, 5], [1]]
    .map((keep) =>
      within.filter((tick) => tick === top || keep.includes(mantissa(tick))),
    )
    .find((ticks) => ticks.length <= 6)!;
}

/** The ticks of a logarithmic axis that lie at least `gap` apart in natural-log units. ×1 and the last tick always stay. */
export function spacedTicks(ticks: readonly number[], gap: number): number[] {
  const kept = ticks.filter(
    (tick, index) => tick === 1 || index === ticks.length - 1,
  );
  for (const tick of ticks)
    if (kept.every((other) => Math.abs(Math.log(tick / other)) >= gap))
      kept.push(tick);
  return kept.sort((a, b) => a - b);
}

import { fixed } from '../../domain/format';
import { hostKey } from '../../domain/host';
import { orderBy, type Stats } from './board';
import {
  evidenceWorkerTime,
  macroEngineCommit,
  scenarioDataWorkerSec,
  timetableSeconds,
  timetableStatus,
} from './domain';
import type { TimetableRow, VerbPoint, VerbRecord, WorkflowKey } from './types';

export interface Figure5Scenario {
  readonly key: WorkflowKey;
  readonly label: string;
}

export interface Figure5Group {
  readonly id: 'branch-intensive' | 'data-intensive';
  readonly label: string;
  readonly scenarios: readonly Figure5Scenario[];
}

export const FIGURE5_GROUPS: readonly Figure5Group[] = [
  {
    id: 'branch-intensive',
    label: 'Branch Intensive',
    scenarios: [
      { key: 'context_mgmt', label: 'S2 context mgmt' },
      { key: 'multi_agent', label: 'S3 multi-agent' },
      { key: 'dev_agent', label: 'S4 dev agent' },
    ],
  },
  {
    id: 'data-intensive',
    label: 'Data Intensive',
    scenarios: [
      { key: 'rl_env', label: 'S1 RL env' },
      { key: 'ops_agent', label: 'S5 ops agent' },
      { key: 'data_agent', label: 'S6 data agent' },
    ],
  },
];

export const FIGURE5_SCENARIOS: readonly Figure5Scenario[] =
  FIGURE5_GROUPS.flatMap((group) => group.scenarios);

export const FIGURE5_ROWS = [
  { key: 'branch_sec', label: 'branch ops (worker-sec)', unit: 'worker-sec' },
  { key: 'data_sec', label: 'data ops (worker-sec)', unit: 'worker-sec' },
  { key: 'elapsed_sec', label: 'elapsed (wall-clock s)', unit: 's' },
] as const;

export type Figure5Row = (typeof FIGURE5_ROWS)[number];
export type Figure5Metric = Figure5Row['key'];

export type Figure5Cell =
  | { readonly kind: 'value'; readonly value: number }
  | { readonly kind: 'unrecorded' }
  | {
      readonly kind: 'failed';
      readonly label: string;
      readonly reason?: string;
    }
  | { readonly kind: 'missing' };

export interface Figure5Panel {
  readonly metric: Figure5Metric;
  readonly scenario: Figure5Scenario;
  readonly cells: readonly Figure5Cell[];
  readonly axisMax: number | null;
  readonly ticks: readonly number[];
}

export interface OrderedFigure5Systems<Row extends TimetableRow> {
  readonly mode: 'branch_live' | 'elapsed';
  readonly rows: readonly Row[];
  readonly liveMs: ReadonlyMap<Row, number | null>;
}

function medianOf(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function pointMedianSeconds(point: VerbPoint): number | null {
  if (point.status !== 'ok') return null;
  const p50 = point.latency?.p50;
  if (typeof p50 === 'number' && Number.isFinite(p50) && p50 >= 0) return p50;
  const samples = (point.reps ?? [])
    .filter(
      (rep) =>
        (rep.status === undefined || rep.status === 'OK') &&
        typeof rep.latency === 'number' &&
        Number.isFinite(rep.latency) &&
        rep.latency >= 0,
    )
    .map((rep) => rep.latency!);
  return medianOf(samples);
}

/**
 * Median branch:live=1 latency (ms) at W = 1 from a compatible Microbenchmark record matching
 * system, version, native_only, hostKey, machine, execution_profile, and engine_commit.
 */
export function branchLiveMedianMs(
  row: TimetableRow,
  verbs: readonly VerbRecord[],
): number | null {
  if (!('attempts' in row)) return null;
  const engineCommit = macroEngineCommit(row);
  if (!engineCommit) return null;
  const rowHost = hostKey(row);
  const matching = verbs
    .filter(
      (record) =>
        record.system === row.system &&
        record.version === row.version &&
        record.scale === 1 &&
        record.native_only === row.native_only &&
        record.machine === row.machine &&
        record.execution_profile === row.execution_profile &&
        record.engine_commit === engineCommit &&
        hostKey(record) === rowHost,
    )
    .sort((a, b) => (b.started ?? b.date).localeCompare(a.started ?? a.date));
  for (const record of matching) {
    const point = record.points.find((entry) => entry.id === 'branch:live=1');
    if (!point) continue;
    const sec = pointMedianSeconds(point);
    if (sec !== null) return sec * 1000;
  }
  return null;
}

/**
 * Orders systems by median branch:live=1 latency (W = 1, matching cohort and engine commit)
 * when matching Microbenchmark records exist, sorting systems without branch:live=1 last.
 * Falls back to elapsed time in the selected scenario otherwise.
 */
export function orderFigure5Systems<Row extends TimetableRow>(
  rows: readonly Row[],
  verbs: readonly VerbRecord[],
  selectedStats: Stats<Row>,
): OrderedFigure5Systems<Row> {
  const fallback = orderBy(rows, selectedStats, false);
  const fallbackIndex = new Map(fallback.map((row, index) => [row, index]));
  const liveMs = new Map<Row, number | null>(
    rows.map((row) => [row, branchLiveMedianMs(row, verbs)]),
  );
  const hasMicro = [...liveMs.values()].some((value) => value !== null);
  if (!hasMicro) return { mode: 'elapsed', rows: fallback, liveMs };
  const ordered = [...rows].sort((a, b) => {
    const aMs = liveMs.get(a) ?? null;
    const bMs = liveMs.get(b) ?? null;
    if (aMs !== null && bMs !== null) {
      if (aMs !== bMs) return aMs - bMs;
    } else if (aMs !== null) {
      return -1;
    } else if (bMs !== null) {
      return 1;
    }
    return (fallbackIndex.get(a) ?? 0) - (fallbackIndex.get(b) ?? 0);
  });
  return { mode: 'branch_live', rows: ordered, liveMs };
}

export function figure5Cell(
  row: TimetableRow,
  scenario: WorkflowKey,
  metric: Figure5Metric,
): Figure5Cell {
  const elapsed = timetableSeconds(row, scenario);
  if (elapsed === null) {
    const status = timetableStatus(row, scenario);
    if (!status) return { kind: 'missing' };
    return { kind: 'failed', label: status.label, reason: status.reason };
  }
  if (metric === 'elapsed_sec') return { kind: 'value', value: elapsed };
  const evidence =
    'attempts' in row
      ? row.attempts[scenario]?.evidence
      : row.runs.get(scenario)?.evidence;
  const worker = evidenceWorkerTime(evidence);
  if (!worker) return { kind: 'unrecorded' };
  if (metric === 'branch_sec')
    return { kind: 'value', value: worker.branch_sec };
  const dataSec = scenarioDataWorkerSec(worker, scenario);
  return dataSec === null
    ? { kind: 'unrecorded' }
    : { kind: 'value', value: dataSec };
}

/** Rounds an upper bound to a clean linear axis maximum (starting at 0). */
export function niceAxisMax(maxValue: number): number {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return 1;
  const exponent = Math.floor(Math.log10(maxValue));
  const magnitude = 10 ** exponent;
  const normalized = maxValue / magnitude;
  const step =
    normalized <= 1
      ? 1
      : normalized <= 1.2
        ? 1.2
        : normalized <= 1.5
          ? 1.5
          : normalized <= 2
            ? 2
            : normalized <= 2.5
              ? 2.5
              : normalized <= 3
                ? 3
                : normalized <= 4
                  ? 4
                  : normalized <= 5
                    ? 5
                    : normalized <= 6
                      ? 6
                      : normalized <= 8
                        ? 8
                        : 10;
  return step * magnitude;
}

export function formatAxisTick(value: number): string {
  if (value === 0) return '0';
  if (value >= 10000) {
    const k = value / 1000;
    return `${Number.isInteger(k) ? k : Number(k.toFixed(1))}k`;
  }
  if (value >= 10) return Math.round(value).toLocaleString('en-US');
  if (value >= 1) return String(Number(value.toFixed(1)));
  return String(Number(value.toFixed(2)));
}

export function formatLiveMs(ms: number): string {
  if (ms >= 100) return `${Math.round(ms)} ms`;
  if (ms >= 10) return `${Number(ms.toFixed(1))} ms`;
  return `${fixed(ms)} ms`;
}

/** What one bar says below the system and scenario: its value, or why it has none. */
export function figure5CellText(cell: Figure5Cell, metric: Figure5Row): string {
  switch (cell.kind) {
    case 'value':
      return `${metric.label}: ${fixed(cell.value)} ${metric.unit}`;
    case 'failed':
      return `✗ ${cell.label}.${cell.reason ? ` ${cell.reason}` : ''}`;
    case 'unrecorded':
      return `${metric.label}: Not recorded in summary`;
    case 'missing':
      return 'Not recorded';
    default: {
      const exhaustive: never = cell;
      return exhaustive;
    }
  }
}

/** The accessible name of one bar: the system and scenario, then the same statement as the tooltip. */
export function figure5CellLabel(
  cell: Figure5Cell,
  subject: string,
  metric: Figure5Row,
): string {
  switch (cell.kind) {
    case 'value':
    case 'unrecorded':
      return `${subject}, ${figure5CellText(cell, metric)}`;
    case 'failed':
      return `${subject}: unsuccessful (${cell.label})`;
    case 'missing':
      return `${subject}: Not recorded`;
    default: {
      const exhaustive: never = cell;
      return exhaustive;
    }
  }
}

/** Builds the 18 independent (metric, scenario) panels for the performance breakdown chart. */
export function figure5Panels(
  rows: readonly TimetableRow[],
): readonly Figure5Panel[] {
  const panels: Figure5Panel[] = [];
  for (const metricRow of FIGURE5_ROWS) {
    for (const scenario of FIGURE5_SCENARIOS) {
      const cells = rows.map((row) =>
        figure5Cell(row, scenario.key, metricRow.key),
      );
      const values = cells
        .filter(
          (cell): cell is Extract<Figure5Cell, { kind: 'value' }> =>
            cell.kind === 'value',
        )
        .map((cell) => cell.value);
      const axisMax = values.length ? niceAxisMax(Math.max(...values)) : null;
      const ticks = axisMax !== null ? [0, axisMax / 2, axisMax] : [];
      panels.push({
        metric: metricRow.key,
        scenario,
        cells,
        axisMax,
        ticks,
      });
    }
  }
  return panels;
}

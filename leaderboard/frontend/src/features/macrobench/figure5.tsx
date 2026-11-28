import { clsx } from 'clsx';
import type { CSSProperties } from 'react';
import { ScrollRegion } from '../../components/scroll-region';
import { useTip } from '../../components/tip';
import { fixed } from '../../domain/format';
import { hostKey } from '../../domain/host';
import { orderBy, tableRowId, type Stats } from './board';
import {
  evidenceWorkerTime,
  macroEngineCommit,
  scenarioDataWorkerSec,
  SPINE_IN_DATA,
  timetableSeconds,
  timetableStatus,
} from './domain';
import { useCatalog } from './hooks';
import type { TimetableRow, VerbPoint, VerbRecord, WorkflowKey } from './types';

export { SPINE_IN_DATA };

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

export type Figure5Metric = (typeof FIGURE5_ROWS)[number]['key'];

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
 * system, native_only, hostKey, machine, execution_profile, and engine_commit.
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

function formatLiveMs(ms: number): string {
  if (ms >= 100) return `${Math.round(ms)} ms`;
  if (ms >= 10) return `${Number(ms.toFixed(1))} ms`;
  return `${Number(ms.toFixed(2))} ms`;
}

/** Builds the 18 independent (metric, scenario) panels for Paper Figure 5. */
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

/**
 * Paper Figure 5: End-to-end performance breakdown across Branch Intensive (S2, S3, S4)
 * and Data Intensive (S1, S5, S6) scenarios. Three rows (branch ops worker-sec, data ops
 * worker-sec, elapsed wall-clock s), each panel on its own zero-based linear horizontal axis.
 */
export function Figure5Chart<Row extends TimetableRow>({
  rows,
  shown,
  stats,
  sorted,
  verbs,
  hover,
  pin,
  onHover,
  onPin,
}: {
  rows: readonly Row[];
  shown: ReadonlySet<Row>;
  stats: Readonly<Record<WorkflowKey, Stats<Row>>>;
  sorted: WorkflowKey;
  verbs: readonly VerbRecord[];
  hover: string | null;
  pin: string | null;
  onHover: (id: string | null) => void;
  onPin: (id: string | null) => void;
}) {
  const tip = useTip();
  const { workflow } = useCatalog();
  const ordering = orderFigure5Systems(rows, verbs, stats[sorted]);
  const ordered = ordering.rows;
  const panels = figure5Panels(ordered);
  const panelByKey = new Map(
    panels.map((panel) => [`${panel.metric}:${panel.scenario.key}`, panel]),
  );
  const activeId = hover ?? pin;
  const togglePin = (id: string) => onPin(pin === id ? null : id);
  const orderSummary =
    ordering.mode === 'branch_live'
      ? 'Ordered by single-branch creation latency (Figure 3a, W = 1).'
      : `Ordered by elapsed time in ${workflow(sorted).name}.`;

  return (
    <section
      className="fig5"
      id="figure-5"
      aria-labelledby="fig5-title"
      onPointerLeave={() => onHover(null)}
    >
      <div className="fig5-top">
        <div>
          <h2 id="fig5-title">End-to-end performance breakdown (Figure 5)</h2>
          <p className="fig5-sub">{orderSummary}</p>
        </div>
      </div>
      <ScrollRegion label="Figure 5 horizontal bar chart grid">
        <div className="fig5-grid" role="group" aria-labelledby="fig5-title">
          <div className="fig5-corner fig5-corner-span" aria-hidden="true" />
          <div className="fig5-group-head fig5-group-branch">
            {FIGURE5_GROUPS[0]!.label}
          </div>
          <div className="fig5-spacer" aria-hidden="true" />
          <div className="fig5-group-head fig5-group-data">
            {FIGURE5_GROUPS[1]!.label}
          </div>

          <div className="fig5-col-corner">Metric</div>
          <div className="fig5-col-corner">System</div>
          {FIGURE5_GROUPS[0]!.scenarios.map((scenario) => (
            <div
              key={scenario.key}
              className={clsx(
                'fig5-col-head',
                scenario.key === sorted && 'is-sorted',
              )}
            >
              {scenario.label}
            </div>
          ))}
          <div className="fig5-spacer" aria-hidden="true" />
          {FIGURE5_GROUPS[1]!.scenarios.map((scenario) => (
            <div
              key={scenario.key}
              className={clsx(
                'fig5-col-head',
                scenario.key === sorted && 'is-sorted',
              )}
            >
              {scenario.label}
            </div>
          ))}

          {FIGURE5_ROWS.map((metricRow) => (
            <div
              key={metricRow.key}
              className="fig5-band"
              data-metric={metricRow.key}
            >
              <div className="fig5-metric-head">
                <span className="fig5-metric-label">{metricRow.label}</span>
              </div>
              <div className="fig5-sys-col">
                <ul className="fig5-systems">
                  {ordered.map((row) => {
                    const id = tableRowId(row);
                    const ms = ordering.liveMs.get(row) ?? null;
                    return (
                      <li
                        key={id}
                        className={clsx(
                          'fig5-sys-item',
                          activeId === id && 'hl',
                          !shown.has(row) && 'out',
                        )}
                      >
                        <button
                          type="button"
                          className="fig5-sys-btn"
                          aria-label={
                            ordering.mode === 'branch_live' && ms !== null
                              ? `Highlight ${row.system} (${formatLiveMs(ms)}) in ${metricRow.label}`
                              : `Highlight ${row.system} in ${metricRow.label}`
                          }
                          aria-pressed={pin === id}
                          onPointerEnter={() => onHover(id)}
                          onFocus={() => onHover(id)}
                          onBlur={() => onHover(null)}
                          onClick={() => togglePin(id)}
                        >
                          <span className="fig5-sys-name">{row.system}</span>
                          {ordering.mode === 'branch_live' && (
                            <span className="fig5-sys-ms">
                              {ms !== null ? formatLiveMs(ms) : '—'}
                            </span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
              {FIGURE5_GROUPS.map((group, groupIndex) => (
                <div key={group.id} className="fig5-group-cells">
                  {groupIndex > 0 && (
                    <div className="fig5-spacer" aria-hidden="true" />
                  )}
                  {group.scenarios.map((scenario) => {
                    const panel = panelByKey.get(
                      `${metricRow.key}:${scenario.key}`,
                    )!;
                    const panelAllUnrecorded =
                      panel.cells.some((cell) => cell.kind === 'unrecorded') &&
                      panel.cells.every((cell) => cell.kind !== 'value');
                    return (
                      <div
                        key={scenario.key}
                        className={clsx(
                          'fig5-panel',
                          scenario.key === sorted && 'is-sorted',
                        )}
                        data-panel={`${metricRow.key}:${scenario.key}`}
                      >
                        <div className="fig5-bars">
                          {ordered.map((row, index) => {
                            const id = tableRowId(row);
                            const cell = panel.cells[index]!;
                            const rowLabel =
                              cell.kind === 'value'
                                ? `${row.system}, ${scenario.label}, ${metricRow.label}: ${fixed(cell.value)} ${metricRow.unit}`
                                : cell.kind === 'failed'
                                  ? `${row.system}, ${scenario.label}: unsuccessful (${cell.label})`
                                  : cell.kind === 'unrecorded'
                                    ? `${row.system}, ${scenario.label}, ${metricRow.label}: Not recorded in summary`
                                    : `${row.system}, ${scenario.label}: Not recorded`;
                            const help = tip.target(() => (
                              <>
                                <b>
                                  {row.system}, {scenario.label}
                                </b>
                                {cell.kind === 'value'
                                  ? `${metricRow.label}: ${fixed(cell.value)} ${metricRow.unit}`
                                  : cell.kind === 'failed'
                                    ? `✗ ${cell.label}.${cell.reason ? ` ${cell.reason}` : ''}`
                                    : cell.kind === 'unrecorded'
                                      ? `${metricRow.label}: Not recorded in summary`
                                      : 'Not recorded'}
                              </>
                            ));
                            return (
                              <div
                                key={id}
                                role="button"
                                tabIndex={0}
                                aria-label={rowLabel}
                                aria-pressed={pin === id}
                                className={clsx(
                                  'fig5-bar-row',
                                  activeId === id && 'hl',
                                  !shown.has(row) && 'out',
                                )}
                                onClick={() => togglePin(id)}
                                {...help}
                                onPointerEnter={(event) => {
                                  onHover(id);
                                  help.onPointerEnter(event);
                                }}
                                onFocus={(event) => {
                                  onHover(id);
                                  help.onFocus(event);
                                }}
                                onBlur={() => {
                                  onHover(null);
                                  help.onBlur();
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === 'Escape') {
                                    tip.hide();
                                  } else if (
                                    event.key === 'Enter' ||
                                    event.key === ' '
                                  ) {
                                    event.preventDefault();
                                    togglePin(id);
                                  }
                                }}
                              >
                                {cell.kind === 'value' &&
                                panel.axisMax !== null ? (
                                  <span
                                    className="fig5-bar-track"
                                    aria-hidden="true"
                                  >
                                    <span
                                      className={`fig5-bar-fill fig5-fill-${metricRow.key}`}
                                      style={
                                        {
                                          '--w': `${Math.min(100, (cell.value / panel.axisMax) * 100).toFixed(2)}%`,
                                        } as CSSProperties
                                      }
                                    />
                                  </span>
                                ) : cell.kind === 'failed' ? (
                                  <span
                                    className="fig5-fail"
                                    aria-hidden="true"
                                  >
                                    ✗
                                  </span>
                                ) : cell.kind === 'unrecorded' ? (
                                  panelAllUnrecorded ? (
                                    <span
                                      className="fig5-missing"
                                      aria-hidden="true"
                                    >
                                      —
                                    </span>
                                  ) : (
                                    <span
                                      className="fig5-unrecorded"
                                      aria-hidden="true"
                                    >
                                      Not recorded in summary
                                    </span>
                                  )
                                ) : (
                                  <span
                                    className="fig5-missing"
                                    aria-hidden="true"
                                  >
                                    —
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        {panelAllUnrecorded ? (
                          <p className="fig5-panel-unrecorded">
                            Not recorded in summary
                          </p>
                        ) : (
                          <div className="fig5-axis" aria-hidden="true">
                            {panel.ticks.map((tick, index) => (
                              <span
                                key={index}
                                className="fig5-tick"
                                style={{
                                  left: `${panel.axisMax ? (tick / panel.axisMax) * 100 : 0}%`,
                                }}
                              >
                                {formatAxisTick(tick)}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ))}
        </div>
      </ScrollRegion>
      <div className="key">
        <p>
          <span
            className="fig5-swatch fig5-fill-branch_sec"
            aria-hidden="true"
          />
          branch ops (worker-sec)
        </p>
        <p>
          <span className="fig5-swatch fig5-fill-data_sec" aria-hidden="true" />
          data ops (worker-sec)
        </p>
        <p>
          <span
            className="fig5-swatch fig5-fill-elapsed_sec"
            aria-hidden="true"
          />
          elapsed (wall-clock s)
        </p>
        <p>
          <span className="fig5-fail" aria-hidden="true">
            ✗
          </span>
          Failed, unsupported, or timed out (no bar)
        </p>
        <p>
          Independent zero-based linear axes. S5 data ops include spine traffic.
          S3, S4, and S6 exclude spine traffic.
        </p>
      </div>
    </section>
  );
}

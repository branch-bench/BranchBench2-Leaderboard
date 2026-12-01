import { clsx } from 'clsx';
import { Fragment, type CSSProperties } from 'react';
import { ScrollRegion } from '../../components/scroll-region';
import { useTip } from '../../components/tip';
import { systemLabel } from '../../domain/format';
import { tableRowId, type Stats } from './board';
import {
  FIGURE5_GROUPS,
  FIGURE5_ROWS,
  figure5CellLabel,
  figure5CellText,
  figure5Panels,
  formatAxisTick,
  formatLiveMs,
  orderFigure5Systems,
  type Figure5Cell,
  type Figure5Panel,
  type Figure5Row,
} from './figure5-model';
import { useCatalog } from './hooks';
import type { TimetableRow, VerbRecord, WorkflowKey } from './types';

const DASH = (
  <span className="fig5-missing" aria-hidden="true">
    —
  </span>
);

/** What stands in a bar row: the bar on the panel's axis, or the mark of a cell without a value. */
function BarMark({
  cell,
  panel,
  allUnrecorded,
}: {
  cell: Figure5Cell;
  panel: Figure5Panel;
  /** No row of the panel has a value, so one note under the panel replaces the note in each row. */
  allUnrecorded: boolean;
}) {
  switch (cell.kind) {
    case 'value':
      return panel.axisMax === null ? (
        DASH
      ) : (
        <span className="fig5-bar-track" aria-hidden="true">
          <span
            className={`fig5-bar-fill fig5-fill-${panel.metric}`}
            style={
              {
                '--w': `${Math.min(100, (cell.value / panel.axisMax) * 100).toFixed(2)}%`,
              } as CSSProperties
            }
          />
        </span>
      );
    case 'failed':
      return (
        <span className="fig5-fail" aria-hidden="true">
          ✗
        </span>
      );
    case 'unrecorded':
      return allUnrecorded ? (
        DASH
      ) : (
        <span className="fig5-unrecorded" aria-hidden="true">
          Not recorded in summary
        </span>
      );
    case 'missing':
      return DASH;
    default: {
      const exhaustive: never = cell;
      return exhaustive;
    }
  }
}

/** One system's row of a panel. Pointing at it or focusing it highlights the system in every panel. */
function BarRow({
  cell,
  panel,
  metric,
  system,
  allUnrecorded,
  highlighted,
  dimmed,
  pinned,
  onHover,
  onTogglePin,
}: {
  cell: Figure5Cell;
  panel: Figure5Panel;
  metric: Figure5Row;
  system: string;
  allUnrecorded: boolean;
  highlighted: boolean;
  /** The search does not show this system. */
  dimmed: boolean;
  pinned: boolean;
  onHover: (inside: boolean) => void;
  onTogglePin: () => void;
}) {
  const tip = useTip(),
    subject = `${system}, ${panel.scenario.label}`;
  const help = tip.target(() => (
    <>
      <b>{subject}</b>
      {figure5CellText(cell, metric)}
    </>
  ));
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={figure5CellLabel(cell, subject, metric)}
      aria-pressed={pinned}
      className={clsx('fig5-bar-row', highlighted && 'hl', dimmed && 'out')}
      onClick={onTogglePin}
      {...help}
      onPointerEnter={(event) => {
        onHover(true);
        help.onPointerEnter(event);
      }}
      onFocus={(event) => {
        onHover(true);
        help.onFocus(event);
      }}
      onBlur={() => {
        onHover(false);
        help.onBlur();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          tip.hide();
        } else if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onTogglePin();
        }
      }}
    >
      <BarMark cell={cell} panel={panel} allUnrecorded={allUnrecorded} />
    </div>
  );
}

/**
 * End-to-end performance breakdown across Branch Intensive (S2, S3, S4)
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
      ? 'Worker-sec = sum of op latencies across concurrent workers. Ordered by W = 1 branch latency (ms).'
      : `Worker-sec = sum of op latencies across concurrent workers. Ordered by ${workflow(sorted).name} elapsed time.`;

  return (
    <section
      className="fig5"
      id="figure-5"
      aria-labelledby="fig5-title"
      onPointerLeave={() => onHover(null)}
    >
      <div className="fig5-top">
        <div>
          <h2 id="fig5-title">End-to-end performance breakdown</h2>
          <p className="fig5-sub">{orderSummary}</p>
        </div>
      </div>
      <ScrollRegion label="End-to-end performance breakdown bar chart grid">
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
          {FIGURE5_GROUPS.map((group, groupIndex) => (
            <Fragment key={group.id}>
              {groupIndex > 0 && (
                <div className="fig5-spacer" aria-hidden="true" />
              )}
              {group.scenarios.map((scenario) => (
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
            </Fragment>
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
                          aria-pressed={pin === id}
                          onPointerEnter={() => onHover(id)}
                          onFocus={() => onHover(id)}
                          onBlur={() => onHover(null)}
                          onClick={() => togglePin(id)}
                        >
                          <span className="sr-only">Highlight </span>
                          <span className="fig5-sys-name">
                            {systemLabel(row, ordered)}
                          </span>
                          {ordering.mode === 'branch_live' && (
                            <span
                              className="fig5-sys-ms"
                              aria-hidden={ms === null || undefined}
                            >
                              {ms !== null ? ` ${formatLiveMs(ms)}` : '—'}
                            </span>
                          )}
                          <span className="sr-only"> in {metricRow.label}</span>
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
                    const allUnrecorded =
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
                            return (
                              <BarRow
                                key={id}
                                cell={panel.cells[index]!}
                                panel={panel}
                                metric={metricRow}
                                system={systemLabel(row, ordered)}
                                allUnrecorded={allUnrecorded}
                                highlighted={activeId === id}
                                dimmed={!shown.has(row)}
                                pinned={pin === id}
                                onHover={(inside) =>
                                  onHover(inside ? id : null)
                                }
                                onTogglePin={() => togglePin(id)}
                              />
                            );
                          })}
                        </div>
                        {allUnrecorded ? (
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
          Independent linear axes per panel. S5 data ops include main-branch
          (spine) load; S3, S4, and S6 exclude it.
        </p>
      </div>
    </section>
  );
}

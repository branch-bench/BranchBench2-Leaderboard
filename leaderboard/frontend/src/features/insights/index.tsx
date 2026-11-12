import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { useApp } from '../../app/context';
import { boardHash } from '../../app/routes';
import type { SuiteName } from '../../app/state';
import { matrixMatches, type MatrixColumn } from '../../components/matrix';
import { Select } from '../../components/ui';
import { plural, PROFILE_LABELS, seconds, slug } from '../../domain/format';
import { getMacroGroups } from '../macrobench/model';
import { getWorkflowKeys } from '../macrobench/model';
import { workflow } from '../macrobench/definitions';
import { completion } from '../macrobench/domain';
import { openMacroDetails } from '../macrobench/evidence';
import type { MacroGroup, MacroRecord } from '../macrobench/types';
import {
  getMicroGroups,
  openMicroDetails,
  type MicroGroup,
} from '../microbench';
import { measurementRows } from '../microbench/domain';
import type { MicroRecord } from '../microbench/types';
import {
  callTimeEntries,
  insightLogTicks,
  isMacroRecord,
  outcomeEntries,
  OUTCOME_STATUSES,
  outcomeStatusLabel,
  repeatEntries,
  timingEntries,
  type BarEntry,
  type InsightRecord,
} from './model';

type InsightGroup =
  | {
      readonly kind: 'micro';
      readonly key: string;
      readonly label: string;
      readonly rows: readonly MicroRecord[];
      readonly original: MicroGroup;
    }
  | {
      readonly kind: 'macro';
      readonly key: string;
      readonly label: string;
      readonly rows: readonly MacroRecord[];
      readonly original: MacroGroup;
    };
type Series = readonly (readonly [string, string])[];
type Open = (
  record: InsightRecord,
  opener: HTMLElement | SVGElement,
  metric?: string,
) => void;
const nameFor = (record: InsightRecord, records: readonly MicroRecord[]) =>
  isMacroRecord(record) ||
  records.filter((item) => item.system === record.system).length < 2
    ? record.system
    : `${record.system} (${record.machine})`;
function Bars({
  entries,
  kind,
  series = [['Time', 'insight-primary']],
  stacked = false,
  count,
  onOpen,
  metric,
  names,
}: {
  entries: readonly BarEntry[];
  kind: string;
  series?: Series;
  stacked?: boolean;
  count?: number;
  onOpen: Open;
  metric?: string;
  names: readonly MicroRecord[];
}) {
  const maximum =
    count ??
    Math.max(
      0,
      ...entries.map((entry) =>
        stacked
          ? entry.values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
          : Math.max(
              0,
              ...entry.values.filter(
                (value): value is number => value !== null,
              ),
            ),
      ),
    );
  const format = (value: number) =>
    count === undefined ? seconds(value) : String(value);
  return (
    <>
      {series.length > 1 && (
        <div className="insight-legend">
          {series.map(([name, className]) => (
            <span key={name}>
              <span
                className={`insight-swatch ${className}`}
                aria-hidden="true"
              />
              <span>{name}</span>
            </span>
          ))}
        </div>
      )}
      <div className="insight-axis" aria-hidden="true">
        <span>System</span>
        <span className="insight-range">
          <span>0</span>
          <span>{format(maximum)}</span>
        </span>
        <span className="insight-unit">
          {count !== undefined
            ? 'Correct'
            : stacked
              ? 'Total seconds'
              : 'Seconds'}
        </span>
      </div>
      <div className="insight-bar-list">
        {entries.map((entry) => {
          const description =
            entry.description ??
            series
              .map(
                ([name], index) =>
                  `${name}: ${entry.values[index] === null ? (entry.missing ?? 'Not recorded') : format(entry.values[index]!)}`,
              )
              .join(', ');
          return (
            <button
              type="button"
              className="insight-row"
              key={entry.e.source}
              id={slug(
                'insight',
                isMacroRecord(entry.e) ? 'macro' : 'micro',
                kind,
                isMacroRecord(entry.e)
                  ? entry.e.campaign_id
                  : (entry.e.run_id ?? entry.e.source),
                entry.e.system,
                entry.e.machine,
              )}
              data-system={entry.e.system}
              data-value0={entry.values[0] ?? ''}
              data-value1={entry.values[1] ?? ''}
              data-value2={entry.values[2] ?? ''}
              data-value3={entry.values[3] ?? ''}
              title={`${nameFor(entry.e, names)} · ${description}`}
              aria-label={`${nameFor(entry.e, names)}: ${description}. Open result evidence.`}
              aria-haspopup="dialog"
              onClick={(event) => onOpen(entry.e, event.currentTarget, metric)}
            >
              <span className="insight-system">{nameFor(entry.e, names)}</span>
              <span className={stacked ? 'insight-stack' : 'insight-lanes'}>
                {entry.values.map((value, index) => {
                  const width = `${maximum && value !== null ? (value / maximum) * 100 : 0}%`;
                  return (
                    <span
                      className={`insight-lane ${series[index][1]}`}
                      aria-hidden="true"
                      key={index}
                      style={stacked ? { width } : undefined}
                    >
                      <span
                        className="insight-fill"
                        style={{ width: stacked ? '100%' : width }}
                      />
                    </span>
                  );
                })}
              </span>
              <span className="insight-values">
                {entry.summary ? (
                  <span>{entry.summary}</span>
                ) : (
                  entry.values.map((value, index) => (
                    <span
                      key={index}
                      className={value === null ? 'insight-missing' : ''}
                    >
                      {value === null
                        ? (entry.missing ?? 'Not recorded')
                        : format(value)}
                    </span>
                  ))
                )}
                {entry.fastest && <small>Fastest</small>}
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}
function Scatter({
  group,
  onOpen,
  names,
}: {
  group: Extract<InsightGroup, { kind: 'micro' }>;
  onOpen: Open;
  names: readonly MicroRecord[];
}) {
  const ref = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(600),
    [readout, setReadout] = useState(
      'Hover or focus a point for exact values. Select it to open evidence.',
    );
  useEffect(() => {
    const element = ref.current!;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth)
        setWidth(Math.max(260, Math.min(900, element.clientWidth)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const allowed = new Set(group.rows),
    branch = new Map(
      group.original.ctx.scores.branch.scored.map((hit) => [hit.e, hit.score]),
    );
  const points = group.original.ctx.scores.data.scored
    .filter(
      (hit) =>
        allowed.has(hit.e) && branch.has(hit.e) && Number.isFinite(hit.score),
    )
    .map((hit) => ({ e: hit.e, x: branch.get(hit.e)!, y: hit.score }));
  const left = 58,
    right = width - 20,
    top = 24,
    bottom = 164,
    xt = insightLogTicks(Math.max(1, ...points.map((point) => point.x))),
    yt = insightLogTicks(Math.max(1, ...points.map((point) => point.y)));
  const x = (value: number) =>
      left + (Math.log(value) / Math.log(xt.at(-1)!)) * (right - left),
    y = (value: number) =>
      bottom - (Math.log(value) / Math.log(yt.at(-1)!)) * (bottom - top);
  const tickText = (value: number) =>
    `×${value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 })}`;
  const hint =
    'Hover or focus a point for exact values. Select it to open evidence.';
  return (
    <div ref={ref}>
      {!points.length ? (
        <p className="insight-empty">
          Complete first-query and reads &amp; writes scores are needed. Missing
          scores are not drawn.
        </p>
      ) : (
        <>
          <svg
            viewBox={`0 0 ${width} 218`}
            className="insight-scatter"
            role="group"
            aria-label="First-query score versus reads and writes score. Logarithmic axes. Lower-left is faster."
          >
            {xt.map((value) => (
              <g key={value}>
                <line
                  x1={x(value)}
                  x2={x(value)}
                  y1={top}
                  y2={bottom}
                  className="chart-grid"
                />
                <text
                  x={x(value)}
                  y={bottom + 19}
                  textAnchor={value === xt.at(-1) ? 'end' : 'middle'}
                  className="insight-tick"
                >
                  {tickText(value)}
                </text>
              </g>
            ))}
            {yt.map((value) => (
              <g key={value}>
                <line
                  x1={left}
                  x2={right}
                  y1={y(value)}
                  y2={y(value)}
                  className="chart-grid"
                />
                <text
                  x={left - 8}
                  y={y(value) + 4}
                  textAnchor="end"
                  className="insight-tick"
                >
                  {tickText(value)}
                </text>
              </g>
            ))}
            <text
              x={(left + right) / 2}
              y="210"
              textAnchor="middle"
              className="insight-axis-label"
            >
              First-query score
            </text>
            <text
              x="16"
              y={(top + bottom) / 2}
              transform={`rotate(-90 16 ${(top + bottom) / 2})`}
              textAnchor="middle"
              className="insight-axis-label"
            >
              Reads &amp; writes score
            </text>
            {points.map((point) => {
              const text = `${nameFor(point.e, names)} · first query ×${point.x.toFixed(3)} · reads & writes ×${point.y.toFixed(3)}`;
              return (
                <g
                  key={point.e.source}
                  className="chart-point insight-point"
                  tabIndex={0}
                  role="button"
                  aria-haspopup="dialog"
                  aria-label={`${text}. Open result evidence.`}
                  id={slug(
                    'insight-point',
                    point.e.run_id ?? point.e.source,
                    point.e.system,
                    point.e.machine,
                  )}
                  data-system={point.e.system}
                  data-x={point.x}
                  data-y={point.y}
                  onPointerEnter={() => setReadout(text)}
                  onFocus={() => setReadout(text)}
                  onPointerLeave={() => setReadout(hint)}
                  onBlur={() => setReadout(hint)}
                  onClick={(event) => onOpen(point.e, event.currentTarget)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onOpen(point.e, event.currentTarget);
                    }
                  }}
                >
                  <title>{text}</title>
                  <circle
                    cx={x(point.x)}
                    cy={y(point.y)}
                    r="12"
                    className="chart-hit"
                  />
                  <circle
                    cx={x(point.x)}
                    cy={y(point.y)}
                    r="5"
                    className="insight-dot"
                  />
                </g>
              );
            })}
          </svg>
          <p className="insight-readout">{readout}</p>
        </>
      )}
    </div>
  );
}
export function Insights() {
  const app = useApp(),
    { bootstrap, state } = app,
    macro = state.suite === 'macro',
    keys = getWorkflowKeys(bootstrap);
  const [slide, setSlide] = useState(0),
    [groups, setGroups] = useState<Partial<Record<SuiteName, string>>>({}),
    [metrics, setMetrics] = useState<Partial<Record<SuiteName, string>>>(
      () => ({
        macro: state.rank,
        micro: bootstrap.suite.rows.some((row) => row.op === state.op)
          ? state.op
          : bootstrap.suite.rows[0].op,
      }),
    );
  const track = useRef<HTMLDivElement>(null),
    settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    slideRef = useRef(slide);
  useLayoutEffect(() => {
    slideRef.current = slide;
  }, [slide]);
  const select = useCallback((index: number, smooth = false) => {
    const next = (index + 3) % 3;
    setSlide(next);
    const element = track.current;
    if (
      element?.clientWidth &&
      Math.abs(element.scrollLeft - next * element.clientWidth) > 1
    )
      element.scrollTo({
        left: next * element.clientWidth,
        behavior:
          smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches
            ? 'smooth'
            : 'instant',
      });
  }, []);
  useEffect(() => {
    const element = track.current!;
    let width = 0;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth && element.clientWidth !== width) {
        width = element.clientWidth;
        select(slideRef.current);
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearTimeout(settle.current);
    };
  }, [select]);
  const microGroups = getMicroGroups(bootstrap, state),
    macroGroups = getMacroGroups(bootstrap, state);
  const available: InsightGroup[] = macro
    ? macroGroups
        .map((group, index) => ({
          kind: 'macro' as const,
          key: group.group,
          label: `Group ${index + 1} · ${PROFILE_LABELS[group.rows[0]?.execution_profile ?? 'local_single_host']}${group.nativeOnly ? ' · Native-only' : ''}`,
          rows: group.rows.filter((record) =>
            matrixMatches(record, state.matrix.macro.search),
          ),
          original: group,
        }))
        .filter((group) => group.rows.length)
    : microGroups
        .map((group) => ({
          kind: 'micro' as const,
          key: group.suffix,
          label:
            PROFILE_LABELS[
              group.ctx.measured[0]?.execution_profile ?? 'local_single_host'
            ],
          rows: group.ctx.measured.filter((record) =>
            matrixMatches(record, state.matrix.micro.search),
          ),
          original: group,
        }))
        .filter((group) => group.rows.length);
  const selected =
    available.find((group) => group.key === groups[state.suite]) ??
    available[0];
  const rows = measurementRows(bootstrap.suite, state.mode).slice(
      0,
      bootstrap.suite.rows.length,
    ),
    choices = macro
      ? keys.map((key) => ({
          value: key,
          label: workflow(key, bootstrap.macroSuite.scenarios).name,
        }))
      : rows.map((row) => ({ value: row.op, label: row.label }));
  const fallback = macro
    ? state.rank
    : rows.some((row) => row.op === state.op)
      ? state.op
      : rows[0].op;
  const metric = choices.some((choice) => choice.value === metrics[state.suite])
      ? metrics[state.suite]!
      : fallback,
    metricName =
      choices.find((choice) => choice.value === metric)?.label ?? metric;
  const readWriteCount = bootstrap.suite.rows
    .slice(3)
    .filter((row) => state.ticked.has(row.op)).length;
  const content = macro
    ? [
        [
          'Compare workflow completion.',
          'Each bar is a database result from the selected comparison group. Shorter is faster.',
          metricName,
          'Zero-based seconds. Unsupported, incomplete, failed, and timed-out runs keep their status instead of a bar.',
        ],
        [
          'Branch or data operation time?',
          'Compare successful branch operation calls with successful data operation (exec) calls for the selected workflow. Totals include background spine and correctness-check calls.',
          metricName,
          'Summed successful call time in seconds. This is not the paper’s worker time and not wall-clock elapsed time. Nested SQL calls are not added again.',
        ],
        [
          'Which workflows finish correctly?',
          'A correct, incomplete, unsupported, failed, or timed-out outcome for every workflow in the selected group.',
          `Across ${plural(keys.length, 'workflow')}`,
          'Counts, not timings or an overall score. Select a system to inspect all its workflow outcomes.',
        ],
      ]
    : [
        [
          'Compare operation timings.',
          'The selected workload, measured across the same database configurations as the table. Shorter is faster.',
          `${metricName} · ${state.mode === 'first' ? 'first try' : 'best repeat'}`,
          'Zero-based batch totals in seconds. Scroll within the chart to see every configuration.',
        ],
        [
          'See the performance trade-offs.',
          'Compare first-query and reads & writes scores. Every point is one configuration. Lower-left is faster on both.',
          `${state.mode === 'first' ? 'First try' : 'Best repeat'} · ${readWriteCount} reads & writes inputs`,
          'Logarithmic score axes. Uses the same score inputs and comparison baseline as the table.',
        ],
        [
          'First try versus best repeat.',
          'Compare the first measurement with the best repeat on a shared scale for the selected operation.',
          metricName,
          'Zero-based batch totals. Best repeat needs both tries 2 and 3 to succeed.',
        ],
      ];
  const onOpen: Open = (record, opener, key) => {
    if (!selected) return;
    if (isMacroRecord(record)) {
      const selection: MatrixColumn<MacroRecord> | null = key
        ? {
            id: key,
            label: workflow(key, bootstrap.macroSuite.scenarios).name,
            timing: true,
            value: (campaign) => completion(campaign, key),
          }
        : null;
      openMacroDetails(app, record, opener as HTMLElement, selection);
    } else if (selected.kind === 'micro') {
      const row = selected.original.ctx.rows.find((item) => item.op === key);
      openMicroDetails(
        app.openDetails,
        state,
        bootstrap.suite,
        bootstrap.data,
        record,
        selected.original.ctx,
        opener,
        row
          ? { id: row.op, label: row.label, title: row.title, value: row.value }
          : null,
      );
    }
  };
  const timed = selected
    ? timingEntries(
        selected.rows,
        metric,
        rows.find((row) => row.op === metric),
      )
    : [];
  const keyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const next: Record<string, number> = {
      ArrowLeft: slide - 1,
      ArrowRight: slide + 1,
      Home: 0,
      End: 2,
    };
    if (event.key in next) {
      event.preventDefault();
      select(next[event.key], true);
    }
  };
  return (
    <div
      id="insights-view"
      role="tabpanel"
      aria-labelledby={`tab-${state.suite}`}
    >
      <section
        className="insights-carousel"
        id="insights-carousel"
        role="region"
        aria-roledescription="carousel"
        aria-labelledby="insights-title"
      >
        <header className="insights-heading">
          <h2 id="insights-title">Explore the results</h2>
          <div className="insights-controls">
            <span
              id="insights-position"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {slide + 1} of 3
            </span>
            <button
              id="insights-previous"
              className="insights-arrow"
              type="button"
              aria-label="Previous chart"
              aria-controls="insights-track"
              onClick={() => select(slide - 1, true)}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m10 3-5 5 5 5" />
              </svg>
            </button>
            <button
              id="insights-next"
              className="insights-arrow"
              type="button"
              aria-label="Next chart"
              aria-controls="insights-track"
              onClick={() => select(slide + 1, true)}
            >
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m6 3 5 5-5 5" />
              </svg>
            </button>
          </div>
        </header>
        <div className="insights-settings">
          <div id="insights-group-field" hidden={available.length < 2}>
            <Select
              id="insights-group"
              label="Comparison group"
              options={available.map((group) => ({
                value: group.key,
                label: group.label,
              }))}
              value={selected?.key ?? ''}
              onChange={(value) =>
                setGroups({ ...groups, [state.suite]: value })
              }
            />
          </div>
          <Select
            id="insights-metric"
            label="Chart workload"
            options={choices}
            value={metric}
            onChange={(value) =>
              setMetrics({ ...metrics, [state.suite]: value })
            }
          />
          <p id="insights-scope" aria-live="polite">
            {plural(selected?.rows.length ?? 0, 'configuration')} ·{' '}
            {macro
              ? 'matched comparison group'
              : state.mode === 'first'
                ? 'first try'
                : 'best repeat'}
          </p>
        </div>
        <div
          className="insights-track"
          id="insights-track"
          ref={track}
          tabIndex={0}
          role="group"
          aria-label="Benchmark charts. Use Left and Right arrow keys to change chart."
          onKeyDown={keyboard}
          onScroll={() => {
            clearTimeout(settle.current);
            settle.current = setTimeout(() => {
              const element = track.current;
              if (element?.clientWidth)
                select(Math.round(element.scrollLeft / element.clientWidth));
            }, 160);
          }}
        >
          {content.map(([name, description, context, caption], index) => (
            <article
              className="insights-slide"
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} of 3: ${name}`}
              key={index}
              inert={slide !== index}
            >
              <div className="insights-copy">
                <h3 id={`insights-name-${index}`}>{name}</h3>
                <p id={`insights-description-${index}`}>{description}</p>
                <p
                  className="insights-context"
                  id={`insights-context-${index}`}
                >
                  {context}
                </p>
              </div>
              <figure
                className="insights-chart"
                aria-labelledby={`insights-name-${index}`}
              >
                <div
                  className="insights-plot"
                  id={`insights-plot-${index}`}
                  tabIndex={0}
                  role="region"
                  aria-label={name}
                >
                  {!selected ? (
                    <p className="insight-empty">
                      No systems match the current filters. Clear the search or
                      reset the filters below.
                    </p>
                  ) : index === 0 ? (
                    <Bars
                      entries={timed}
                      kind="timing"
                      onOpen={onOpen}
                      metric={metric}
                      names={bootstrap.data}
                    />
                  ) : selected.kind === 'micro' ? (
                    index === 1 ? (
                      <Scatter
                        group={selected}
                        onOpen={onOpen}
                        names={bootstrap.data}
                      />
                    ) : (
                      <Bars
                        entries={repeatEntries(
                          timed,
                          rows.findIndex((row) => row.op === metric),
                        )}
                        kind="repeats"
                        series={[
                          ['First try', 'insight-primary'],
                          ['Best repeat', 'insight-secondary'],
                        ]}
                        onOpen={onOpen}
                        metric={metric}
                        names={bootstrap.data}
                      />
                    )
                  ) : index === 1 ? (
                    <Bars
                      entries={callTimeEntries(selected.rows, metric)}
                      kind="work"
                      stacked
                      series={[
                        ['Branch operations', 'insight-primary'],
                        ['Data operations (exec)', 'insight-secondary'],
                      ]}
                      onOpen={onOpen}
                      metric={metric}
                      names={bootstrap.data}
                    />
                  ) : (
                    <Bars
                      entries={outcomeEntries(selected.rows, keys)}
                      kind="outcomes"
                      stacked
                      count={keys.length}
                      series={OUTCOME_STATUSES.map((status) => [
                        outcomeStatusLabel(status),
                        `insight-status status-${status}`,
                      ])}
                      onOpen={onOpen}
                      names={bootstrap.data}
                    />
                  )}
                </div>
                <figcaption id={`insights-caption-${index}`}>
                  {caption}
                </figcaption>
              </figure>
            </article>
          ))}
        </div>
        <footer className="insights-footer">
          <p>
            The same records and filters as the leaderboard. Select a bar or
            point to inspect its evidence.{' '}
            <a
              className="text-link"
              id="insights-board"
              href={boardHash(state, bootstrap)}
            >
              Filter on the leaderboard
            </a>
          </p>
          <div
            className="insights-pagination"
            role="group"
            aria-label="Choose a chart"
          >
            {content.map(([name], index) => (
              <button
                key={index}
                type="button"
                data-insight-slide={index}
                aria-label={`Show ${name}`}
                aria-current={slide === index ? 'true' : undefined}
                aria-controls="insights-track"
                onClick={() => select(index, true)}
              />
            ))}
          </div>
        </footer>
      </section>
    </div>
  );
}

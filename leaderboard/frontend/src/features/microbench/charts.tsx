import type { KeyboardEvent, SVGProps } from 'react';
import { useApp } from '../../app/context';
import { BestMark, HeatKey, ScrollRegion } from '../../components/ui';
import { fmt, seconds, plural, slug } from '../../domain/format';
import { heatStyle } from '../../domain/heat';
import { logTicks, pick } from './domain';
import type { MicroContext, MicroRecord, Suite } from './types';

interface ChartsProps {
  readonly ctx: MicroContext;
  readonly suite: Suite;
  readonly mode: 'first' | 'best';
  readonly onOpen: (
    record: MicroRecord,
    opener: HTMLElement | SVGElement,
  ) => void;
}
const recordName = (record: MicroRecord, records: readonly MicroRecord[]) =>
  records.filter((item) => item.system === record.system).length > 1
    ? `${record.system} (${record.machine})`
    : record.system;
const shapeFor = (record: MicroRecord, records: readonly MicroRecord[]) =>
  ['circle', 'square', 'diamond', 'triangle'][
    Math.max(0, records.indexOf(record)) % 4
  ];
function ChartLegend({
  records,
}: {
  readonly records: readonly MicroRecord[];
}) {
  const { bootstrap } = useApp();
  return (
    <div className="chart-legend">
      {records.map((record) => (
        <span className="chart-key" key={record.source}>
          <span
            className="chart-swatch"
            data-shape={shapeFor(record, bootstrap.data)}
            aria-hidden="true"
          />
          {recordName(record, records)}
        </span>
      ))}
    </div>
  );
}
export function WorkloadHeatmap({
  ctx,
  title,
}: {
  readonly ctx: MicroContext;
  readonly title: string;
}) {
  const ranked = Object.values(ctx.counted).flat();
  return (
    <ScrollRegion label={`${title}: measured workload timings`}>
      <table
        className="heatmap"
        aria-label={`${title}: measured workload timings`}
      >
        <thead>
          <tr>
            <th scope="col">Workload</th>
            {ctx.measured.map((record) => (
              <th
                scope="col"
                key={record.source}
                title={`${record.machine} · ${record.date}`}
              >
                <span className="system-identity">
                  <span className="system-name">
                    {recordName(record, ctx.measured)}
                  </span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ctx.rows.map((row) => {
            const values = ctx.measured.map(row.value);
            const comparable =
              values.filter((value) => value !== null).length >= 2;
            return (
              <tr
                key={row.op}
                className={
                  row === ctx.views.data[0] || row === ctx.views.load[0]
                    ? 'workload-divider'
                    : ''
                }
              >
                <th scope="row" className="row-label">
                  <div className="workload-name">
                    <a
                      className="workload-link"
                      href={`#dataset?operation=${row.op}`}
                    >
                      {row.label}
                    </a>
                  </div>
                  <span className="row-meta">
                    {row.batch ? `×${fmt(row.batch)}` : 'Setup'}
                    {ranked.includes(row) ? '' : ' · not in score'}
                  </span>
                </th>
                {ctx.measured.map((record) => {
                  const value = row.value(record),
                    fastest =
                      comparable &&
                      value !== null &&
                      value === ctx.best.get(row);
                  const heat = heatStyle(values, value);
                  return (
                    <td
                      key={record.source}
                      className={
                        value === null
                          ? 'cell-missing'
                          : fastest
                            ? 'cell-best heat'
                            : comparable
                              ? 'heat'
                              : ''
                      }
                      style={heat.style}
                      data-heat={heat.level}
                      title={
                        value === null
                          ? undefined
                          : `${value}s${fastest ? ' · Fastest in this row' : ''}`
                      }
                    >
                      {fastest && <BestMark text="Fastest in this row" />}
                      <span className="metric-value">{seconds(value)}</span>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}
export function TradeoffChart({
  ctx,
  mode,
  onOpen,
}: Omit<ChartsProps, 'suite'>) {
  const { bootstrap } = useApp();
  const branch = new Map(
    ctx.scores.branch.scored.map((hit) => [hit.e, hit.score]),
  );
  const points = ctx.scores.data.scored
    .filter((hit) => branch.has(hit.e) && Number.isFinite(hit.score))
    .map((hit) => ({ e: hit.e, x: branch.get(hit.e)!, y: hit.score }));
  const xt = logTicks(Math.max(1, ...points.map((point) => point.x))),
    yt = logTicks(Math.max(1, ...points.map((point) => point.y)));
  const x = (value: number) =>
    52 + (Math.log(value) / Math.log(xt.at(-1)!)) * 254;
  const y = (value: number) =>
    178 - (Math.log(value) / Math.log(yt.at(-1)!)) * 144;
  const keyboard = (event: KeyboardEvent<SVGGElement>, record: MicroRecord) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpen(record, event.currentTarget);
    }
  };
  return (
    <figure className="panel chart-panel">
      <h3>Trade-offs</h3>
      <p className="panel-note">
        First-query score against reads &amp; writes score. Lower-left is faster
        on both.
      </p>
      {points.length ? (
        <>
          <svg
            className="benchmark-chart"
            viewBox="0 0 320 236"
            role="group"
            aria-label="Performance trade-offs. Category scores on logarithmic axes; lower is better on both."
          >
            <text x="8" y="16" className="chart-axis-label">
              Reads &amp; writes score
            </text>
            {xt.map((tick) => (
              <g key={tick}>
                <line
                  x1={x(tick)}
                  x2={x(tick)}
                  y1="34"
                  y2="178"
                  className="chart-grid"
                />
                <text
                  x={x(tick)}
                  y="198"
                  textAnchor="middle"
                  className="chart-tick"
                >
                  ×{tick}
                </text>
              </g>
            ))}
            {yt.map((tick) => (
              <g key={tick}>
                <line
                  x1="52"
                  x2="306"
                  y1={y(tick)}
                  y2={y(tick)}
                  className="chart-grid"
                />
                <text
                  x="44"
                  y={y(tick) + 4}
                  textAnchor="end"
                  className="chart-tick"
                >
                  ×{tick}
                </text>
              </g>
            ))}
            <text
              x="179"
              y="228"
              textAnchor="middle"
              className="chart-axis-label"
            >
              First-query score
            </text>
            {points.map((point) => {
              const px = x(point.x),
                py = y(point.y),
                description = `first-query score ×${point.x.toFixed(3)}, reads & writes score ×${point.y.toFixed(3)}`;
              const mark: SVGProps<SVGPathElement> = { className: 'chart-dot' };
              const shape = shapeFor(point.e, bootstrap.data);
              return (
                <g
                  key={point.e.source}
                  id={slug(
                    'point',
                    point.e.hosted,
                    point.e.system,
                    point.e.machine,
                    ...(point.e.execution_profile &&
                    point.e.execution_profile !== 'local_single_host'
                      ? [point.e.execution_profile]
                      : []),
                  )}
                  className="chart-point"
                  tabIndex={0}
                  role="button"
                  aria-haspopup="dialog"
                  aria-label={`${recordName(point.e, ctx.measured)}: ${description}. View run details.`}
                  data-x-score={point.x}
                  data-y-score={point.y}
                  onClick={(event) => onOpen(point.e, event.currentTarget)}
                  onKeyDown={(event) => keyboard(event, point.e)}
                >
                  <title>
                    {recordName(point.e, ctx.measured)} · {description}
                  </title>
                  <circle cx={px} cy={py} r="13" className="chart-hit" />
                  {shape === 'circle' ? (
                    <circle cx={px} cy={py} r="5" className="chart-dot" />
                  ) : (
                    <path
                      {...mark}
                      d={
                        shape === 'square'
                          ? `M${px - 5} ${py - 5}h10v10h-10Z`
                          : shape === 'diamond'
                            ? `M${px} ${py - 6}l6 6-6 6-6-6Z`
                            : `M${px} ${py - 6}l6 11h-12Z`
                      }
                    />
                  )}
                </g>
              );
            })}
          </svg>
          <ChartLegend
            records={ctx.measured.filter((record) =>
              points.some((point) => point.e === record),
            )}
          />
          <p className="panel-note">
            {mode === 'first' ? 'First try' : 'Best repeat'} · ×1 is the fastest
            · logarithmic axes.
            {points.length < ctx.measured.length
              ? ' Incomplete results are omitted.'
              : ''}
          </p>
        </>
      ) : (
        <p className="chart-empty">
          Complete first-query and read/write scores are needed for this
          comparison.
        </p>
      )}
    </figure>
  );
}
export function WarmupChart({
  ctx,
  suite,
}: Pick<ChartsProps, 'ctx' | 'suite'>) {
  const { bootstrap } = useApp();
  const rows = ctx.rows.slice(0, suite.rows.length).map((row, index) => ({
    label: row.label,
    dots: ctx.measured.flatMap((record) => {
      const first = record.result[index][0],
        best = pick(record.result[index], 'best');
      return first !== null && best
        ? [
            {
              e: record,
              value: first / best,
              title: `${recordName(record, ctx.measured)} · ${row.label}: first try ${seconds(first)}, best repeat ${seconds(best)} (×${(first / best).toFixed(2)})`,
            },
          ]
        : [];
    }),
  }));
  const ratios = rows.flatMap((row) => row.dots.map((dot) => dot.value));
  const lowest = Math.min(...ratios),
    highest = Math.max(...ratios);
  const below =
    lowest < 1
      ? [
          [0.9, 0.8, 0.5].find((tick) => tick <= lowest) ??
            Number(lowest.toFixed(2)),
        ]
      : [];
  const candidates = [...below, ...logTicks(highest)],
    from = Math.log(candidates[0]),
    span = Math.log(candidates.at(-1)!) - from;
  const ticks = candidates.filter(
    (tick) => tick === 1 || tick === candidates.at(-1),
  );
  for (const tick of candidates)
    if (ticks.every((other) => Math.abs(Math.log(tick / other)) >= span / 5))
      ticks.push(tick);
  ticks.sort((a, b) => a - b);
  const at = (value: number) =>
    `${(((Math.log(value) - from) / span) * 100).toFixed(2)}%`;
  const n = ctx.measured.length,
    step = n > 1 ? Math.min(8, 12 / (n - 1)) : 0;
  return (
    <figure className="panel dotplot-panel">
      <h3>Warm-up</h3>
      <p className="panel-note">
        First try against best repeat, per workload. At ×1 the first try was as
        fast as the repeat; further right, a slower cold start.
      </p>
      {ratios.length ? (
        <>
          <div
            className="dotplot"
            role="img"
            aria-label={`Warm-up across ${plural(rows.length, 'workload')}: first try over best repeat, from ×${lowest.toFixed(2)} to ×${highest.toFixed(2)}.`}
          >
            <div className="dotplot-grid">
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className={
                    tick === 1 ? 'dotplot-line dotplot-ref' : 'dotplot-line'
                  }
                  style={{ left: at(tick) }}
                />
              ))}
            </div>
            {rows.map((row) => (
              <div className="dotplot-row" key={row.label}>
                <span className="dotplot-label">{row.label}</span>
                <span className="dotplot-track">
                  {row.dots.map((dot) => (
                    <span
                      key={dot.e.source}
                      className="dotplot-dot"
                      title={dot.title}
                      data-shape={shapeFor(dot.e, bootstrap.data)}
                      style={{
                        left: at(dot.value),
                        top: `calc(50% + ${((ctx.measured.indexOf(dot.e) - (n - 1) / 2) * step).toFixed(1)}px)`,
                      }}
                    />
                  ))}
                </span>
              </div>
            ))}
            <div className="dotplot-axis">
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className="dotplot-tick"
                  style={{ left: at(tick) }}
                >
                  ×{tick}
                </span>
              ))}
            </div>
          </div>
          <ChartLegend
            records={ctx.measured.filter((record) =>
              rows.some((row) => row.dots.some((dot) => dot.e === record)),
            )}
          />
          <p className="panel-note">
            Logarithmic axis; every try is in each system&apos;s details.
            {rows.some((row) => row.dots.length < ctx.measured.length)
              ? ' A workload with a failed try has no dot for that system.'
              : ''}
          </p>
        </>
      ) : (
        <p className="chart-empty">
          A first try and both repeats are needed for this comparison.
        </p>
      )}
    </figure>
  );
}
export function MicroBreakdown({
  ctx,
  title,
  named,
  suite,
  mode,
  onOpen,
}: ChartsProps & { readonly title: string; readonly named: boolean }) {
  return (
    <details
      className="disclosure analysis-disclosure"
      id={slug('analysis', title)}
      open
    >
      <summary>
        {named ? `${title}: ` : ''}Measurement details and charts
      </summary>
      <section className="breakdown-group">
        {named && <h2 className="breakdown-title">{title}</h2>}
        <div className="breakdown">
          <figure className="panel heatmap-panel">
            <div className="panel-head">
              <h3>Workload breakdown</h3>
              <HeatKey dimension="row" />
            </div>
            <p className="panel-note">
              Batch totals in seconds, compared within each row. Score inputs
              are selected in the matrix toolbar.
            </p>
            <WorkloadHeatmap ctx={ctx} title={title} />
          </figure>
          <div className="breakdown-side">
            <TradeoffChart ctx={ctx} mode={mode} onOpen={onOpen} />
            <WarmupChart ctx={ctx} suite={suite} />
          </div>
        </div>
      </section>
    </details>
  );
}

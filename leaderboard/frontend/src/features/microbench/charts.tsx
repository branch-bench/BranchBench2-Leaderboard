import type { KeyboardEvent, SVGProps } from 'react';
import { useApp } from '../../app/context';
import { Ramp } from '../../components/marks';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import {
  displayName,
  figure,
  fmt,
  plural,
  seconds,
  slug,
} from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { logTicks, pick, spacedTicks } from './domain';
import type { MicroContext, MicroRecord, Suite, TryMode } from './types';

interface ChartsProps {
  readonly ctx: MicroContext;
  readonly suite: Suite;
  readonly mode: TryMode;
  readonly onOpen: (
    record: MicroRecord,
    opener: HTMLElement | SVGElement,
  ) => void;
}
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
          {displayName(record, records)}
        </span>
      ))}
    </div>
  );
}
/** Every workload's batch total for each system, shaded within its row, then the key. */
function WorkloadTable({
  ctx,
  title,
}: {
  readonly ctx: MicroContext;
  readonly title: string;
}) {
  const ranked = Object.values(ctx.counted).flat(),
    scales = ctx.rows.map((row) => heatColumn(ctx.measured.map(row.value))),
    sample = scales
      .map((scale) => scale.fastest)
      .find((fastest) => fastest !== null),
    failed = ctx.rows.some((row) =>
      ctx.measured.some((record) => row.value(record) === null),
    );
  return (
    <>
      <ScrollRegion label={`${title}: measured workload timings`}>
        <table
          className="timetable workloads"
          aria-label={`${title}: measured workload timings`}
        >
          <colgroup>
            <col className="c-sys" />
            {ctx.measured.map((record) => (
              <col key={record.source} className="c-num" />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="sys">
                Workload
              </th>
              {ctx.measured.map((record) => (
                <th
                  scope="col"
                  key={record.source}
                  title={`${record.machine}, ${record.date}`}
                >
                  {displayName(record, ctx.measured)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ctx.rows.map((row, r) => {
              const scale = scales[r]!;
              return (
                <tr
                  key={row.op}
                  className={
                    row === ctx.views.data[0] || row === ctx.views.load[0]
                      ? 'workload-divider'
                      : undefined
                  }
                >
                  <th scope="row" className="sys">
                    <span className="nm">{row.label}</span>
                    <span className="meta">
                      {row.batch ? `×${fmt(row.batch)}` : 'Setup'}
                      {ranked.includes(row) ? '' : ', not in score'}
                    </span>
                  </th>
                  {ctx.measured.map((record) => {
                    const value = row.value(record);
                    if (value === null)
                      return (
                        <td key={record.source} className="tile na">
                          <span className="cell-s">
                            <StatusChip kind="failed" />
                          </span>
                        </td>
                      );
                    const fastest = value === scale.fastest,
                      level = scale.level(value);
                    return (
                      <td
                        key={record.source}
                        className={level ? `tile h${level}` : 'tile'}
                        title={`${seconds(value)}${fastest ? ', fastest in this row' : ''}`}
                      >
                        <span className={fastest ? 'cell-s fast' : 'cell-s'}>
                          {figure(value)}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="key" aria-label="Key">
        {sample !== undefined && (
          <>
            <p>
              <Ramp />
              Five steps per row, fastest darkest
            </p>
            <p>
              <b className="ex">{figure(sample)}</b>Fastest in its row
            </p>
          </>
        )}
        <p>Batch totals in seconds</p>
        {failed && (
          <p className="st-key">
            <span className="na-chip" aria-hidden="true" />
            <span>No recorded time:</span>
            <StatusChip kind="failed" />
          </p>
        )}
      </div>
    </>
  );
}
function TradeoffChart({ ctx, mode, onOpen }: Omit<ChartsProps, 'suite'>) {
  const { bootstrap } = useApp();
  const branch = new Map(
    ctx.scores.branch.scored.map((hit) => [hit.record, hit.score]),
  );
  const points = ctx.scores.data.scored
    .filter((hit) => branch.has(hit.record) && Number.isFinite(hit.score))
    .map((hit) => ({
      record: hit.record,
      x: branch.get(hit.record)!,
      y: hit.score,
    }));
  const xs = logTicks(Math.max(1, ...points.map((point) => point.x))),
    ys = logTicks(Math.max(1, ...points.map((point) => point.y))),
    xTop = Math.log(xs.at(-1)!),
    yTop = Math.log(ys.at(-1)!);
  const x = (value: number) => 52 + (Math.log(value) / xTop) * 254;
  const y = (value: number) => 178 - (Math.log(value) / yTop) * 144;
  // Labels stay 40 units apart along the 254-unit x axis and 18 units apart up the 144-unit y axis.
  const xt = spacedTicks(xs, (40 / 254) * xTop),
    yt = spacedTicks(ys, (18 / 144) * yTop);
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
              const shape = shapeFor(point.record, bootstrap.data);
              return (
                <g
                  key={point.record.source}
                  id={slug(
                    'point',
                    point.record.hosted,
                    point.record.system,
                    point.record.machine,
                    ...(point.record.execution_profile !== 'local_single_host'
                      ? [point.record.execution_profile]
                      : []),
                  )}
                  className="chart-point"
                  tabIndex={0}
                  role="button"
                  aria-haspopup="dialog"
                  aria-label={`${displayName(point.record, ctx.measured)}: ${description}. View run details.`}
                  data-x-score={point.x}
                  data-y-score={point.y}
                  onClick={(event) => onOpen(point.record, event.currentTarget)}
                  onKeyDown={(event) => keyboard(event, point.record)}
                >
                  <title>
                    {displayName(point.record, ctx.measured)}, {description}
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
              points.some((point) => point.record === record),
            )}
          />
          <p className="panel-note">
            {mode === 'first' ? 'First try' : 'Best repeat'}. ×1 is the fastest,
            on logarithmic axes.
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
function WarmupChart({ ctx, suite }: Pick<ChartsProps, 'ctx' | 'suite'>) {
  const { bootstrap } = useApp();
  const rows = ctx.rows.slice(0, suite.rows.length).map((row, index) => ({
    label: row.label,
    dots: ctx.measured.flatMap((record) => {
      const first = record.result[index][0],
        best = pick(record.result[index], 'best');
      return first !== null && best
        ? [
            {
              record,
              value: first / best,
              title: `${displayName(record, ctx.measured)}, ${row.label}: first try ${seconds(first)}, best repeat ${seconds(best)} (×${(first / best).toFixed(2)})`,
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
    span = Math.log(candidates.at(-1)!) - from,
    ticks = spacedTicks(candidates, span / 5);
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
                      key={dot.record.source}
                      className="dotplot-dot"
                      title={dot.title}
                      data-shape={shapeFor(dot.record, bootstrap.data)}
                      style={{
                        left: at(dot.value),
                        top: `calc(50% + ${((ctx.measured.indexOf(dot.record) - (n - 1) / 2) * step).toFixed(1)}px)`,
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
              rows.some((row) => row.dots.some((dot) => dot.record === record)),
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
    <section className="breakdown-group" id={slug('analysis', title)}>
      <h2>{named ? `${title}: ` : ''}Measurement details and charts</h2>
      <div className="breakdown">
        <figure className="panel heatmap-panel">
          <h3>Workload breakdown</h3>
          <p className="panel-note">
            Each row compares the systems on one workload. Choose the score
            inputs under Filters.
          </p>
          <WorkloadTable ctx={ctx} title={title} />
        </figure>
        <div className="breakdown-side">
          <TradeoffChart ctx={ctx} mode={mode} onOpen={onOpen} />
          <WarmupChart ctx={ctx} suite={suite} />
        </div>
      </div>
    </section>
  );
}

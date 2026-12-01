import { clsx } from 'clsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../app/context';
import { Select } from '../../components/select';
import { matchesFilters } from '../../domain/filter';
import {
  fixed,
  plural,
  PROFILE_LABELS,
  shortVersion,
  systemLabel,
} from '../../domain/format';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { recordSeriesColors } from './figure-data';
import {
  ColumnTicks,
  plotFrame,
  PlotAxes,
  RowTicks,
  SeriesMarks,
  useRovingMarkers,
  type PlotFrame,
} from './figure-svg';
import type { Statistic } from './stats';
import {
  summaryGroups,
  type SummaryGroup,
  type SummaryRow,
} from './summary-model';

const TICKS = [0, 0.25, 0.5, 0.75, 1];
const LABEL_OFFSETS = [0, -15, 15, -30, 30, -45, 45] as const;

interface PlottedPoint {
  readonly name: string;
  readonly plotLabel: string;
  readonly system: string;
  readonly source: string;
  readonly color: string;
  readonly speed: { readonly branch: number; readonly query: number };
  readonly branch: string;
  readonly query: string;
}

interface PlacedLabel {
  readonly source: string;
  readonly text: string;
  readonly cx: number;
  readonly cy: number;
  readonly x: number;
  readonly y: number;
  readonly anchor: 'start' | 'end';
  readonly lineX: number;
  readonly leader: boolean;
  readonly active: boolean;
}

interface LabelBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const boxesOverlap = (a: LabelBox, b: LabelBox, padX = 3, padY = 2) =>
  !(
    a.left > b.right + padX ||
    a.right < b.left - padX ||
    a.top > b.bottom + padY ||
    a.bottom < b.top - padY
  );

/** Place non-overlapping labels inside the plot frame, prioritizing the active point so crowded plots stay legible. */
function placeLabels(
  plotted: readonly PlottedPoint[],
  frame: PlotFrame,
  mapX: (value: number) => number,
  mapY: (value: number) => number,
  activeSource: string | null,
): readonly PlacedLabel[] {
  const dots = plotted.map((point) => {
    const cx = mapX(point.speed.branch),
      cy = mapY(point.speed.query);
    return {
      source: point.source,
      left: cx - 7,
      right: cx + 7,
      top: cy - 7,
      bottom: cy + 7,
    };
  });
  const ordered = [...plotted].sort((a, b) => {
    const aActive = a.source === activeSource ? 1 : 0;
    const bActive = b.source === activeSource ? 1 : 0;
    return bActive - aActive || b.speed.query - a.speed.query;
  });
  const occupied: LabelBox[] = [];
  const placed: PlacedLabel[] = [];
  for (const point of ordered) {
    const cx = mapX(point.speed.branch),
      cy = mapY(point.speed.query),
      active = point.source === activeSource,
      preferredEnd = point.speed.branch > 0.52,
      width = Math.min(180, point.plotLabel.length * 7 + 6),
      sides = [preferredEnd, !preferredEnd] as const;
    const tryPlace = (avoidDots: boolean) => {
      for (const end of sides) {
        const offsets = end === preferredEnd ? LABEL_OFFSETS : [0, -15, 15];
        for (const dy of offsets) {
          const labelY = cy + 4 + dy;
          const top = labelY - 10,
            bottom = labelY + 4;
          if (top < frame.top - 2 || bottom > frame.bottom + 2) continue;
          const rawX = cx + (end ? -10 : 10);
          const left = end
              ? Math.max(
                  frame.left + 2,
                  Math.min(rawX, frame.right - 2) - width,
                )
              : Math.max(
                  frame.left + 2,
                  Math.min(rawX, frame.right - width - 2),
                ),
            right = left + width,
            labelX = end ? right : left,
            box: LabelBox = { left, right, top, bottom };
          if (occupied.some((taken) => boxesOverlap(box, taken))) continue;
          if (avoidDots && dots.some((dot) => boxesOverlap(box, dot, 0, 0)))
            continue;
          occupied.push(box);
          const lineX = Math.max(left, Math.min(cx, right));
          return {
            source: point.source,
            text: point.plotLabel,
            cx,
            cy,
            x: labelX,
            y: labelY,
            anchor: end ? ('end' as const) : ('start' as const),
            lineX,
            leader: Math.hypot(lineX - cx, labelY - 4 - cy) > 13,
            active,
          };
        }
      }
      return null;
    };
    const chosen = tryPlace(true) ?? (active ? tryPlace(false) : null);
    if (chosen) placed.push(chosen);
  }
  return placed;
}

function summaryLabel(row: SummaryRow) {
  return [row.record.system, shortVersion(row.record.version)]
    .filter(Boolean)
    .join(' ');
}

function settings(group: SummaryGroup) {
  const record = group.rows[0].record;
  const branch = group.branchRun,
    query = group.queryRun?.workload;
  return [
    PROFILE_LABELS[record.execution_profile] ?? record.execution_profile,
    record.machine,
    `engine ${record.engine_commit.slice(0, 8)}`,
    branch && `branch: ${branch.reps} timed, ${branch.warmup} warm-up`,
    query &&
      `read: ${query.calls_per_client} timed, ${query.warmup_calls_per_client} warm-up`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function SummaryPlot({
  plotted,
  statistic,
  activeSource,
  onActiveSource,
}: {
  plotted: readonly PlottedPoint[];
  statistic: Statistic;
  activeSource: string | null;
  onActiveSource: (source: string | null) => void;
}) {
  const frame = plotFrame(360, 260, 46);
  const x = (value: number) => frame.left + value * (frame.right - frame.left);
  const y = (value: number) =>
    frame.bottom - value * (frame.bottom - frame.top);
  const roving = useRovingMarkers(plotted.length);
  const hoverIndex =
    activeSource === null
      ? null
      : plotted.findIndex((point) => point.source === activeSource);
  const series = plotted.map((point, i) => ({
    key: point.source,
    style: {
      shape: 'circle' as const,
      color: point.color,
      dashed: false,
      hollow: false,
    },
    marks: [
      {
        value: i,
        x: x(point.speed.branch),
        y: y(point.speed.query),
        r: 5,
        title: `${point.name}. Branch creation (${statistic}): ${point.branch}. Point read (${statistic}): ${point.query}.`,
        tip: () => (
          <>
            <b>{point.name}</b>
            <span>
              Branch creation ({statistic}): {point.branch}. Relative speed:{' '}
              {fixed(point.speed.branch)}.
            </span>
            <span>
              Point read ({statistic}): {point.query}. Relative speed:{' '}
              {fixed(point.speed.query)}.
            </span>
          </>
        ),
      },
    ],
  }));
  const labelsBySource = new Map(
    placeLabels(plotted, frame, x, y, activeSource).map((label) => [
      label.source,
      label,
    ]),
  );
  return (
    <figure className="summary-plot">
      <svg
        className="micro-fig-svg summary-svg"
        role="group"
        aria-label={`Branch creation and point-read ${statistic} speed by database, relative to the fastest`}
        aria-description="Tap, hover, or focus a point to inspect its times. Use the arrow keys to move between points."
        viewBox={`0 0 ${frame.width} ${frame.height}`}
      >
        <RowTicks frame={frame} ticks={TICKS} map={y} format={String} />
        <ColumnTicks frame={frame} ticks={TICKS} map={x} format={String} />
        <PlotAxes
          frame={frame}
          xLabel="Branch creation speed"
          yLabel="Point-read speed"
        />
        {plotted.map((point) => {
          const label = labelsBySource.get(point.source);
          if (!label) return null;
          return (
            <g key={label.source} aria-hidden="true" pointerEvents="none">
              {label.leader && (
                <line
                  key={`${label.cx.toFixed(0)},${label.cy.toFixed(0)},${label.lineX.toFixed(0)},${label.y.toFixed(0)}`}
                  className="micro-fig-axis summary-leader"
                  x1={label.cx}
                  y1={label.cy}
                  x2={label.lineX}
                  y2={label.y - 4}
                />
              )}
              <g
                className="summary-label-group"
                style={{
                  transform: `translate(${label.x.toFixed(2)}px, ${label.y.toFixed(2)}px)`,
                }}
              >
                <text
                  className={clsx(
                    'summary-point-label',
                    label.active && 'is-active',
                  )}
                  x={0}
                  y={0}
                  textAnchor={label.anchor}
                >
                  {label.text}
                </text>
              </g>
            </g>
          );
        })}
        <SeriesMarks
          series={series}
          roving={roving}
          hoverValue={
            hoverIndex !== null && hoverIndex >= 0 ? hoverIndex : null
          }
          onHoverValue={(index) =>
            onActiveSource(
              index === null ? null : (plotted[index]?.source ?? null),
            )
          }
        />
      </svg>
      <figcaption className="micro-fig-note">
        W = 1, 1 live branch vs. point read. Relative speed = fastest / time (1
        = fastest, 0.5 = 2× slower).
      </figcaption>
    </figure>
  );
}

function MeasurementCell({
  row,
  axis,
  statistic,
}: {
  row: SummaryRow;
  axis: 'branch' | 'query';
  statistic: Statistic;
}) {
  const reading = row[axis];
  const name = axis === 'branch' ? 'branch creation' : 'point read';
  const measured = 'seconds' in reading;
  const label = measured
    ? `${fixed(reading.seconds * 1000)} ms`
    : reading.reason;
  const speedText = row.speed ? fixed(row.speed[axis]) : '';
  if (!reading.record) return <td>{label}</td>;
  return (
    <td>
      <a
        className="micro-inline-link"
        href={reading.record.source}
        target="_blank"
        rel="noreferrer"
        aria-label={`${summaryLabel(row)}, ${name} (${statistic}): ${label}. Open the measurement record.`}
      >
        <span key={label} className="micro-val-fade">
          {label}
        </span>
      </a>
      {measured && (
        <small>
          {speedText && (
            <>
              <span className="sr-only">Relative speed </span>
              <span key={speedText} className="micro-val-fade">
                {speedText}
              </span>
              {' · '}
            </>
          )}
          {plural(reading.calls, 'call')}
        </small>
      )}
    </td>
  );
}

function noPlotMessage(group: SummaryGroup, visible: readonly SummaryRow[]) {
  if (!visible.length)
    return 'No database matches the search and filters in these test settings.';
  if (group.missingSetting) return group.missingSetting;
  if (!group.queryRun)
    return 'No matching point-read measurements are available.';
  if (!group.branchRun)
    return 'No matching branch-creation measurements are available in this mode.';
  if (group.matchedSystems < 2)
    return 'At least two databases need both measurements under the same test settings.';
  return 'No plotted database matches the search or filters.';
}

export function SummaryView() {
  const { bootstrap, state } = useApp(),
    { host } = state,
    { simulation, search, filters, statistic } = state.micro;
  const groups = useMemo(
    () =>
      summaryGroups(
        bootstrap.verbs.filter(
          (r) => hostKey(r) === host && r.native_only !== simulation,
        ),
        bootstrap.dataOps.filter((r) => hostKey(r) === host),
        statistic,
      ),
    [bootstrap, host, simulation, statistic],
  );
  const [selected, setSelected] = useState('');
  const [activeSource, setActiveSource] = useState<string | null>(null);
  const valuesRef = useRef<HTMLDivElement>(null);
  const [valuesOverflow, setValuesOverflow] = useState(false);
  const group = groups.find((item) => item.key === selected) ?? groups[0];
  const visible = useMemo(
    () =>
      group
        ? group.rows.filter(
            ({ record }) =>
              matchesSearch(record, search) && matchesFilters(record, filters),
          )
        : [],
    [group, search, filters],
  );
  useEffect(() => {
    const element = valuesRef.current;
    if (!element) {
      setValuesOverflow(false);
      return;
    }
    const check = () =>
      setValuesOverflow(
        element.scrollHeight > element.clientHeight + 1 ||
          element.scrollWidth > element.clientWidth + 1,
      );
    const observer = new ResizeObserver(check);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    check();
    return () => observer.disconnect();
  }, [visible.length, group?.key]);
  if (!group) return null;
  const visibleRecords = visible.map((row) => row.record);
  const plottedBase = visible.flatMap((row) =>
    row.speed && 'seconds' in row.branch && 'seconds' in row.query
      ? [
          {
            name: summaryLabel(row),
            plotLabel: systemLabel(row.record, visibleRecords),
            system: row.record.system,
            source: row.record.source,
            speed: row.speed,
            branch: `${fixed(row.branch.seconds * 1000)} ms (${plural(row.branch.calls, 'timed call')})`,
            query: `${fixed(row.query.seconds * 1000)} ms (${plural(row.query.calls, 'timed call')})`,
          },
        ]
      : [],
  );
  const colors = recordSeriesColors(plottedBase);
  const plotted: readonly PlottedPoint[] = plottedBase.map((point, index) => ({
    ...point,
    color: colors[index]!,
  }));
  const colorBySource = new Map(
    plotted.map((point) => [point.source, point.color]),
  );
  const showPlot = plotted.length > 0;
  const picker = groups.length > 1 && (
    <Select
      id="summary-settings"
      label="Test settings"
      className="summary-settings-picker"
      options={groups.map((item) => ({
        value: item.key,
        label: settings(item),
      }))}
      value={group.key}
      onChange={setSelected}
    />
  );
  const measurements = visible.length > 0 && (
    <div
      ref={showPlot ? valuesRef : undefined}
      className="summary-values"
      role={showPlot && valuesOverflow ? 'region' : undefined}
      aria-label={
        showPlot && valuesOverflow
          ? 'Branch creation and point-read measurements'
          : undefined
      }
      tabIndex={showPlot && valuesOverflow ? 0 : undefined}
    >
      <table
        className="detail-table summary-table"
        aria-label="Branch creation and point-read measurements"
      >
        <caption>
          {statistic === 'median' ? 'Median' : 'Mean'} latency per call (ms)
        </caption>
        <thead>
          <tr>
            <th scope="col">Database</th>
            <th scope="col">Create branch</th>
            <th scope="col">Read one row</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) => {
            const dotColor = colorBySource.get(row.record.source);
            const versionText = shortVersion(row.record.version);
            const highlighted = showPlot && activeSource === row.record.source;
            return (
              <tr
                key={row.record.source}
                className={highlighted ? 'is-hl' : undefined}
                onPointerEnter={
                  dotColor
                    ? () => setActiveSource(row.record.source)
                    : undefined
                }
                onPointerLeave={
                  dotColor ? () => setActiveSource(null) : undefined
                }
                onFocus={
                  dotColor
                    ? () => setActiveSource(row.record.source)
                    : undefined
                }
                onBlur={
                  dotColor
                    ? (event) => {
                        if (
                          !event.currentTarget.contains(
                            event.relatedTarget as Node | null,
                          )
                        )
                          setActiveSource(null);
                      }
                    : undefined
                }
              >
                <th scope="row">
                  <strong className="summary-sys-name">
                    {dotColor && (
                      <span
                        className="summary-sys-dot"
                        style={{ backgroundColor: dotColor }}
                        aria-hidden="true"
                      />
                    )}
                    {row.record.system}
                  </strong>
                  <small
                    title={
                      versionText !== row.record.version
                        ? row.record.version
                        : undefined
                    }
                  >
                    {versionText}
                  </small>
                </th>
                <MeasurementCell
                  row={row}
                  axis="branch"
                  statistic={statistic}
                />
                <MeasurementCell row={row} axis="query" statistic={statistic} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
  if (!showPlot) {
    return (
      <section
        className="summary-view is-compact"
        aria-labelledby="summary-title"
      >
        <details className="summary-compact">
          <summary>
            <h2 id="summary-title" className="summary-compact-title">
              Branch creation vs. point reads
            </h2>
            <span className="summary-notice" role="status">
              {noPlotMessage(group, visible)}
            </span>
            <span className="summary-compact-toggle">
              See available measurements
            </span>
          </summary>
          <div className="summary-compact-body">
            {picker}
            {measurements}
          </div>
        </details>
      </section>
    );
  }

  return (
    <section className="summary-view" aria-labelledby="summary-title">
      <header className="micro-sheet-head">
        <div>
          <h2 id="summary-title" className="dataops-title">
            Branch creation vs. point reads
          </h2>
        </div>
      </header>
      <div className="summary-body">
        {picker}
        <div className="summary-layout">
          <SummaryPlot
            plotted={plotted}
            statistic={statistic}
            activeSource={activeSource}
            onActiveSource={setActiveSource}
          />
          {measurements}
        </div>
        <p className="scroll-hint" hidden={!valuesOverflow}>
          Scroll to see all {visible.length} databases.
        </p>
      </div>
    </section>
  );
}

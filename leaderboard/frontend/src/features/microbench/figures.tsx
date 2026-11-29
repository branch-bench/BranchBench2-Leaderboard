import {
  MARKER_RADIUS_MAX,
  MARKER_RADIUS_MIN,
  type Figure3PanelData,
  type Figure4Data,
  type LegendEntry,
} from './figure-data';
import {
  buildLatencyScale,
  buildParallelKScale,
  buildStorageScale,
} from './figure-scales';
import {
  ColumnTicks,
  MarkerGraphic,
  PlotAxes,
  plotFrame,
  RowTicks,
  SeriesMarks,
  useRovingMarkers,
} from './figure-svg';
import {
  axisBytesText,
  axisLatencyText,
  conditionValue,
  count,
  latencyText,
  storageText,
} from './format';
import { STATISTICS } from './stats';

const SIZE_KEY_RADII = [0, 1, 2, 3].map(
  (step) =>
    MARKER_RADIUS_MIN + (step * (MARKER_RADIUS_MAX - MARKER_RADIUS_MIN)) / 3,
);

const MINI_W = 116;
const MINI_H = 42;
const MINI_LEFT = 8;
const MINI_RIGHT = MINI_W - 8;
const MINI_TOP = 6;
const MINI_BOTTOM = MINI_H - 6;

function MiniEmptyGraphic() {
  return (
    <svg
      className="micro-mini-svg"
      viewBox={`0 0 ${MINI_W} ${MINI_H}`}
      aria-hidden="true"
      focusable="false"
    >
      <line
        className="micro-mini-empty-line"
        x1={MINI_LEFT}
        x2={MINI_RIGHT}
        y1={MINI_H / 2}
        y2={MINI_H / 2}
      />
    </svg>
  );
}

function MiniSeriesPaths({
  series,
}: {
  series: readonly {
    readonly key: string;
    readonly color: string;
    readonly shape: Figure3PanelData['series'][number]['style']['shape'];
    readonly dashed: boolean;
    readonly hollow: boolean;
    readonly coords: readonly { readonly x: number; readonly y: number }[];
  }[];
}) {
  return (
    <>
      {series.map((entry) => {
        const first = entry.coords[0];
        const last = entry.coords[entry.coords.length - 1];
        if (!first || !last) return null;
        return (
          <g key={entry.key}>
            {entry.coords.length >= 2 && (
              <path
                className="micro-mini-path"
                d={entry.coords
                  .map(
                    ({ x, y }, idx) =>
                      `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`,
                  )
                  .join(' ')}
                stroke={entry.color}
                strokeDasharray={entry.dashed ? '3 2' : undefined}
              />
            )}
            {entry.coords.length >= 2 && (
              <MarkerGraphic
                shape={entry.shape}
                cx={first.x}
                cy={first.y}
                r={1.9}
                color={entry.color}
                hollow={entry.hollow}
              />
            )}
            <MarkerGraphic
              shape={entry.shape}
              cx={last.x}
              cy={last.y}
              r={entry.coords.length >= 2 ? 2.9 : 2.5}
              color={entry.color}
              hollow={entry.hollow}
            />
          </g>
        );
      })}
    </>
  );
}

/** Decorative sparkline preview of a single-client latency-vs-storage sweep for the 1x8 Overview strip. */
export function MiniTradeoffPlot({
  data,
  sharedLatencyValues,
}: {
  data: Figure3PanelData;
  sharedLatencyValues?: readonly number[];
}) {
  const allPoints = data.series.flatMap((entry) => entry.points);
  if (!allPoints.length) return <MiniEmptyGraphic />;

  const yScale = buildLatencyScale(
    sharedLatencyValues && sharedLatencyValues.length > 0
      ? sharedLatencyValues
      : allPoints.map((point) => point.latencySec),
    [MINI_BOTTOM, MINI_TOP],
    3,
  );
  const xScale = buildStorageScale(
    allPoints.map((point) => point.storageBytes),
    [MINI_LEFT, MINI_RIGHT],
    3,
  );
  const zeroX = xScale.hasZeroLine ? xScale.map(0) : null;

  return (
    <svg
      className="micro-mini-svg"
      viewBox={`0 0 ${MINI_W} ${MINI_H}`}
      aria-hidden="true"
      focusable="false"
    >
      <line
        className="micro-mini-rule"
        x1={MINI_LEFT}
        x2={MINI_RIGHT}
        y1={MINI_H / 2}
        y2={MINI_H / 2}
      />
      {zeroX !== null && (
        <line
          className="micro-mini-zero"
          x1={zeroX}
          x2={zeroX}
          y1={MINI_TOP}
          y2={MINI_BOTTOM}
        />
      )}
      <MiniSeriesPaths
        series={data.series.map((entry) => ({
          key: entry.key,
          color: entry.style.color,
          shape: entry.style.shape,
          dashed: entry.style.dashed,
          hollow: entry.style.hollow,
          coords: entry.points.map((point) => ({
            x: xScale.map(point.storageBytes),
            y: yScale.map(point.latencySec),
          })),
        }))}
      />
    </svg>
  );
}

/** Decorative sparkline preview of concurrent branch deletion for the 1x8 Overview strip. */
export function MiniConcurrentDeletePlot({ data }: { data: Figure4Data }) {
  const allPoints = data.series.flatMap((entry) => entry.points);
  if (!allPoints.length) return <MiniEmptyGraphic />;

  const xScale = buildParallelKScale(data.kValues, [MINI_LEFT, MINI_RIGHT]);
  const yScale = buildLatencyScale(
    allPoints.map((point) => point.latencySec),
    [MINI_BOTTOM, MINI_TOP],
    3,
  );

  return (
    <svg
      className="micro-mini-svg"
      viewBox={`0 0 ${MINI_W} ${MINI_H}`}
      aria-hidden="true"
      focusable="false"
    >
      <line
        className="micro-mini-rule"
        x1={MINI_LEFT}
        x2={MINI_RIGHT}
        y1={MINI_H / 2}
        y2={MINI_H / 2}
      />
      <MiniSeriesPaths
        series={data.series.map((entry) => ({
          key: entry.key,
          color: entry.style.color,
          shape: entry.style.shape,
          dashed: entry.style.dashed,
          hollow: entry.style.hollow,
          coords: entry.points.map((point) => ({
            x: xScale.map(point.k),
            y: yScale.map(point.latencySec),
          })),
        }))}
      />
    </svg>
  );
}

export function SeriesLegend({
  entries,
  showSizeKey = false,
}: {
  entries: readonly LegendEntry[];
  showSizeKey?: boolean;
}) {
  if (!entries.length && !showSizeKey) return null;
  return (
    <div className="micro-fig-legend" role="group" aria-label="Series key">
      <ul className="micro-fig-series-list">
        {entries.map((entry) => (
          <li key={entry.key} className="micro-fig-series-item">
            <svg
              className="micro-fig-swatch"
              viewBox="0 0 28 14"
              width="28"
              height="14"
              aria-hidden="true"
            >
              <line
                x1="2"
                x2="26"
                y1="7"
                y2="7"
                stroke={entry.style.color}
                strokeWidth="1.75"
                strokeDasharray={entry.style.dashed ? '4 2.5' : undefined}
              />
              <MarkerGraphic
                shape={entry.style.shape}
                cx={14}
                cy={7}
                r={4.2}
                color={entry.style.color}
                hollow={entry.style.hollow}
              />
            </svg>
            <span>{entry.label}</span>
          </li>
        ))}
      </ul>
      {showSizeKey && (
        <div className="micro-fig-legend-meta">
          <span className="micro-fig-size-key">
            <svg viewBox="0 0 58 16" width="58" height="16" aria-hidden="true">
              {SIZE_KEY_RADII.map((radius, idx) => (
                <circle
                  key={idx}
                  cx={6 + idx * 14.5}
                  cy={8}
                  r={radius}
                  className="micro-fig-size-dot"
                />
              ))}
            </svg>
            <span>Marker grows with the condition</span>
          </span>
        </div>
      )}
    </div>
  );
}

/** Flat, borderless latency-vs-storage scatter-path SVG for one single-client condition. */
export function LatencyStoragePlot({
  data,
  sharedLatencyValues,
  compact = false,
  hoverValue = null,
  onHoverValue,
}: {
  data: Figure3PanelData;
  sharedLatencyValues?: readonly number[];
  compact?: boolean;
  hoverValue?: number | null;
  onHoverValue?: (value: number | null) => void;
}) {
  const { axis, meta, statistic, series, omittedUnmeasuredStorage } = data;
  const statLabel = STATISTICS[statistic];
  const allPoints = series.flatMap((entry) => entry.points);
  const roving = useRovingMarkers(allPoints.length);

  if (!allPoints.length) {
    return (
      <div className="micro-fig-empty" role="status">
        {omittedUnmeasuredStorage > 0
          ? 'Storage not measured for this condition.'
          : 'No measured latency and storage points for this condition.'}
      </div>
    );
  }

  const frame = plotFrame(compact ? 330 : 380, compact ? 186 : 194, 58);
  const yScale = buildLatencyScale(
    sharedLatencyValues && sharedLatencyValues.length > 0
      ? sharedLatencyValues
      : allPoints.map((point) => point.latencySec),
    [frame.bottom, frame.top],
    4,
  );
  const xScale = buildStorageScale(
    allPoints.map((point) => point.storageBytes),
    [frame.left, frame.right],
    3,
  );
  const zeroX = xScale.hasZeroLine ? xScale.map(0) : null;

  return (
    <svg
      className="micro-fig-svg"
      viewBox={`0 0 ${frame.width} ${frame.height}`}
      role="group"
      aria-label={`${meta.verb} ${meta.titleLabel}: scatter-path plot of ${statistic} latency (log scale) against signed median immediate storage overhead (${xScale.kind} scale) across ${count(series.length, 'series')}.`}
    >
      <RowTicks
        frame={frame}
        ticks={yScale.ticks}
        map={yScale.map}
        format={axisLatencyText}
      />
      <ColumnTicks
        frame={frame}
        ticks={xScale.ticks}
        map={xScale.map}
        format={axisBytesText}
        fitEnds
      />
      {zeroX !== null && (
        <line
          className="micro-fig-zero"
          x1={zeroX}
          x2={zeroX}
          y1={frame.top}
          y2={frame.bottom}
        />
      )}
      {zeroX !== null && xScale.hasNegative && (
        <>
          <text
            className="micro-fig-dir"
            x={zeroX - 5}
            y={frame.top + 10}
            textAnchor="end"
          >
            frees
          </text>
          <text
            className="micro-fig-dir"
            x={zeroX + 5}
            y={frame.top + 10}
            textAnchor="start"
          >
            adds
          </text>
        </>
      )}
      <PlotAxes
        frame={frame}
        xLabel="Storage Overhead"
        yLabel={`${statLabel} latency`}
      />
      <SeriesMarks
        roving={roving}
        hoverValue={hoverValue}
        onHoverValue={onHoverValue}
        series={series.map((entry) => ({
          key: entry.key,
          style: entry.style,
          marks: entry.points.map((point) => {
            const valueText = conditionValue(axis, point.value);
            const latText = latencyText(point.latencySec);
            const stoText = storageText(point.storageBytes);
            return {
              value: point.value,
              x: xScale.map(point.storageBytes),
              y: yScale.map(point.latencySec),
              r: point.radius,
              title: `${entry.label}, ${axis.label}: ${valueText}. ${statLabel} latency ${latText}, median storage overhead ${stoText}`,
              tip: () => (
                <>
                  <b>{entry.label}</b>
                  {meta.titleLabel}: {valueText}. {statLabel} latency {latText},
                  storage overhead {stoText}.
                </>
              ),
            };
          }),
        }))}
      />
    </svg>
  );
}

/** Flat, borderless log-log batch wall-clock plot for concurrent branch deletion. */
export function ConcurrentDeletePlot({
  data,
  compact = false,
  hoverValue = null,
  onHoverValue,
}: {
  data: Figure4Data;
  compact?: boolean;
  hoverValue?: number | null;
  onHoverValue?: (value: number | null) => void;
}) {
  const statLabel = STATISTICS[data.statistic];
  const allPoints = data.series.flatMap((entry) => entry.points);
  const roving = useRovingMarkers(allPoints.length);

  if (!allPoints.length) {
    return (
      <div className="micro-fig-empty" role="status">
        No concurrent delete measurements are recorded in this selection.
      </div>
    );
  }

  const frame = plotFrame(compact ? 330 : 520, compact ? 186 : 214, 60);
  const xScale = buildParallelKScale(data.kValues, [frame.left, frame.right]);
  const yScale = buildLatencyScale(
    allPoints.map((point) => point.latencySec),
    [frame.bottom, frame.top],
    compact ? 4 : 5,
  );

  return (
    <svg
      className="micro-fig-svg"
      viewBox={`0 0 ${frame.width} ${frame.height}`}
      role="group"
      aria-label={`Log-log line chart of ${data.statistic} batch wall-clock elapsed time against k branches deleted at once (${data.kValues.join(', ')}) across ${count(data.series.length, 'series')}.`}
    >
      <RowTicks
        frame={frame}
        ticks={yScale.ticks}
        map={yScale.map}
        format={axisLatencyText}
      />
      <ColumnTicks
        frame={frame}
        ticks={xScale.ticks}
        map={xScale.map}
        format={String}
      />
      <PlotAxes
        frame={frame}
        xLabel="Branches deleted at once (log)"
        yLabel={
          data.statistic === 'mean'
            ? 'Mean batch wall-clock'
            : 'Batch wall-clock'
        }
      />
      <SeriesMarks
        roving={roving}
        hoverValue={hoverValue}
        onHoverValue={onHoverValue}
        series={data.series.map((entry) => ({
          key: entry.key,
          style: entry.style,
          marks: entry.points.map((point) => {
            const latText = latencyText(point.latencySec);
            return {
              value: point.k,
              x: xScale.map(point.k),
              y: yScale.map(point.latencySec),
              r: 4.3,
              title: `${entry.label}, k = ${point.k} branches deleted at once. ${statLabel} batch wall-clock ${latText}`,
              tip: () => (
                <>
                  <b>{entry.label}</b>k = {point.k} branches deleted at once.{' '}
                  {statLabel} batch wall-clock {latText}.
                </>
              ),
            };
          }),
        }))}
      />
    </svg>
  );
}

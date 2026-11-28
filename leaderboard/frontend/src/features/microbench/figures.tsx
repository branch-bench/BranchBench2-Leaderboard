import { scaleLog, scaleSymlog } from 'd3-scale';
import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTip } from '../../components/tip';
import { branchModeLabel, capitalize } from '../../domain/format';
import {
  axisBytesText,
  axisLatencyText,
  compactConditionValue,
  conditionValue,
  count,
  latencyText,
  storageText,
} from './format';
import {
  branchLatency,
  branchStorageMedian,
  cellKey,
  isOkBranchPoint,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import {
  axisKey,
  BRANCH_OPERATIONS,
  CONCURRENT_DELETE_AXIS,
  FIGURE_3_HIGHLIGHTED_KEYS,
  isSingleClientPaperAxis,
  PAPER_SINGLE_CLIENT_AXES,
  paperAxisMetaByKey,
  type PaperAxisMeta,
} from './operations';

export const FIGURE_3_VIEW_HIGHLIGHTED = '' as const;
export const MARKER_RADIUS_MIN = 2.5;
export const MARKER_RADIUS_MAX = 6.5;

export type MarkerShape =
  | 'circle'
  | 'square'
  | 'triangle'
  | 'diamond'
  | 'triangle-down'
  | 'pentagon'
  | 'hexagon';

export interface FigureSeriesStyle {
  readonly color: string;
  readonly shape: MarkerShape;
  readonly dashed: boolean;
  readonly hollow: boolean;
}

export interface Figure3Point {
  readonly value: number;
  readonly conditionIndex: number;
  readonly radius: number;
  readonly latencySec: number;
  readonly storageBytes: number;
  readonly measurement: Measurement;
}

export interface Figure3Series {
  readonly key: string;
  readonly label: string;
  readonly nativeOnly: boolean;
  readonly style: FigureSeriesStyle;
  readonly points: readonly Figure3Point[];
}

export interface Figure3PanelData {
  readonly axis: VerbAxis;
  readonly meta: PaperAxisMeta;
  readonly series: readonly Figure3Series[];
  readonly omittedUnmeasuredStorage: number;
}

export interface Figure4Point {
  readonly k: number;
  readonly latencySec: number;
  readonly measurement: Measurement;
}

export interface Figure4Series {
  readonly key: string;
  readonly label: string;
  readonly nativeOnly: boolean;
  readonly style: FigureSeriesStyle;
  readonly points: readonly Figure4Point[];
}

export interface Figure4Data {
  readonly kValues: readonly number[];
  readonly series: readonly Figure4Series[];
}

export interface ContinuousScaleResult {
  readonly map: (value: number) => number;
  readonly ticks: readonly number[];
  readonly domain: readonly [number, number];
}

export interface StorageScaleResult extends ContinuousScaleResult {
  readonly kind: 'log' | 'symlog';
  readonly hasZeroLine: boolean;
  readonly hasNegative: boolean;
}

/** Paper system palette (defined as :root tokens in styles.css, adapted from plot_micro_tradeoff.py). */
const SYSTEM_COLORS: Readonly<Record<string, string>> = {
  doltgres: 'var(--series-doltgres)',
  dolt: 'var(--series-dolt)',
  chronos: 'var(--series-chronos)',
  matrixone: 'var(--series-matrixone)',
  file_copy: 'var(--series-file-copy)',
  'postgresql (file_copy)': 'var(--series-file-copy)',
  seekdb: 'var(--series-seekdb)',
  neon: 'var(--series-neon)',
};

const FALLBACK_COLORS = [
  'var(--series-doltgres)',
  'var(--series-neon)',
  'var(--series-chronos)',
  'var(--series-seekdb)',
  'var(--series-matrixone)',
  'var(--series-dolt)',
  'var(--series-file-copy)',
] as const;

const SYSTEM_SHAPES: Readonly<Record<string, MarkerShape>> = {
  doltgres: 'circle',
  dolt: 'square',
  chronos: 'triangle',
  matrixone: 'diamond',
  file_copy: 'triangle-down',
  'postgresql (file_copy)': 'triangle-down',
  seekdb: 'pentagon',
  neon: 'hexagon',
};

const FALLBACK_SHAPES: readonly MarkerShape[] = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'triangle-down',
  'pentagon',
  'hexagon',
];

const LATENCY_CANDIDATES: readonly number[] = [
  0.0001, 0.001, 0.01, 0.1, 1, 10, 100, 1000,
];

const BYTE_CANDIDATES: readonly number[] = Array.from(
  { length: 41 },
  (_, exp) => 2 ** exp,
);

const SYMLOG_CONSTANT_BYTES = 1024;

export function markerRadius(
  conditionIndex: number,
  totalValues: number,
): number {
  if (totalValues <= 1) return MARKER_RADIUS_MAX;
  const clamped = Math.max(0, Math.min(totalValues - 1, conditionIndex));
  return (
    MARKER_RADIUS_MIN +
    ((MARKER_RADIUS_MAX - MARKER_RADIUS_MIN) * clamped) / (totalValues - 1)
  );
}

export function seriesStyle(
  column: SystemColumn,
  index: number,
): FigureSeriesStyle {
  const normalized = column.record.system.trim().toLowerCase();
  return {
    color:
      SYSTEM_COLORS[normalized] ??
      FALLBACK_COLORS[index % FALLBACK_COLORS.length],
    shape:
      SYSTEM_SHAPES[normalized] ??
      FALLBACK_SHAPES[index % FALLBACK_SHAPES.length],
    dashed: column.record.native_only,
    hollow: column.record.native_only,
  };
}

export function seriesLabel(
  column: SystemColumn,
  allColumns: readonly SystemColumn[],
): string {
  const { record } = column;
  const duplicates = allColumns.filter(
    (other) =>
      other.record.system === record.system &&
      other.record.native_only === record.native_only,
  ).length;
  const mode = branchModeLabel(record.native_only);
  const suffix =
    duplicates > 1 ? `, ${record.machine}, ${record.reps} reps` : '';
  return `${record.system} (${mode}${suffix})`;
}

/** Pick evenly spaced candidate ticks bracketing [lo, hi]. */
function bracketTicks(
  candidates: readonly number[],
  lo: number,
  hi: number,
  maxTicks: number,
): readonly number[] {
  let iLo = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    if (candidates[i] <= lo) iLo = i;
  }
  let iHi = candidates.length - 1;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (candidates[i] >= hi) iHi = i;
  }
  if (iLo === iHi) {
    iLo = Math.max(0, iLo - 1);
    iHi = Math.min(candidates.length - 1, iHi + 1);
  }
  const limit = Math.max(2, maxTicks);
  for (let step = 1; step < candidates.length; step += 1) {
    let best: { waste: number; first: number; last: number } | null = null;
    for (let phase = 0; phase < step; phase += 1) {
      const remLo = (((iLo - phase) % step) + step) % step;
      const first = iLo - remLo;
      const remHi = (((phase - iHi) % step) + step) % step;
      const last = iHi + remHi;
      if (first < 0 || last >= candidates.length) continue;
      const tickCount = Math.floor((last - first) / step) + 1;
      if (tickCount <= limit) {
        const waste = iLo - first + (last - iHi);
        if (!best || waste < best.waste) best = { waste, first, last };
      }
    }
    if (best) {
      const out: number[] = [];
      for (let i = best.first; i <= best.last; i += step)
        out.push(candidates[i]);
      return out;
    }
  }
  return iLo === iHi ? [candidates[iLo]] : [candidates[iLo], candidates[iHi]];
}

/** Log10 scale (via d3-scale) for positive median latencies in seconds using paper base-10 decades. */
export function buildLatencyScale(
  values: readonly number[],
  range: readonly [number, number],
  maxTicks = 4,
): ContinuousScaleResult {
  const positive = values.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const lo = positive.length ? Math.min(...positive) : 0.001;
  const hi = positive.length ? Math.max(...positive) : 1;
  const ticks = bracketTicks(LATENCY_CANDIDATES, lo, hi, maxTicks);
  const domainLo = Math.min(ticks[0], lo) / 1.35;
  const domainHi = Math.max(ticks[ticks.length - 1], hi) * 1.35;
  const scale = scaleLog()
    .base(10)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    map: (value) => scale(value),
    ticks,
    domain: [domainLo, domainHi],
  };
}

/**
 * Signed storage scale (via d3-scale): base-2 `scaleLog` when every value is positive,
 * otherwise `scaleSymlog` (constant = 1 KB) preserving zero and negative freed storage.
 */
export function buildStorageScale(
  values: readonly number[],
  range: readonly [number, number],
  maxTicks = 3,
): StorageScaleResult {
  const finite = values.filter((value) => Number.isFinite(value));
  const minVal = finite.length ? Math.min(...finite) : 0;
  const maxVal = finite.length ? Math.max(...finite) : 0;

  if (finite.length > 0 && minVal > 0) {
    const ticks = bracketTicks(BYTE_CANDIDATES, minVal, maxVal, maxTicks);
    const domainLo = Math.min(ticks[0], minVal) / 1.5;
    const domainHi = Math.max(ticks[ticks.length - 1], maxVal) * 1.5;
    const scale = scaleLog()
      .base(2)
      .domain([domainLo, domainHi])
      .range([range[0], range[1]]);
    return {
      kind: 'log',
      map: (value) => scale(value),
      ticks,
      hasZeroLine: false,
      hasNegative: false,
      domain: [domainLo, domainHi],
    };
  }

  const posMax = Math.max(0, ...finite);
  const negMax = Math.max(0, ...finite.map((value) => -value));
  let ticks: number[];
  let domainLo: number;
  let domainHi: number;

  if (posMax === 0 && negMax === 0) {
    ticks = [0, 4096];
    domainLo = -512;
    domainHi = 4096 * 1.6;
  } else {
    const sideTicks = (extreme: number, stepExp: number): number[] => {
      if (extreme <= 0) return [];
      let top =
        2 ** Math.ceil(Math.log2(Math.max(extreme, 2 * SYMLOG_CONSTANT_BYTES)));
      const out: number[] = [];
      const divisor = 2 ** stepExp;
      while (top >= 2 * SYMLOG_CONSTANT_BYTES) {
        out.push(top);
        if (top / divisor < 2 * SYMLOG_CONSTANT_BYTES) break;
        top = Math.floor(top / divisor);
      }
      return out.sort((left, right) => left - right);
    };

    const tickCap = Math.max(3, maxTicks);
    let pos: number[] = [];
    let neg: number[] = [];
    for (let stepExp = 1; stepExp <= 40; stepExp += 1) {
      pos = sideTicks(posMax, stepExp);
      neg = sideTicks(negMax, stepExp);
      if (pos.length + neg.length + 1 <= tickCap) break;
    }
    ticks = [
      ...neg
        .slice()
        .reverse()
        .map((t) => -t),
      0,
      ...pos,
    ];
    domainLo = neg.length
      ? -Math.max(neg[neg.length - 1], negMax) * 1.6
      : -SYMLOG_CONSTANT_BYTES;
    domainHi = pos.length
      ? Math.max(pos[pos.length - 1], posMax) * 1.6
      : SYMLOG_CONSTANT_BYTES;
  }

  const scale = scaleSymlog()
    .constant(SYMLOG_CONSTANT_BYTES)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    kind: 'symlog',
    map: (value) => scale(value),
    ticks,
    hasZeroLine: true,
    hasNegative: negMax > 0,
    domain: [domainLo, domainHi],
  };
}

/** Log2 scale (via d3-scale) for Figure 4's k concurrent branches deleted at once. */
export function buildParallelKScale(
  kValues: readonly number[],
  range: readonly [number, number],
): ContinuousScaleResult {
  const positive = kValues.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const ticks = positive.length ? [...positive].sort((a, b) => a - b) : [1, 32];
  const domainLo = ticks[0] / 1.35;
  const domainHi = ticks[ticks.length - 1] * 1.35;
  const scale = scaleLog()
    .base(2)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    map: (value) => scale(value),
    ticks,
    domain: [domainLo, domainHi],
  };
}

/** Resolve a paper axis from the engine grid, or construct its canonical definition when absent. */
export function resolvePaperAxis(
  key: string,
  grid: readonly VerbAxis[],
): VerbAxis | null {
  const meta = paperAxisMetaByKey(key);
  if (!meta) return null;
  const match = grid.find((axis) => axisKey(axis) === key);
  if (match) return match;
  return {
    verb: meta.verb,
    name: meta.name,
    label: meta.defaultLabel,
    values: meta.defaultValues,
  };
}

/**
 * Extract Figure 3 scatter-path series for one single-client paper axis.
 * Strictly locked to Median latency and signed median immediate storage overhead.
 * Omits points where storage is unmeasured (never plots unmeasured storage at 0 B).
 */
export function buildFigure3Panel(
  axis: VerbAxis,
  measurements: readonly Measurement[],
  columns: readonly SystemColumn[],
): Figure3PanelData {
  const meta = paperAxisMetaByKey(axisKey(axis));
  if (!meta || !isSingleClientPaperAxis(axis)) {
    return {
      axis,
      meta: meta ?? {
        key: axisKey(axis),
        verb: 'branch',
        name: axis.name,
        conditionLabel: axis.label,
        kind: 'single-client',
        defaultValues: axis.values,
        defaultLabel: axis.label,
      },
      series: [],
      omittedUnmeasuredStorage: 0,
    };
  }

  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  let omittedUnmeasuredStorage = 0;
  const series: Figure3Series[] = [];

  columns.forEach((column, columnIndex) => {
    const points: Figure3Point[] = [];
    axis.values.forEach((value, conditionIndex) => {
      const key = `${column.key}\u0000${axis.verb}\u0000${axis.name}\u0000${value}`;
      const measurement = byCell.get(key);
      if (!measurement || !isOkBranchPoint(measurement.point)) return;
      // Figure 3 is strictly locked to the paper's Median latency (§5.3).
      const latencySec = branchLatency(measurement.point).median;
      if (
        latencySec === null ||
        !Number.isFinite(latencySec) ||
        latencySec <= 0
      )
        return;
      const storageBytes = branchStorageMedian(
        measurement.record,
        measurement.point,
      );
      if (storageBytes === null) {
        omittedUnmeasuredStorage += 1;
        return;
      }
      points.push({
        value,
        conditionIndex,
        radius: markerRadius(conditionIndex, axis.values.length),
        latencySec,
        storageBytes,
        measurement,
      });
    });
    if (points.length > 0) {
      series.push({
        key: column.key,
        label: seriesLabel(column, columns),
        nativeOnly: column.record.native_only,
        style: seriesStyle(column, columnIndex),
        points,
      });
    }
  });

  return { axis, meta, series, omittedUnmeasuredStorage };
}

/**
 * Extract Figure 4 concurrent branch deletion (`delete:parallel`) series.
 * Strictly locked to Median batch wall-clock latency across timed repetitions.
 */
export function buildFigure4Data(
  measurements: readonly Measurement[],
  columns: readonly SystemColumn[],
  grid: readonly VerbAxis[],
): Figure4Data {
  const axis = resolvePaperAxis(CONCURRENT_DELETE_AXIS.key, grid)!;
  const byCell = new Map(
    measurements.map((measurement) => [cellKey(measurement), measurement]),
  );
  const series: Figure4Series[] = [];

  columns.forEach((column, columnIndex) => {
    const points: Figure4Point[] = [];
    for (const k of axis.values) {
      if (k <= 0) continue;
      const key = `${column.key}\u0000${axis.verb}\u0000${axis.name}\u0000${k}`;
      const measurement = byCell.get(key);
      if (!measurement || !isOkBranchPoint(measurement.point)) continue;
      // Figure 4 is strictly locked to the paper's Median batch wall-clock latency.
      const latencySec = branchLatency(measurement.point).median;
      if (
        latencySec === null ||
        !Number.isFinite(latencySec) ||
        latencySec <= 0
      )
        continue;
      points.push({ k, latencySec, measurement });
    }
    if (points.length > 0) {
      series.push({
        key: column.key,
        label: seriesLabel(column, columns),
        nativeOnly: column.record.native_only,
        style: seriesStyle(column, columnIndex),
        points,
      });
    }
  });

  return { kValues: axis.values, series };
}

function polygonPoints(
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  startAngleDeg: number,
): string {
  return Array.from({ length: sides }, (_, idx) => {
    const rad = ((startAngleDeg + (360 * idx) / sides) * Math.PI) / 180;
    return `${(cx + radius * Math.cos(rad)).toFixed(2)},${(cy + radius * Math.sin(rad)).toFixed(2)}`;
  }).join(' ');
}

type TipTargetProps = ReturnType<ReturnType<typeof useTip>['target']>;

function MarkerGraphic({
  shape,
  cx,
  cy,
  r,
  fill,
  stroke,
  strokeWidth,
}: {
  shape: MarkerShape;
  cx: number;
  cy: number;
  r: number;
  fill: string;
  stroke: string;
  strokeWidth: number;
}) {
  switch (shape) {
    case 'circle':
      return (
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case 'square': {
      const half = r * 0.88;
      return (
        <rect
          x={cx - half}
          y={cy - half}
          width={half * 2}
          height={half * 2}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    }
    case 'triangle':
      return (
        <polygon
          points={polygonPoints(cx, cy, r * 1.15, 3, -90)}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case 'diamond':
      return (
        <polygon
          points={polygonPoints(cx, cy, r * 1.2, 4, -90)}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case 'triangle-down':
      return (
        <polygon
          points={polygonPoints(cx, cy, r * 1.15, 3, 90)}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case 'pentagon':
      return (
        <polygon
          points={polygonPoints(cx, cy, r * 1.1, 5, -90)}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    case 'hexagon':
      return (
        <polygon
          points={polygonPoints(cx, cy, r * 1.1, 6, -30)}
          fill={fill}
          stroke={stroke}
          strokeWidth={strokeWidth}
        />
      );
    default: {
      const exhaustive: never = shape;
      return exhaustive;
    }
  }
}

/** Collect all plotted median latency values across Figure 3 panels for a shared Y-axis scale. */
export function sharedFigure3LatencyValues(
  panels: readonly Figure3PanelData[],
): readonly number[] {
  return panels.flatMap((panel) =>
    panel.series.flatMap((entry) =>
      entry.points.map((point) => point.latencySec),
    ),
  );
}

/** Roving tabindex state for one SVG panel: one Tab stop per panel, arrows and Home/End move between markers. */
function useRovingMarkers(markerCount: number) {
  const [activeIndex, setActiveIndex] = useState(0);
  const markerRefs = useRef<(SVGGElement | null)[]>([]);
  const safeActive =
    markerCount > 0 ? Math.min(activeIndex, markerCount - 1) : 0;

  const focusMarker = (nextIndex: number) => {
    if (markerCount <= 0) return;
    const wrapped = ((nextIndex % markerCount) + markerCount) % markerCount;
    setActiveIndex(wrapped);
    markerRefs.current[wrapped]?.focus();
  };

  const onKeyDown = (index: number, event: KeyboardEvent<SVGGElement>) => {
    if (markerCount <= 1) return;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault();
        focusMarker(index + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault();
        focusMarker(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        focusMarker(0);
        break;
      case 'End':
        event.preventDefault();
        focusMarker(markerCount - 1);
        break;
      default:
        break;
    }
  };

  return {
    activeIndex: safeActive,
    setRef: (index: number) => (node: SVGGElement | null) => {
      markerRefs.current[index] = node;
    },
    onActivate: (index: number) => setActiveIndex(index),
    onKeyDown,
  };
}

function Marker({
  shape,
  cx,
  cy,
  r,
  color,
  hollow,
  title,
  tipTarget,
  tabIndex = 0,
  markerRef,
  onActivate,
  onKeyDown,
}: {
  shape: MarkerShape;
  cx: number;
  cy: number;
  r: number;
  color: string;
  hollow: boolean;
  title?: string;
  tipTarget?: TipTargetProps;
  tabIndex?: number;
  markerRef?: (node: SVGGElement | null) => void;
  onActivate?: () => void;
  onKeyDown?: (event: KeyboardEvent<SVGGElement>) => void;
}) {
  const fill = hollow ? 'var(--paper)' : color;
  const stroke = hollow ? color : 'var(--paper)';
  const strokeWidth = hollow ? 1.75 : 1.1;
  const graphic = (
    <MarkerGraphic
      shape={shape}
      cx={cx}
      cy={cy}
      r={r}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
    />
  );
  if (!title || !tipTarget) return graphic;
  return (
    <g
      ref={markerRef}
      className="micro-fig-marker"
      tabIndex={tabIndex}
      role="img"
      aria-label={title}
      onPointerEnter={tipTarget.onPointerEnter}
      onPointerDown={tipTarget.onPointerDown}
      onPointerLeave={tipTarget.onPointerLeave}
      onBlur={tipTarget.onBlur}
      onFocus={(event) => {
        onActivate?.();
        tipTarget.onFocus(event);
      }}
      onKeyDown={onKeyDown}
      onClick={(event) => {
        onActivate?.();
        event.currentTarget.focus();
      }}
    >
      <title>{title}</title>
      <circle
        className="micro-fig-hit"
        cx={cx}
        cy={cy}
        r={Math.max(r + 5, 10)}
      />
      {graphic}
    </g>
  );
}

function SeriesLegend({
  entries,
  showSizeKey = false,
}: {
  entries: readonly {
    readonly key: string;
    readonly label: string;
    readonly style: FigureSeriesStyle;
  }[];
  showSizeKey?: boolean;
}) {
  if (!entries.length && !showSizeKey) return null;
  const sizeRadii = [
    MARKER_RADIUS_MIN,
    MARKER_RADIUS_MIN + (MARKER_RADIUS_MAX - MARKER_RADIUS_MIN) / 3,
    MARKER_RADIUS_MIN + (2 * (MARKER_RADIUS_MAX - MARKER_RADIUS_MIN)) / 3,
    MARKER_RADIUS_MAX,
  ];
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
              <Marker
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
        <span className="micro-fig-size-key">
          <svg viewBox="0 0 58 16" width="58" height="16" aria-hidden="true">
            {sizeRadii.map((radius, idx) => (
              <circle
                key={idx}
                cx={6 + idx * 14.5}
                cy={8}
                r={radius}
                className="micro-fig-size-dot"
              />
            ))}
          </svg>
          <span>marker grows with the condition</span>
        </span>
      )}
    </div>
  );
}

function Figure3Panel({
  data,
  letter,
  wide,
  sharedLatencyValues,
}: {
  data: Figure3PanelData;
  letter?: string;
  wide: boolean;
  sharedLatencyValues?: readonly number[];
}) {
  const tip = useTip();
  const { axis, meta, series, omittedUnmeasuredStorage } = data;
  const allPoints = series.flatMap((entry) => entry.points);
  const roving = useRovingMarkers(allPoints.length);
  const width = wide ? 560 : 340;
  const height = wide ? 290 : 220;
  const pad = { top: 18, right: 18, bottom: 44, left: 62 };
  const plotLeft = pad.left;
  const plotRight = width - pad.right;
  const plotTop = pad.top;
  const plotBottom = height - pad.bottom;

  const firstVal = axis.values[0];
  const lastVal = axis.values[axis.values.length - 1];
  const rangeNote =
    firstVal !== undefined && lastVal !== undefined
      ? `${meta.conditionLabel} ${compactConditionValue(axis, firstVal)} → ${compactConditionValue(axis, lastVal)}`
      : meta.conditionLabel;
  const titleText = `${letter ? `(${letter}) ` : ''}${capitalize(meta.verb)}`;

  if (!allPoints.length) {
    return (
      <figure className="micro-fig-panel">
        <div className="micro-fig-panel-head">
          <h3>{titleText}</h3>
          <span className="micro-fig-panel-cond">{rangeNote}</span>
        </div>
        <div className="micro-fig-empty" role="status">
          {omittedUnmeasuredStorage > 0
            ? 'Storage not measured for this condition.'
            : 'No measured latency and storage points for this condition.'}
        </div>
      </figure>
    );
  }

  const yScale = buildLatencyScale(
    sharedLatencyValues && sharedLatencyValues.length > 0
      ? sharedLatencyValues
      : allPoints.map((point) => point.latencySec),
    [plotBottom, plotTop],
    wide ? 5 : 4,
  );
  const xScale = buildStorageScale(
    allPoints.map((point) => point.storageBytes),
    [plotLeft, plotRight],
    wide ? 5 : 3,
  );
  const zeroX = xScale.hasZeroLine ? xScale.map(0) : null;
  const svgSummary = `${titleText} (${rangeNote}): Figure 3 scatter-path plot of median latency (log scale) against signed median immediate storage overhead (${xScale.kind} scale) across ${count(series.length, 'series')}.`;
  const seriesOffsets = series.reduce<number[]>((offsets, _, idx) => {
    offsets.push(
      idx === 0 ? 0 : offsets[idx - 1] + series[idx - 1].points.length,
    );
    return offsets;
  }, []);

  return (
    <figure className="micro-fig-panel">
      <div className="micro-fig-panel-head">
        <h3>{titleText}</h3>
        <span className="micro-fig-panel-cond">{rangeNote}</span>
      </div>
      <svg
        className="micro-fig-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="group"
        aria-label={svgSummary}
      >
        {yScale.ticks.map((tick) => {
          const y = yScale.map(tick);
          return (
            <g key={`y-${tick}`}>
              <line
                className="micro-fig-grid"
                x1={plotLeft}
                x2={plotRight}
                y1={y}
                y2={y}
              />
              <text
                className="micro-fig-tick"
                x={plotLeft - 7}
                y={y + 4}
                textAnchor="end"
              >
                {axisLatencyText(tick)}
              </text>
            </g>
          );
        })}
        {xScale.ticks.map((tick, index) => {
          const x = xScale.map(tick);
          const anchor =
            index === 0
              ? 'start'
              : index === xScale.ticks.length - 1
                ? 'end'
                : 'middle';
          return (
            <g key={`x-${tick}`}>
              <line
                className="micro-fig-grid"
                x1={x}
                x2={x}
                y1={plotTop}
                y2={plotBottom}
              />
              <text
                className="micro-fig-tick"
                x={x}
                y={plotBottom + 16}
                textAnchor={anchor}
              >
                {axisBytesText(tick)}
              </text>
            </g>
          );
        })}
        {zeroX !== null && (
          <line
            className="micro-fig-zero"
            x1={zeroX}
            x2={zeroX}
            y1={plotTop}
            y2={plotBottom}
          />
        )}
        {zeroX !== null && xScale.hasNegative && (
          <>
            <text
              className="micro-fig-dir"
              x={zeroX - 5}
              y={plotTop + 10}
              textAnchor="end"
            >
              ← frees
            </text>
            <text
              className="micro-fig-dir"
              x={zeroX + 5}
              y={plotTop + 10}
              textAnchor="start"
            >
              adds →
            </text>
          </>
        )}
        <line
          className="micro-fig-axis"
          x1={plotLeft}
          x2={plotLeft}
          y1={plotTop}
          y2={plotBottom}
        />
        <line
          className="micro-fig-axis"
          x1={plotLeft}
          x2={plotRight}
          y1={plotBottom}
          y2={plotBottom}
        />
        <text
          className="micro-fig-axis-label"
          x={(plotLeft + plotRight) / 2}
          y={height - 6}
          textAnchor="middle"
        >
          Storage Overhead
        </text>
        <text
          className="micro-fig-axis-label"
          x={14}
          y={(plotTop + plotBottom) / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${(plotTop + plotBottom) / 2})`}
        >
          Median latency
        </text>
        {series.map((entry, seriesIndex) => {
          const coords = entry.points.map((point) => ({
            point,
            x: xScale.map(point.storageBytes),
            y: yScale.map(point.latencySec),
          }));
          const path =
            coords.length >= 2
              ? coords
                  .map(
                    ({ x, y }, idx) =>
                      `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`,
                  )
                  .join(' ')
              : null;
          return (
            <g key={entry.key}>
              {path && (
                <path
                  className="micro-fig-path"
                  d={path}
                  stroke={entry.style.color}
                  strokeDasharray={entry.style.dashed ? '4 3' : undefined}
                />
              )}
              {coords.map(({ point, x, y }, pointIndex) => {
                const markerIndex = seriesOffsets[seriesIndex] + pointIndex;
                const valueText = conditionValue(axis, point.value);
                const latText = latencyText(point.latencySec);
                const stoText = storageText(point.storageBytes);
                const title = `${entry.label}, ${axis.label}: ${valueText} — Median latency ${latText}, Median storage overhead ${stoText}`;
                const tipContent = (): ReactNode => (
                  <>
                    <b>{entry.label}</b>
                    {axis.label}: {valueText}. Median latency {latText}, storage
                    overhead {stoText}.
                  </>
                );
                return (
                  <Marker
                    key={point.value}
                    shape={entry.style.shape}
                    cx={x}
                    cy={y}
                    r={point.radius}
                    color={entry.style.color}
                    hollow={entry.style.hollow}
                    title={title}
                    tipTarget={tip.target(tipContent)}
                    tabIndex={roving.activeIndex === markerIndex ? 0 : -1}
                    markerRef={roving.setRef(markerIndex)}
                    onActivate={() => roving.onActivate(markerIndex)}
                    onKeyDown={(event) => roving.onKeyDown(markerIndex, event)}
                  />
                );
              })}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function Figure3Section({
  measurements,
  columns,
  grid,
  figure3,
  onFigure3Change,
}: {
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  grid: readonly VerbAxis[];
  figure3?: string;
  onFigure3Change?: (next: string) => void;
}) {
  const selectId = useId();
  const [localView, setLocalView] = useState<string>(
    figure3 ?? FIGURE_3_VIEW_HIGHLIGHTED,
  );
  const rawView = onFigure3Change ? (figure3 ?? '') : localView;
  const selectedView = PAPER_SINGLE_CLIENT_AXES.some(
    (item) => item.key === rawView,
  )
    ? rawView
    : FIGURE_3_VIEW_HIGHLIGHTED;
  const setSelectedView = (next: string) => {
    const normalized = PAPER_SINGLE_CLIENT_AXES.some(
      (item) => item.key === next,
    )
      ? next
      : FIGURE_3_VIEW_HIGHLIGHTED;
    if (onFigure3Change) onFigure3Change(normalized);
    else setLocalView(normalized);
  };

  const isHighlighted = selectedView === FIGURE_3_VIEW_HIGHLIGHTED;
  const activeKeys: readonly string[] = isHighlighted
    ? FIGURE_3_HIGHLIGHTED_KEYS
    : [selectedView];
  const panels = activeKeys
    .map((key) => resolvePaperAxis(key, grid))
    .filter((axis): axis is VerbAxis => axis !== null)
    .map((axis) => buildFigure3Panel(axis, measurements, columns));
  const sharedLatencyValues = isHighlighted
    ? sharedFigure3LatencyValues(panels)
    : undefined;

  const legendEntries = new Map<
    string,
    {
      readonly key: string;
      readonly label: string;
      readonly style: FigureSeriesStyle;
    }
  >();
  for (const panel of panels) {
    for (const entry of panel.series) {
      if (!legendEntries.has(entry.key)) {
        legendEntries.set(entry.key, {
          key: entry.key,
          label: entry.label,
          style: entry.style,
        });
      }
    }
  }
  const omittedTotal = panels.reduce(
    (sum, panel) => sum + panel.omittedUnmeasuredStorage,
    0,
  );

  return (
    <section
      className="micro-fig-block"
      id="micro-figure-3"
      aria-labelledby="micro-fig3-title"
    >
      <div className="micro-fig-head">
        <div>
          <h2 id="micro-fig3-title">
            Figure 3: Median latency vs. storage overhead
          </h2>
          <p className="micro-fig-caption">
            <strong>Median</strong> latency (§5.3) vs. signed median storage
            overhead across each single-client condition sweep.
          </p>
        </div>
        <div className="micro-fig-picker">
          <label htmlFor={selectId}>Panel view</label>
          <select
            id={selectId}
            className="micro-fig-select"
            value={selectedView}
            onChange={(event) => setSelectedView(event.target.value)}
          >
            <option value={FIGURE_3_VIEW_HIGHLIGHTED}>
              Figure 3 highlights (6 panels)
            </option>
            {BRANCH_OPERATIONS.map((operation) => {
              const axes = PAPER_SINGLE_CLIENT_AXES.filter(
                (item) => item.verb === operation,
              );
              return (
                <optgroup
                  key={operation}
                  label={`${capitalize(operation)} (${axes.length})`}
                >
                  {axes.map((item) => (
                    <option key={item.key} value={item.key}>
                      {capitalize(item.verb)}: {item.conditionLabel}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </div>
      </div>
      <SeriesLegend
        entries={[...legendEntries.values()]}
        showSizeKey={legendEntries.size > 0}
      />
      <div className={isHighlighted ? 'micro-fig3-grid' : 'micro-fig3-single'}>
        {panels.map((panel, index) => (
          <Figure3Panel
            key={axisKey(panel.axis)}
            data={panel}
            letter={isHighlighted ? String.fromCharCode(97 + index) : undefined}
            wide={!isHighlighted}
            sharedLatencyValues={sharedLatencyValues}
          />
        ))}
      </div>
      {omittedTotal > 0 && (
        <p className="micro-fig-note">
          Omitted {count(omittedTotal, 'point')} where storage was not measured.
        </p>
      )}
    </section>
  );
}

export function Figure4Section({
  measurements,
  columns,
  grid,
}: {
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  grid: readonly VerbAxis[];
}) {
  const tip = useTip();
  const data = buildFigure4Data(measurements, columns, grid);
  const allPoints = data.series.flatMap((entry) => entry.points);
  const roving = useRovingMarkers(allPoints.length);
  const seriesOffsets = data.series.reduce<number[]>((offsets, _, idx) => {
    offsets.push(
      idx === 0 ? 0 : offsets[idx - 1] + data.series[idx - 1].points.length,
    );
    return offsets;
  }, []);
  const width = 620;
  const height = 270;
  const pad = { top: 18, right: 20, bottom: 44, left: 68 };
  const plotLeft = pad.left;
  const plotRight = width - pad.right;
  const plotTop = pad.top;
  const plotBottom = height - pad.bottom;

  const xScale = buildParallelKScale(data.kValues, [plotLeft, plotRight]);
  const yScale = allPoints.length
    ? buildLatencyScale(
        allPoints.map((point) => point.latencySec),
        [plotBottom, plotTop],
        5,
      )
    : null;

  return (
    <section
      className="micro-fig-block"
      id="micro-figure-4"
      aria-labelledby="micro-fig4-title"
    >
      <div className="micro-fig-head">
        <div>
          <h2 id="micro-fig4-title">Figure 4: Concurrent branch deletion</h2>
          <p className="micro-fig-caption">
            <strong>Median</strong> batch wall-clock elapsed time vs. <em>k</em>{' '}
            branches deleted at once, one client each (<code>W = 1</code>, 100
            rows and one commit per branch).
          </p>
        </div>
      </div>
      {!allPoints.length || !yScale ? (
        <div className="micro-fig-empty" role="status">
          No concurrent delete measurements are recorded in this selection.
        </div>
      ) : (
        <>
          <SeriesLegend
            entries={data.series.map((entry) => ({
              key: entry.key,
              label: entry.label,
              style: entry.style,
            }))}
          />
          <figure className="micro-fig-panel micro-fig4-panel">
            <svg
              className="micro-fig-svg"
              viewBox={`0 0 ${width} ${height}`}
              role="group"
              aria-label={`Figure 4 log-log line chart of median batch wall-clock elapsed time against k branches deleted at once (${data.kValues.join(', ')}) across ${count(data.series.length, 'series')}.`}
            >
              {yScale.ticks.map((tick) => {
                const y = yScale.map(tick);
                return (
                  <g key={`y-${tick}`}>
                    <line
                      className="micro-fig-grid"
                      x1={plotLeft}
                      x2={plotRight}
                      y1={y}
                      y2={y}
                    />
                    <text
                      className="micro-fig-tick"
                      x={plotLeft - 8}
                      y={y + 4}
                      textAnchor="end"
                    >
                      {axisLatencyText(tick)}
                    </text>
                  </g>
                );
              })}
              {xScale.ticks.map((k) => {
                const x = xScale.map(k);
                return (
                  <g key={`x-${k}`}>
                    <line
                      className="micro-fig-grid"
                      x1={x}
                      x2={x}
                      y1={plotTop}
                      y2={plotBottom}
                    />
                    <text
                      className="micro-fig-tick"
                      x={x}
                      y={plotBottom + 16}
                      textAnchor="middle"
                    >
                      {k}
                    </text>
                  </g>
                );
              })}
              <line
                className="micro-fig-axis"
                x1={plotLeft}
                x2={plotLeft}
                y1={plotTop}
                y2={plotBottom}
              />
              <line
                className="micro-fig-axis"
                x1={plotLeft}
                x2={plotRight}
                y1={plotBottom}
                y2={plotBottom}
              />
              <text
                className="micro-fig-axis-label"
                x={(plotLeft + plotRight) / 2}
                y={height - 6}
                textAnchor="middle"
              >
                Branches deleted at once (log)
              </text>
              <text
                className="micro-fig-axis-label"
                x={14}
                y={(plotTop + plotBottom) / 2}
                textAnchor="middle"
                transform={`rotate(-90 14 ${(plotTop + plotBottom) / 2})`}
              >
                Median batch wall-clock
              </text>
              {data.series.map((entry, seriesIndex) => {
                const coords = entry.points.map((point) => ({
                  point,
                  x: xScale.map(point.k),
                  y: yScale.map(point.latencySec),
                }));
                const path =
                  coords.length >= 2
                    ? coords
                        .map(
                          ({ x, y }, idx) =>
                            `${idx === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`,
                        )
                        .join(' ')
                    : null;
                return (
                  <g key={entry.key}>
                    {path && (
                      <path
                        className="micro-fig-path"
                        d={path}
                        stroke={entry.style.color}
                        strokeDasharray={entry.style.dashed ? '4 3' : undefined}
                      />
                    )}
                    {coords.map(({ point, x, y }, pointIndex) => {
                      const markerIndex =
                        seriesOffsets[seriesIndex] + pointIndex;
                      const latText = latencyText(point.latencySec);
                      const title = `${entry.label}, k = ${point.k} branches deleted at once — Median batch wall-clock ${latText}`;
                      const tipContent = (): ReactNode => (
                        <>
                          <b>{entry.label}</b>k = {point.k} branches deleted at
                          once. Median batch wall-clock {latText}.
                        </>
                      );
                      return (
                        <Marker
                          key={point.k}
                          shape={entry.style.shape}
                          cx={x}
                          cy={y}
                          r={4.5}
                          color={entry.style.color}
                          hollow={entry.style.hollow}
                          title={title}
                          tipTarget={tip.target(tipContent)}
                          tabIndex={roving.activeIndex === markerIndex ? 0 : -1}
                          markerRef={roving.setRef(markerIndex)}
                          onActivate={() => roving.onActivate(markerIndex)}
                          onKeyDown={(event) =>
                            roving.onKeyDown(markerIndex, event)
                          }
                        />
                      );
                    })}
                  </g>
                );
              })}
            </svg>
          </figure>
        </>
      )}
    </section>
  );
}

export function MicroFigures({
  measurements,
  columns,
  grid,
  figure3,
  onFigure3Change,
}: {
  measurements: readonly Measurement[];
  columns: readonly SystemColumn[];
  grid: readonly VerbAxis[];
  figure3?: string;
  onFigure3Change?: (next: string) => void;
}) {
  return (
    <div
      className="micro-figures"
      id="micro-figures"
      aria-label="Paper microbenchmark figures"
    >
      <Figure3Section
        measurements={measurements}
        columns={columns}
        grid={grid}
        figure3={figure3}
        onFigure3Change={onFigure3Change}
      />
      <Figure4Section
        measurements={measurements}
        columns={columns}
        grid={grid}
      />
    </div>
  );
}

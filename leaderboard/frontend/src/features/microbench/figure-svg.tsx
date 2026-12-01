import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTip } from '../../components/tip';
import type { FigureSeriesStyle, MarkerShape } from './figure-data';

const PATH_MORPH_MS = 260;
const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type PointCoords = ReadonlyMap<string, readonly [number, number]>;

function useInterpolatedPoints(
  series: readonly PlottedSeries[],
): PointCoords | null {
  const hasPaths = series.some((entry) => entry.marks.length >= 2);
  const signature = hasPaths
    ? JSON.stringify(
        series.flatMap((entry) =>
          entry.marks.map(
            (mark) =>
              [
                `${entry.key}\0${mark.value}`,
                Number(mark.x.toFixed(2)),
                Number(mark.y.toFixed(2)),
              ] as const,
          ),
        ),
      )
    : '';
  const [frame, setFrame] = useState<PointCoords | null>(null);
  const shownRef = useRef<PointCoords | null>(null);

  useLayoutEffect(() => {
    if (!signature) {
      shownRef.current = null;
      setFrame(null);
      return;
    }
    const entries = JSON.parse(signature) as [string, number, number][];
    const targets = new Map<string, readonly [number, number]>(
      entries.map(([key, x, y]) => [key, [x, y] as const]),
    );
    const prev = shownRef.current;
    if (!prev || prefersReducedMotion()) {
      shownRef.current = targets;
      setFrame(null);
      return;
    }
    let moved = false;
    for (const [key, [tx, ty]] of targets) {
      const from = prev.get(key);
      if (
        from &&
        (Math.abs(from[0] - tx) > 0.5 || Math.abs(from[1] - ty) > 0.5)
      ) {
        moved = true;
        break;
      }
    }
    if (!moved) {
      shownRef.current = targets;
      setFrame(null);
      return;
    }
    const from = new Map(prev);
    const initial = new Map<string, readonly [number, number]>();
    for (const [key, target] of targets)
      initial.set(key, from.get(key) ?? target);
    shownRef.current = initial;
    setFrame(initial);

    let raf = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / PATH_MORPH_MS);
      const k = easeOutCubic(t);
      const next = new Map<string, readonly [number, number]>();
      for (const [key, [tx, ty]] of targets) {
        const origin = from.get(key);
        next.set(
          key,
          origin
            ? [
                origin[0] + (tx - origin[0]) * k,
                origin[1] + (ty - origin[1]) * k,
              ]
            : [tx, ty],
        );
      }
      shownRef.current = next;
      if (t < 1) {
        setFrame(next);
        raf = requestAnimationFrame(step);
      } else {
        setFrame(null);
      }
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [signature]);

  return frame;
}

/** The drawing area of a plot inside its SVG box, in SVG units. */
export interface PlotFrame {
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

/** A plot's frame. Only the left margin varies, with the width of the latency labels. */
export const plotFrame = (
  width: number,
  height: number,
  left: number,
): PlotFrame => ({
  width,
  height,
  left,
  right: width - 16,
  top: 14,
  bottom: height - 36,
});

/** The radius factor, the corner count and the first corner's angle of each polygon marker. */
const POLYGONS = {
  triangle: [1.15, 3, -90],
  diamond: [1.2, 4, -90],
  'triangle-down': [1.15, 3, 90],
} as const;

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

/** A marker drawn as strokes: the series color over a wider halo that keeps it clear of the lines beneath. */
function StrokeMark({
  d,
  color,
  hollow,
}: {
  d: string;
  color: string;
  hollow: boolean;
}) {
  return (
    <g>
      <path
        d={d}
        fill="none"
        stroke="var(--paper)"
        strokeWidth={hollow ? 3.5 : 4}
        strokeLinecap="round"
      />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={hollow ? 1.7 : 2.1}
        strokeLinecap="round"
      />
    </g>
  );
}

/** The shape of one series marker. A hollow marker stands for a native-only run. */
export function MarkerGraphic({
  shape,
  cx,
  cy,
  r,
  color,
  hollow,
}: {
  shape: MarkerShape;
  cx: number;
  cy: number;
  r: number;
  color: string;
  hollow: boolean;
}) {
  const paint = {
    fill: hollow ? 'var(--paper)' : color,
    stroke: hollow ? color : 'var(--paper)',
    strokeWidth: hollow ? 1.75 : 1.1,
  };

  switch (shape) {
    case 'circle':
      return <circle cx={cx} cy={cy} r={r} {...paint} />;
    case 'square': {
      const half = r * 0.88;
      return (
        <rect
          x={cx - half}
          y={cy - half}
          width={half * 2}
          height={half * 2}
          {...paint}
        />
      );
    }
    case 'triangle':
    case 'diamond':
    case 'triangle-down': {
      const [factor, sides, angle] = POLYGONS[shape];
      return (
        <polygon
          points={polygonPoints(cx, cy, r * factor, sides, angle)}
          {...paint}
        />
      );
    }
    case 'plus': {
      const arm = r * 1.1;
      return (
        <StrokeMark
          d={`M${(cx - arm).toFixed(2)} ${cy.toFixed(2)}H${(cx + arm).toFixed(2)}M${cx.toFixed(2)} ${(cy - arm).toFixed(2)}V${(cy + arm).toFixed(2)}`}
          color={color}
          hollow={hollow}
        />
      );
    }
    case 'cross': {
      const arm = r * 0.92;
      return (
        <StrokeMark
          d={`M${(cx - arm).toFixed(2)} ${(cy - arm).toFixed(2)}L${(cx + arm).toFixed(2)} ${(cy + arm).toFixed(2)}M${(cx + arm).toFixed(2)} ${(cy - arm).toFixed(2)}L${(cx - arm).toFixed(2)} ${(cy + arm).toFixed(2)}`}
          color={color}
          hollow={hollow}
        />
      );
    }
    default: {
      const exhaustive: never = shape;
      return exhaustive;
    }
  }
}

/** Roving tabindex state for one SVG plot: one Tab stop per plot, arrows and Home/End move between markers. */
export function useRovingMarkers(markerCount: number) {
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

/** One measured point of a series, placed in SVG units. */
interface PlottedMark {
  /** The condition value. A sweep row with the same value highlights together with the mark. */
  readonly value: number;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  /** The accessible name of the mark. */
  readonly title: string;
  readonly tip: () => ReactNode;
}

interface PlottedSeries {
  readonly key: string;
  readonly style: FigureSeriesStyle;
  readonly marks: readonly PlottedMark[];
}

/**
 * Each series as a line through its marks. The marks of all series share one roving tab stop. Pointing at or
 * focusing a mark reports its condition value, and every mark with `hoverValue` shows its ring.
 */
export function SeriesMarks({
  series,
  roving,
  hoverValue,
  onHoverValue,
}: {
  series: readonly PlottedSeries[];
  roving: ReturnType<typeof useRovingMarkers>;
  hoverValue: number | null;
  onHoverValue?: (value: number | null) => void;
}) {
  const tip = useTip();
  const interpolated = useInterpolatedPoints(series);
  // The index of each series' first mark among the marks of the whole plot.
  const offsets = series.map((_, index) =>
    series
      .slice(0, index)
      .reduce((count, entry) => count + entry.marks.length, 0),
  );
  const pointOf = (seriesKey: string, mark: PlottedMark) =>
    interpolated?.get(`${seriesKey}\0${mark.value}`) ??
    ([mark.x, mark.y] as const);
  return series.map(({ key, style, marks }, seriesIndex) => (
    <g key={key}>
      {marks.length >= 2 && (
        <path
          className="micro-fig-path"
          d={marks
            .map((mark, index) => {
              const [x, y] = pointOf(key, mark);
              return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
            })
            .join(' ')}
          stroke={style.color}
          strokeDasharray={style.dashed ? '4 3' : undefined}
        />
      )}
      {marks.map((mark, markIndex) => {
        const index = offsets[seriesIndex]! + markIndex,
          [x, y] = pointOf(key, mark),
          target = tip.target(mark.tip),
          leave = () => onHoverValue?.(null);
        return (
          <g
            key={mark.value}
            ref={roving.setRef(index)}
            className={
              hoverValue !== null && hoverValue === mark.value
                ? 'micro-fig-marker is-hl'
                : 'micro-fig-marker'
            }
            tabIndex={roving.activeIndex === index ? 0 : -1}
            role="img"
            aria-label={mark.title}
            style={{
              transform: `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)`,
            }}
            onPointerEnter={(event) => {
              onHoverValue?.(mark.value);
              target.onPointerEnter(event);
            }}
            onPointerDown={target.onPointerDown}
            onPointerLeave={() => {
              leave();
              target.onPointerLeave();
            }}
            onBlur={() => {
              leave();
              target.onBlur();
            }}
            onFocus={(event) => {
              roving.onActivate(index);
              onHoverValue?.(mark.value);
              target.onFocus(event);
            }}
            onKeyDown={(event) => roving.onKeyDown(index, event)}
            onClick={(event) => {
              event.stopPropagation();
              roving.onActivate(index);
              event.currentTarget.focus();
            }}
          >
            <title>{mark.title}</title>
            <circle
              className="micro-fig-hl-ring"
              cx={0}
              cy={0}
              r={mark.r + 4.5}
              stroke={style.color}
            />
            <circle
              className="micro-fig-hit"
              cx={0}
              cy={0}
              r={Math.max(mark.r + 6, 15)}
            />
            <MarkerGraphic
              shape={style.shape}
              cx={0}
              cy={0}
              r={mark.r}
              color={style.color}
              hollow={style.hollow}
            />
          </g>
        );
      })}
    </g>
  ));
}

/** Grid lines across the plot at each tick of the vertical scale, with the tick labels at the left. */
export function RowTicks({
  frame,
  ticks,
  map,
  format,
}: {
  frame: PlotFrame;
  ticks: readonly number[];
  map: (tick: number) => number;
  format: (tick: number) => string;
}) {
  return ticks.map((tick) => {
    const y = map(tick);
    return (
      <g key={tick}>
        <line
          className="micro-fig-grid"
          x1={frame.left}
          x2={frame.right}
          y1={y}
          y2={y}
        />
        <text
          className="micro-fig-tick"
          x={frame.left - 7}
          y={y + 3.5}
          textAnchor="end"
        >
          {format(tick)}
        </text>
      </g>
    );
  });
}

/**
 * Grid lines up the plot at each tick of the horizontal scale, with the tick labels below. With `fitEnds`, the
 * first and last labels align to their ticks so that wide labels stay inside the plot.
 */
export function ColumnTicks({
  frame,
  ticks,
  map,
  format,
  fitEnds = false,
}: {
  frame: PlotFrame;
  ticks: readonly number[];
  map: (tick: number) => number;
  format: (tick: number) => string;
  fitEnds?: boolean;
}) {
  return ticks.map((tick, index) => {
    const x = map(tick);
    return (
      <g key={tick}>
        <line
          className="micro-fig-grid"
          x1={x}
          x2={x}
          y1={frame.top}
          y2={frame.bottom}
        />
        <text
          className="micro-fig-tick"
          x={x}
          y={frame.bottom + 14}
          textAnchor={
            !fitEnds
              ? 'middle'
              : index === 0
                ? 'start'
                : index === ticks.length - 1
                  ? 'end'
                  : 'middle'
          }
        >
          {format(tick)}
        </text>
      </g>
    );
  });
}

/** The left and bottom axis lines with their titles. */
export function PlotAxes({
  frame,
  xLabel,
  yLabel,
}: {
  frame: PlotFrame;
  xLabel: string;
  yLabel: string;
}) {
  const middle = (frame.top + frame.bottom) / 2;
  return (
    <>
      <line
        className="micro-fig-axis"
        x1={frame.left}
        x2={frame.left}
        y1={frame.top}
        y2={frame.bottom}
      />
      <line
        className="micro-fig-axis"
        x1={frame.left}
        x2={frame.right}
        y1={frame.bottom}
        y2={frame.bottom}
      />
      <text
        className="micro-fig-axis-label"
        x={(frame.left + frame.right) / 2}
        y={frame.height - 4}
        textAnchor="middle"
      >
        {xLabel}
      </text>
      <text
        className="micro-fig-axis-label"
        x={12}
        y={middle}
        textAnchor="middle"
        transform={`rotate(-90 12 ${middle})`}
      >
        {yLabel}
      </text>
    </>
  );
}

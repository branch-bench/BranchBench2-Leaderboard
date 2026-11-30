import { branchModeLabel, systemLabel } from '../../domain/format';
import { count } from './format';
import {
  branchLatency,
  branchStorageMedian,
  isOkBranchPoint,
  measurementLookup,
  resolvePaperAxis,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import {
  axisKey,
  CONCURRENT_DELETE_AXIS,
  isSingleClientPaperAxis,
  paperAxisMetaByKey,
  type PaperAxisMeta,
} from './operations';
import { statisticOf, type Statistic } from './stats';

export const MARKER_RADIUS_MIN = 2.5;
export const MARKER_RADIUS_MAX = 6.5;

export type MarkerShape =
  | 'circle'
  | 'square'
  | 'triangle'
  | 'diamond'
  | 'triangle-down'
  | 'plus'
  | 'cross';

export interface FigureSeriesStyle {
  readonly color: string;
  readonly shape: MarkerShape;
  readonly dashed: boolean;
  readonly hollow: boolean;
}

/** The plotted points of one system column, with how its line and markers draw. */
export interface FigureSeries<Point> {
  readonly key: string;
  readonly label: string;
  readonly nativeOnly: boolean;
  readonly style: FigureSeriesStyle;
  readonly points: readonly Point[];
}

export interface Figure3Point {
  readonly value: number;
  readonly conditionIndex: number;
  readonly radius: number;
  readonly latencySec: number;
  readonly storageBytes: number;
  readonly measurement: Measurement;
}

export interface Figure3PanelData {
  readonly axis: VerbAxis;
  readonly meta: PaperAxisMeta;
  readonly statistic: Statistic;
  readonly series: readonly FigureSeries<Figure3Point>[];
  readonly omittedUnmeasuredStorage: number;
}

export interface Figure4Point {
  readonly k: number;
  readonly latencySec: number;
  readonly measurement: Measurement;
}

export interface Figure4Data {
  readonly kValues: readonly number[];
  readonly statistic: Statistic;
  readonly series: readonly FigureSeries<Figure4Point>[];
}

export interface LegendEntry {
  readonly key: string;
  readonly label: string;
  readonly style: FigureSeriesStyle;
}

/** Benchmark series palette (defined as :root tokens in styles.css). */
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
  seekdb: 'plus',
  neon: 'cross',
};

const FALLBACK_SHAPES: readonly MarkerShape[] = [
  'circle',
  'square',
  'triangle',
  'diamond',
  'triangle-down',
  'plus',
  'cross',
];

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

export function systemSeriesColor(system: string, index: number): string {
  const normalized = system.trim().toLowerCase();
  return (
    SYSTEM_COLORS[normalized] ??
    FALLBACK_COLORS[index % FALLBACK_COLORS.length]!
  );
}

/**
 * Distinct series colors across peer records. The first entry for each system keeps its canonical
 * color; additional versions or machines of that system take unused CVD-safe fallback colors.
 */
export function recordSeriesColors(
  records: readonly { readonly system: string }[],
): readonly string[] {
  const claimed = new Set<string>();
  const seenSystems = new Set<string>();
  const primary: (string | null)[] = records.map((record, index) => {
    const normalized = record.system.trim().toLowerCase();
    if (!seenSystems.has(normalized)) {
      seenSystems.add(normalized);
      const color = systemSeriesColor(record.system, index);
      claimed.add(color);
      return color;
    }
    return null;
  });
  let extraIndex = 0;
  return primary.map((color) => {
    if (color) return color;
    const unused = FALLBACK_COLORS.find((candidate) => !claimed.has(candidate));
    const chosen =
      unused ?? FALLBACK_COLORS[extraIndex % FALLBACK_COLORS.length]!;
    extraIndex += 1;
    claimed.add(chosen);
    return chosen;
  });
}

export function seriesStyle(
  column: SystemColumn,
  index: number,
  allColumns?: readonly SystemColumn[],
): FigureSeriesStyle {
  const normalized = column.record.system.trim().toLowerCase();
  const baseShape =
    SYSTEM_SHAPES[normalized] ??
    FALLBACK_SHAPES[index % FALLBACK_SHAPES.length]!;
  if (!allColumns) {
    return {
      color: systemSeriesColor(column.record.system, index),
      shape: baseShape,
      dashed: column.record.native_only,
      hollow: column.record.native_only,
    };
  }
  const colors = recordSeriesColors(allColumns.map((entry) => entry.record));
  const priorSameSystem = allColumns
    .slice(0, index)
    .filter(
      (entry) => entry.record.system.trim().toLowerCase() === normalized,
    ).length;
  const shape =
    priorSameSystem === 0
      ? baseShape
      : FALLBACK_SHAPES[
          (FALLBACK_SHAPES.indexOf(baseShape) + priorSameSystem) %
            FALLBACK_SHAPES.length
        ]!;
  return {
    color: colors[index]!,
    shape,
    dashed: column.record.native_only,
    hollow: column.record.native_only,
  };
}

export function seriesLabel(
  column: SystemColumn,
  allColumns: readonly SystemColumn[],
): string {
  const { record } = column;
  const mixedModes =
    new Set(allColumns.map((other) => other.record.native_only)).size > 1;
  const sameModeRecords = allColumns
    .filter((other) => other.record.native_only === record.native_only)
    .map((other) => other.record);
  const base = systemLabel(record, sameModeRecords);
  const sameIdentity = sameModeRecords.filter(
    (other) =>
      other.system === record.system &&
      other.version === record.version &&
      other.machine === record.machine,
  );
  const parts: string[] = [];
  if (mixedModes) parts.push(branchModeLabel(record.native_only));
  if (sameIdentity.length > 1) parts.push(count(record.reps, 'run'));
  return parts.length ? `${base} (${parts.join(', ')})` : base;
}

/** One condition of a column with a median latency that a log scale can place. */
interface TimedCondition {
  readonly value: number;
  readonly conditionIndex: number;
  readonly latencySec: number;
  readonly measurement: Measurement;
}

/** The successful conditions of one column along an axis, in sweep order, using the selected latency statistic. */
function timedConditions(
  column: SystemColumn,
  axis: VerbAxis,
  lookup: ReturnType<typeof measurementLookup>,
  statistic: Statistic,
): readonly TimedCondition[] {
  return axis.values.flatMap((value, conditionIndex) => {
    const measurement = lookup(column, axis, value);
    if (!measurement || !isOkBranchPoint(measurement.point)) return [];
    const latencySec = statisticOf(branchLatency(measurement.point), statistic);
    return latencySec !== null && Number.isFinite(latencySec) && latencySec > 0
      ? [{ value, conditionIndex, latencySec, measurement }]
      : [];
  });
}

/** One series per column that has a point to plot, styled by the column's place among all columns. */
const seriesOf = <Point>(
  columns: readonly SystemColumn[],
  points: readonly (readonly Point[])[],
): readonly FigureSeries<Point>[] =>
  columns.flatMap((column, index) =>
    points[index]!.length
      ? [
          {
            key: column.key,
            label: seriesLabel(column, columns),
            nativeOnly: column.record.native_only,
            style: seriesStyle(column, index, columns),
            points: points[index]!,
          },
        ]
      : [],
  );

/**
 * Extract scatter-path series for one single-client branch axis using the selected latency statistic
 * (median by default) and signed median immediate storage overhead.
 * Omits points where storage is unmeasured (never plots unmeasured storage at 0 B).
 */
export function buildFigure3Panel(
  axis: VerbAxis,
  measurements: readonly Measurement[],
  columns: readonly SystemColumn[],
  statistic: Statistic = 'median',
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
        titleLabel: axis.label,
        shortDescription: '',
        description: '',
        family: 'rows',
        kind: 'single-client',
        defaultValues: axis.values,
        defaultLabel: axis.label,
      },
      statistic,
      series: [],
      omittedUnmeasuredStorage: 0,
    };
  }

  const lookup = measurementLookup(measurements);
  const timed = columns.map((column) =>
    timedConditions(column, axis, lookup, statistic).map((condition) => ({
      ...condition,
      storageBytes: branchStorageMedian(
        condition.measurement.record,
        condition.measurement.point,
      ),
    })),
  );
  return {
    axis,
    meta,
    statistic,
    series: seriesOf(
      columns,
      timed.map((conditions) =>
        conditions.flatMap(({ storageBytes, ...condition }) =>
          storageBytes === null
            ? []
            : [
                {
                  ...condition,
                  radius: markerRadius(
                    condition.conditionIndex,
                    axis.values.length,
                  ),
                  storageBytes,
                },
              ],
        ),
      ),
    ),
    omittedUnmeasuredStorage: timed
      .flat()
      .filter(({ storageBytes }) => storageBytes === null).length,
  };
}

/**
 * Extract concurrent branch deletion (`delete:parallel`) series using the selected batch wall-clock statistic
 * (median by default) across timed repetitions.
 */
export function buildFigure4Data(
  measurements: readonly Measurement[],
  columns: readonly SystemColumn[],
  grid: readonly VerbAxis[],
  statistic: Statistic = 'median',
): Figure4Data {
  const axis = resolvePaperAxis(CONCURRENT_DELETE_AXIS.key, grid)!;
  const lookup = measurementLookup(measurements);
  return {
    kValues: axis.values,
    statistic,
    series: seriesOf(
      columns,
      columns.map((column) =>
        timedConditions(column, axis, lookup, statistic)
          .filter(({ value }) => value > 0)
          .map(({ value, latencySec, measurement }) => ({
            k: value,
            latencySec,
            measurement,
          })),
      ),
    ),
  };
}

/** Collect all plotted median latency values across panels for a shared Y-axis scale. */
export function sharedFigure3LatencyValues(
  panels: readonly Figure3PanelData[],
): readonly number[] {
  return panels.flatMap((panel) =>
    panel.series.flatMap((entry) =>
      entry.points.map((point) => point.latencySec),
    ),
  );
}

/** Collect unique series legend entries from one or more figure panels. */
export function collectLegendEntries(
  panels: readonly {
    readonly series: readonly LegendEntry[];
  }[],
): readonly LegendEntry[] {
  const entries = new Map<string, LegendEntry>();
  for (const { series } of panels)
    for (const { key, label, style } of series)
      if (!entries.has(key)) entries.set(key, { key, label, style });
  return [...entries.values()];
}

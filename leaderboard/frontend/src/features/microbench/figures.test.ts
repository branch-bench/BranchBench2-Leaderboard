import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { VerbRecord } from '../macrobench/types';
import {
  buildFigure3Panel,
  buildFigure4Data,
  buildLatencyScale,
  buildParallelKScale,
  buildStorageScale,
  MARKER_RADIUS_MAX,
  MARKER_RADIUS_MIN,
  markerRadius,
  MicroFigures,
  resolvePaperAxis,
} from './figures';
import { columnsFor, measurementsFor, type VerbAxis } from './model';
import {
  FIGURE_3_HIGHLIGHTED_KEYS,
  PAPER_SINGLE_CLIENT_AXES,
} from './operations';

type ExtendedVerbRecord = VerbRecord & {
  readonly setup_storage_bytes?: number | null;
};

const fullPaperGrid: readonly VerbAxis[] = [
  ...PAPER_SINGLE_CLIENT_AXES.map((axis) => ({
    verb: axis.verb,
    name: axis.name,
    label: axis.defaultLabel,
    values: axis.defaultValues,
  })),
  {
    verb: 'delete',
    name: 'parallel',
    label: 'branches deleted at once',
    values: [1, 2, 4, 8, 16, 32],
  },
  // Non-paper engine axis should never enter Figure 3 or Figure 4.
  {
    verb: 'delete',
    name: 'live',
    label: 'live branches',
    values: [1, 2, 4, 8],
  },
];

const makeRecord = (
  changes: Partial<ExtendedVerbRecord>,
): ExtendedVerbRecord => ({
  system: 'Dolt',
  machine: 'bench-01',
  source: 'dolt/verbs/20261125/bb_00000001.json',
  version: '1.0',
  hosted: 'no',
  tags: [],
  execution_profile: 'local_single_host',
  run_id: 'bb_00000001',
  date: '2026-11-25',
  started: '2026-11-25T10:00:00+00:00',
  scale: 1,
  native_only: false,
  verbs: [
    'branch',
    'commit',
    'reset',
    'diff',
    'merge',
    'rebase',
    'revert',
    'delete',
  ],
  axes: null,
  reps: 10,
  warmup: 3,
  engine_commit: '1'.repeat(40),
  commit: '2'.repeat(40),
  setup_storage_bytes: 120_000_000,
  points: [],
  ...changes,
});

describe('Figure 3 (latency vs. storage overhead)', () => {
  it('defines the 6 highlighted paper panels and resolves all 20 single-client pairs', () => {
    expect(FIGURE_3_HIGHLIGHTED_KEYS).toEqual([
      'branch:live',
      'branch:age',
      'commit:rows',
      'merge:scale',
      'rebase:commits',
      'delete:commits',
    ]);
    expect(PAPER_SINGLE_CLIENT_AXES).toHaveLength(20);
    for (const axis of PAPER_SINGLE_CLIENT_AXES) {
      const resolved = resolvePaperAxis(axis.key, fullPaperGrid);
      expect(resolved).not.toBeNull();
      expect(`${resolved!.verb}:${resolved!.name}`).toBe(axis.key);
    }
    expect(resolvePaperAxis('delete:live', fullPaperGrid)).toBeNull();
  });

  it('locks Figure 3 to Median latency, omits unmeasured storage, and keeps execution modes separate', () => {
    // Skewed reps: 9 runs at 0.01 s and 1 outlier at 0.11 s -> median = 0.01, mean = 0.02.
    const skewedReps = Array.from({ length: 10 }, (_, idx) => ({
      status: 'OK',
      latency: idx < 9 ? 0.01 : 0.11,
      storage_delta: 4096,
    }));
    const simRecord = makeRecord({
      source: 'dolt-sim.json',
      native_only: false,
      setup_storage_bytes: 120_000_000,
      points: [
        {
          id: 'commit:rows=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.01, mean: 0.02 },
          storage: { n: 10, p50: 0 },
          reps: skewedReps,
        },
        {
          id: 'commit:rows=10000',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.025, mean: 0.08 },
          storage: { n: 10, p50: 65_536 },
        },
      ],
    });
    const nativeRecord = makeRecord({
      source: 'dolt-native.json',
      native_only: true,
      setup_storage_bytes: 120_000_000,
      points: [
        {
          id: 'commit:rows=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.015 },
          storage: { n: 10, p50: 4096 },
        },
      ],
    });
    // Record with setup_storage_bytes === 0 must NEVER be plotted at 0 B!
    const unmeasuredRecord = makeRecord({
      system: 'Chronos',
      source: 'chronos-unmeasured.json',
      setup_storage_bytes: 0,
      points: [
        {
          id: 'commit:rows=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.05 },
          storage: { n: 10, p50: 0 },
        },
        {
          id: 'commit:rows=10',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.06 },
          deferred: { n: 10, p50: 16_384 },
        },
      ],
    });

    const measurements = measurementsFor(
      [simRecord, nativeRecord, unmeasuredRecord],
      fullPaperGrid,
    );
    const columns = columnsFor(measurements);
    const commitRowsAxis = resolvePaperAxis('commit:rows', fullPaperGrid)!;
    const panel = buildFigure3Panel(commitRowsAxis, measurements, columns);

    expect(panel.omittedUnmeasuredStorage).toBe(2);
    expect(panel.series).toHaveLength(2);

    const simSeries = panel.series.find((s) => !s.nativeOnly);
    const nativeSeries = panel.series.find((s) => s.nativeOnly);
    expect(simSeries).toBeDefined();
    expect(nativeSeries).toBeDefined();
    expect(simSeries!.style.dashed).toBe(false);
    expect(nativeSeries!.style.dashed).toBe(true);

    // Strictly Median (0.01), NOT Mean (0.02), and measured 0 B IS plotted when setup_storage_bytes > 0.
    expect(simSeries!.points).toHaveLength(2);
    expect(simSeries!.points[0].latencySec).toBeCloseTo(0.01);
    expect(simSeries!.points[0].storageBytes).toBe(0);
    expect(simSeries!.points[0].radius).toBeCloseTo(MARKER_RADIUS_MIN);
    expect(simSeries!.points[1].latencySec).toBeCloseTo(0.025);
    expect(simSeries!.points[1].storageBytes).toBe(65_536);
    expect(simSeries!.points[1].radius).toBeCloseTo(MARKER_RADIUS_MAX);
  });

  it('grows marker radius linearly with condition index along the axis', () => {
    expect(markerRadius(0, 5)).toBeCloseTo(MARKER_RADIUS_MIN);
    expect(markerRadius(2, 5)).toBeCloseTo(
      (MARKER_RADIUS_MIN + MARKER_RADIUS_MAX) / 2,
    );
    expect(markerRadius(4, 5)).toBeCloseTo(MARKER_RADIUS_MAX);
    expect(markerRadius(0, 1)).toBeCloseTo(MARKER_RADIUS_MAX);
  });

  it('uses d3-scale log for strictly positive storage and symlog when zero or negative storage occurs', () => {
    const posScale = buildStorageScale([4096, 65_536, 4_194_304], [60, 320]);
    expect(posScale.kind).toBe('log');
    expect(posScale.hasZeroLine).toBe(false);
    expect(posScale.map(4096)).toBeLessThan(posScale.map(65_536));
    expect(posScale.map(65_536)).toBeLessThan(posScale.map(4_194_304));

    const signedScale = buildStorageScale(
      [-67_108_864, 0, 4_194_304],
      [60, 320],
    );
    expect(signedScale.kind).toBe('symlog');
    expect(signedScale.hasZeroLine).toBe(true);
    expect(signedScale.hasNegative).toBe(true);
    expect(signedScale.ticks).toContain(0);
    expect(signedScale.map(-67_108_864)).toBeLessThan(signedScale.map(0));
    expect(signedScale.map(0)).toBeLessThan(signedScale.map(4_194_304));

    const zeroOnlyScale = buildStorageScale([0], [60, 320]);
    expect(zeroOnlyScale.kind).toBe('symlog');
    expect(Number.isFinite(zeroOnlyScale.map(0))).toBe(true);
  });

  it('rejects concurrent delete:parallel from Figure 3 panels', () => {
    const parallelAxis = resolvePaperAxis('delete:parallel', fullPaperGrid)!;
    const panel = buildFigure3Panel(parallelAxis, [], []);
    expect(panel.series).toEqual([]);
  });
});

describe('Figure 4 (concurrent branch deletion)', () => {
  it('extracts delete:parallel locked to Median batch wall-clock time across (system, mode) series', () => {
    const skewedBatchReps = Array.from({ length: 10 }, (_, idx) => ({
      status: 'OK',
      latency: idx < 9 ? 0.12 : 1.12, // median = 0.12, mean = 0.22
      per_delete: [0.02, 0.03, 0.04, 0.05, 0.06, 0.07, 0.08, 0.12],
    }));
    const sim = makeRecord({
      source: 'dolt-sim.json',
      native_only: false,
      points: [
        {
          id: 'delete:parallel=1',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.02, mean: 0.05 },
        },
        {
          id: 'delete:parallel=8',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.12, mean: 0.22 },
          reps: skewedBatchReps,
        },
        {
          id: 'delete:parallel=32',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.48 },
        },
      ],
    });
    const native = makeRecord({
      source: 'dolt-native.json',
      native_only: true,
      points: [
        {
          id: 'delete:parallel=1',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.025 },
        },
        {
          id: 'delete:parallel=8',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.18 },
        },
      ],
    });

    const measurements = measurementsFor([sim, native], fullPaperGrid);
    const columns = columnsFor(measurements);
    const fig4 = buildFigure4Data(measurements, columns, fullPaperGrid);

    expect(fig4.kValues).toEqual([1, 2, 4, 8, 16, 32]);
    expect(fig4.series).toHaveLength(2);

    const simSeries = fig4.series.find((s) => !s.nativeOnly)!;
    expect(simSeries.points.map((p) => p.k)).toEqual([1, 8, 32]);
    // Must stay locked to Median (0.12), not Mean (0.22) or per_delete.
    expect(simSeries.points[1].latencySec).toBeCloseTo(0.12);

    const kScale = buildParallelKScale(fig4.kValues, [68, 600]);
    const yScale = buildLatencyScale(
      simSeries.points.map((p) => p.latencySec),
      [226, 18],
    );
    expect(kScale.map(1)).toBeLessThan(kScale.map(8));
    expect(kScale.map(8)).toBeLessThan(kScale.map(32));
    // Higher latency maps higher on the chart (smaller SVG Y).
    expect(yScale.map(0.48)).toBeLessThan(yScale.map(0.02));
  });

  it('renders accessible Figure 3 and Figure 4 markup locked to Median with all 20 single-client selector options', () => {
    const rec = makeRecord({
      source: 'dolt-render.json',
      setup_storage_bytes: 120_000_000,
      points: [
        {
          id: 'branch:live=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.012 },
          storage: { n: 10, p50: 4096 },
        },
        {
          id: 'branch:live=128',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.024 },
          storage: { n: 10, p50: 8192 },
        },
        {
          id: 'delete:parallel=1',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.02 },
        },
        {
          id: 'delete:parallel=8',
          verb: 'delete',
          status: 'ok',
          latency: { n: 10, p50: 0.12 },
        },
      ],
    });
    const measurements = measurementsFor([rec], fullPaperGrid);
    const columns = columnsFor(measurements);
    const html = renderToStaticMarkup(
      MicroFigures({ measurements, columns, grid: fullPaperGrid }),
    );
    expect(html).toContain('Figure 3: Median latency vs. storage overhead');
    expect(html).toContain('Figure 4: Concurrent branch deletion');
    expect(html).toContain('Marker grows with condition');
    expect(html).toContain('Figure 3 highlights (6 panels)');
    // All 20 single-client axes appear as options in the Figure 3 panel selector.
    for (const axis of PAPER_SINGLE_CLIENT_AXES) {
      expect(html).toContain(`value="${axis.key}"`);
    }
    expect(html).not.toContain('value="delete:parallel"');
    expect(html).not.toContain('value="delete:live"');
    // Graceful empty state for Figure 4 when no delete:parallel points exist.
    const emptyFig4Html = renderToStaticMarkup(
      MicroFigures({
        measurements: measurements.filter((m) => m.axis.name !== 'parallel'),
        columns,
        grid: fullPaperGrid,
      }),
    );
    expect(emptyFig4Html).toContain(
      'No concurrent branch deletion (<code>delete:parallel</code>)',
    );
  });
});

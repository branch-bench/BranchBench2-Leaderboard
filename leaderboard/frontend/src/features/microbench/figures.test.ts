import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TipProvider } from '../../components/tip';
import type { VerbRecord } from '../macrobench/types';
import {
  buildFigure3Panel,
  buildFigure4Data,
  collectLegendEntries,
  MARKER_RADIUS_MAX,
  MARKER_RADIUS_MIN,
  markerRadius,
  seriesStyle,
  sharedFigure3LatencyValues,
} from './figure-data';
import {
  buildLatencyScale,
  buildParallelKScale,
  buildStorageScale,
} from './figure-scales';
import {
  ConcurrentDeletePlot,
  LatencyStoragePlot,
  SeriesLegend,
} from './figures';
import { axisLatencyText } from './format';
import {
  columnsFor,
  measurementsFor,
  resolvePaperAxis,
  type VerbAxis,
} from './model';
import {
  FIGURE_3_HIGHLIGHTED_KEYS,
  matchOperationCondition,
  PAPER_SINGLE_CLIENT_AXES,
} from './operations';

type ExtendedVerbRecord = VerbRecord & {
  readonly setup_storage_bytes?: number | null;
  readonly storage_scope?: string | null;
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
  // Non-paper engine axis should never enter branch scaling charts.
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
  storage_scope: 'database',
  points: [],
  ...changes,
});

describe('Latency vs. storage overhead plots', () => {
  it('defines the 6 highlighted sweeps, resolves all 20 single-client pairs, and preserves condition families across operations', () => {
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
    expect(matchOperationCondition('merge', 'commit:scale')).toBe('scale');
    expect(matchOperationCondition('delete', 'rebase:commits')).toBe('commits');
    expect(matchOperationCondition('reset', 'commit:rows')).toBe('distance');
  });

  it('uses exact paper series marker shapes including plus for SeekDB and cross for Neon', () => {
    const col = (system: string) => ({
      key: system,
      record: makeRecord({ system }),
    });
    expect(seriesStyle(col('Doltgres'), 0).shape).toBe('circle');
    expect(seriesStyle(col('Dolt'), 1).shape).toBe('square');
    expect(seriesStyle(col('Chronos'), 2).shape).toBe('triangle');
    expect(seriesStyle(col('MatrixOne'), 3).shape).toBe('diamond');
    expect(seriesStyle(col('file_copy'), 4).shape).toBe('triangle-down');
    expect(seriesStyle(col('SeekDB'), 5).shape).toBe('plus');
    expect(seriesStyle(col('Neon'), 6).shape).toBe('cross');
  });

  it('defaults plots to Median latency, switches to Mean when selected, omits unmeasured storage, and keeps execution modes separate', () => {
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
    const undefinedStorageRecord = makeRecord({
      system: 'MatrixOne',
      source: 'mo-undefined.json',
      setup_storage_bytes: undefined,
      points: [
        {
          id: 'commit:rows=1',
          verb: 'commit',
          status: 'ok',
          latency: { n: 10, p50: 0.04 },
          storage: { n: 10, p50: 0 },
        },
      ],
    });

    const measurements = measurementsFor(
      [simRecord, nativeRecord, unmeasuredRecord, undefinedStorageRecord],
      fullPaperGrid,
    );
    const columns = columnsFor(measurements);
    const commitRowsAxis = resolvePaperAxis('commit:rows', fullPaperGrid)!;
    const panel = buildFigure3Panel(commitRowsAxis, measurements, columns);

    expect(panel.omittedUnmeasuredStorage).toBe(3);
    expect(panel.series).toHaveLength(2);

    const simSeries = panel.series.find((s) => !s.nativeOnly);
    const nativeSeries = panel.series.find((s) => s.nativeOnly);
    expect(simSeries).toBeDefined();
    expect(nativeSeries).toBeDefined();
    expect(simSeries!.style.dashed).toBe(false);
    expect(nativeSeries!.style.dashed).toBe(true);

    expect(simSeries!.points).toHaveLength(2);
    expect(simSeries!.points[0]!.latencySec).toBeCloseTo(0.01);
    expect(simSeries!.points[0]!.storageBytes).toBe(0);
    expect(simSeries!.points[0]!.radius).toBeCloseTo(MARKER_RADIUS_MIN);
    expect(simSeries!.points[1]!.latencySec).toBeCloseTo(0.025);
    expect(simSeries!.points[1]!.storageBytes).toBe(65_536);
    expect(simSeries!.points[1]!.radius).toBeCloseTo(MARKER_RADIUS_MAX);

    const meanPanel = buildFigure3Panel(
      commitRowsAxis,
      measurements,
      columns,
      'mean',
    );
    const meanSim = meanPanel.series.find((s) => !s.nativeOnly);
    expect(meanSim!.points[0]!.latencySec).toBeCloseTo(0.02);
    expect(meanSim!.points[1]!.latencySec).toBeCloseTo(0.08);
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
    expect(zeroOnlyScale.hasNegative).toBe(false);
    expect(zeroOnlyScale.ticks).toEqual([0, 4096]);
    expect(zeroOnlyScale.ticks.every((tick) => tick >= 0)).toBe(true);
    expect(Number.isFinite(zeroOnlyScale.map(0))).toBe(true);
    expect(zeroOnlyScale.map(0)).toBeLessThan(zeroOnlyScale.map(4096));
  });

  it('uses base-10 decade ticks for latency axes', () => {
    const tight = buildLatencyScale([0.012, 0.024], [200, 18], 4);
    expect(tight.ticks).toEqual([0.01, 0.1]);
    expect(tight.ticks.map(axisLatencyText)).toEqual(['10 ms', '100 ms']);

    const fiveDecades = buildLatencyScale([0.002, 5], [200, 18], 5);
    expect(fiveDecades.ticks).toEqual([0.001, 0.01, 0.1, 1, 10]);
    expect(fiveDecades.ticks.map(axisLatencyText)).toEqual([
      '1 ms',
      '10 ms',
      '100 ms',
      '1 s',
      '10 s',
    ]);

    const wide = buildLatencyScale([0.002, 15], [200, 18], 5);
    expect(wide.ticks.length).toBeLessThanOrEqual(5);
    expect(wide.ticks[0]!).toBeLessThanOrEqual(0.002);
    expect(wide.ticks[wide.ticks.length - 1]!).toBeGreaterThanOrEqual(15);
    for (const tick of wide.ticks) {
      const log10 = Math.log10(tick);
      expect(Math.abs(log10 - Math.round(log10))).toBeLessThan(1e-9);
    }
  });

  it('rejects concurrent delete:parallel from single-client scatter-path panels', () => {
    const parallelAxis = resolvePaperAxis('delete:parallel', fullPaperGrid)!;
    const panel = buildFigure3Panel(parallelAxis, [], []);
    expect(panel.series).toEqual([]);
  });
});

describe('Concurrent branch deletion plot and shared latency scale', () => {
  it('extracts delete:parallel using Median by default and Mean when selected across series', () => {
    const skewedBatchReps = Array.from({ length: 10 }, (_, idx) => ({
      status: 'OK',
      latency: idx < 9 ? 0.12 : 1.12,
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
    expect(simSeries.points[1]!.latencySec).toBeCloseTo(0.12);

    const fig4Mean = buildFigure4Data(
      measurements,
      columns,
      fullPaperGrid,
      'mean',
    );
    const simMean = fig4Mean.series.find((s) => !s.nativeOnly)!;
    expect(simMean.points[1]!.latencySec).toBeCloseTo(0.22);

    const kScale = buildParallelKScale(fig4.kValues, [68, 600]);
    const yScale = buildLatencyScale(
      simSeries.points.map((p) => p.latencySec),
      [226, 18],
    );
    expect(kScale.map(1)).toBeLessThan(kScale.map(8));
    expect(kScale.map(8)).toBeLessThan(kScale.map(32));
    expect(yScale.map(0.48)).toBeLessThan(yScale.map(0.02));
  });

  it('renders accessible SVG plots with clean self-contained labels, shared Y-axis, and roving tabindex', () => {
    const rec = makeRecord({
      source: 'dolt-render.json',
      setup_storage_bytes: 120_000_000,
      storage_scope: 'database',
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
          id: 'branch:age=0',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.5 },
          storage: { n: 10, p50: 4096 },
        },
        {
          id: 'branch:age=128',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 1.8 },
          storage: { n: 10, p50: 16_384 },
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
    const livePanel = buildFigure3Panel(
      resolvePaperAxis('branch:live', fullPaperGrid)!,
      measurements,
      columns,
    );
    const agePanel = buildFigure3Panel(
      resolvePaperAxis('branch:age', fullPaperGrid)!,
      measurements,
      columns,
    );
    const shared = sharedFigure3LatencyValues([livePanel, agePanel]);
    const fig4 = buildFigure4Data(measurements, columns, fullPaperGrid);
    const legendEntries = collectLegendEntries([livePanel, agePanel, fig4]);

    const html = renderToStaticMarkup(
      createElement(
        TipProvider,
        null,
        createElement(
          'div',
          null,
          createElement(SeriesLegend, {
            entries: legendEntries,
            showSizeKey: true,
          }),
          createElement(LatencyStoragePlot, {
            data: livePanel,
            sharedLatencyValues: shared,
          }),
          createElement(LatencyStoragePlot, {
            data: agePanel,
            sharedLatencyValues: shared,
          }),
          createElement(ConcurrentDeletePlot, { data: fig4 }),
        ),
      ),
    );

    expect(html).toContain('Marker grows with the condition');
    expect(html).not.toContain('Plots always show Median latency.');
    expect(html).toContain('>Storage Overhead<');
    expect(html).toContain('Branches deleted at once (log)');
    expect(html).toContain('+4 KB');
    expect(html).not.toContain('Figure 3');
    expect(html).not.toContain('Figure 4');
    expect(html).not.toContain('Simulation enabled');
    expect(html).not.toContain('KiB');

    const svgs = html.match(/<svg class="micro-fig-svg"[\s\S]*?<\/svg>/g) ?? [];
    expect(svgs).toHaveLength(3);
    const yTicksOf = (svg: string) =>
      [
        ...svg.matchAll(
          /<text class="micro-fig-tick" x="51"[^>]*>([^<]+)<\/text>/g,
        ),
      ].map((match) => match[1]);
    expect(yTicksOf(svgs[0]!)).toEqual(yTicksOf(svgs[1]!));
    expect(yTicksOf(svgs[0]!)).toContain('10 s');
    expect(
      svgs[0]!.match(/class="micro-fig-marker" tabindex="0"/g),
    ).toHaveLength(1);
    expect(
      svgs[0]!.match(/class="micro-fig-marker" tabindex="-1"/g),
    ).toHaveLength(1);
  });

  it('gives multiple versions of the same system distinct labels, colors, and marker shapes', () => {
    const records: readonly ExtendedVerbRecord[] = [
      makeRecord({
        system: 'Doltgres',
        version: '1.4.0',
        source: 'dolt/verbs/v14.json',
        points: [
          {
            id: 'branch:live=1',
            verb: 'branch',
            status: 'ok',
            latency: { n: 10, p50: 0.02 },
            storage: { n: 10, p50: 4096 },
          },
        ],
      }),
      makeRecord({
        system: 'Doltgres',
        version: '1.5.0',
        source: 'dolt/verbs/v15.json',
        points: [
          {
            id: 'branch:live=1',
            verb: 'branch',
            status: 'ok',
            latency: { n: 10, p50: 0.01 },
            storage: { n: 10, p50: 4096 },
          },
        ],
      }),
      makeRecord({
        system: 'Dolt',
        version: '2.4.2',
        source: 'dolt_mysql/verbs/v24.json',
        points: [
          {
            id: 'branch:live=1',
            verb: 'branch',
            status: 'ok',
            latency: { n: 10, p50: 0.005 },
            storage: { n: 10, p50: 4096 },
          },
        ],
      }),
    ];
    const measurements = measurementsFor(records, fullPaperGrid);
    const columns = columnsFor(measurements);
    const panel = buildFigure3Panel(
      resolvePaperAxis('branch:live', fullPaperGrid)!,
      measurements,
      columns,
    );
    expect(panel.series.map((entry) => entry.label)).toEqual([
      'Dolt',
      'Doltgres v1.4.0',
      'Doltgres v1.5.0',
    ]);
    const [, v14, v15] = panel.series;
    expect(v14!.style.color).not.toBe(v15!.style.color);
    expect(v14!.style.shape).not.toBe(v15!.style.shape);
    expect(new Set(panel.series.map((entry) => entry.style.color)).size).toBe(
      3,
    );
  });
});

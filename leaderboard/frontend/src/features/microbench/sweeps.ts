import type { VerbRecord } from '../macrobench/types';
import {
  buildFigure3Panel,
  buildFigure4Data,
  sharedFigure3LatencyValues,
  type Figure3PanelData,
  type Figure4Data,
} from './figure-data';
import {
  columnsFor,
  measurementsFor,
  paperAxes,
  resolvePaperAxis,
  type Measurement,
  type SystemColumn,
  type VerbAxis,
} from './model';
import { CONCURRENT_DELETE_AXIS, PAPER_SINGLE_CLIENT_AXES } from './operations';
import type { Statistic } from './stats';
import { sharedProtocolSummary } from './sweep-model';

/** Everything the branch-operation sheets draw from one set of records. */
export interface BranchSweeps {
  /** The engine grid, narrowed to the benchmark's branch axes. */
  readonly grid: readonly VerbAxis[];
  readonly measurements: readonly Measurement[];
  readonly columns: readonly SystemColumn[];
  /** All columns before text search, so search hides columns without rescaling heatmaps. */
  readonly allColumns: readonly SystemColumn[];
  /** The repetition protocol, when every column ran the same one. */
  readonly sharedProtocol: string | null;
  /** The latency and storage plot of every single-client sweep, by axis key. */
  readonly panels: ReadonlyMap<string, Figure3PanelData>;
  /** The latencies of every single-client plot, so that all of them share one log scale. */
  readonly sharedLatencyValues: readonly number[];
  readonly concurrent: Figure4Data;
  readonly concurrentAxis: VerbAxis;
}

export function branchSweeps(
  records: readonly VerbRecord[],
  engineGrid: readonly VerbAxis[],
  statistic: Statistic = 'median',
  visibleRecord?: (record: VerbRecord) => boolean,
): BranchSweeps {
  const grid = paperAxes(engineGrid),
    allMeasurements = measurementsFor(records, grid),
    allColumns = columnsFor(allMeasurements),
    columns = visibleRecord
      ? allColumns.filter((column) => visibleRecord(column.record))
      : allColumns,
    allPanels = PAPER_SINGLE_CLIENT_AXES.flatMap((meta) => {
      const axis = resolvePaperAxis(meta.key, grid);
      return axis
        ? [buildFigure3Panel(axis, allMeasurements, allColumns, statistic)]
        : [];
    }),
    panels = visibleRecord
      ? PAPER_SINGLE_CLIENT_AXES.flatMap((meta) => {
          const axis = resolvePaperAxis(meta.key, grid);
          return axis
            ? [buildFigure3Panel(axis, allMeasurements, columns, statistic)]
            : [];
        })
      : allPanels;
  return {
    grid,
    measurements: allMeasurements,
    columns,
    allColumns,
    sharedProtocol: sharedProtocolSummary(columns),
    panels: new Map(panels.map((panel) => [panel.meta.key, panel])),
    sharedLatencyValues: sharedFigure3LatencyValues(allPanels),
    concurrent: buildFigure4Data(allMeasurements, columns, grid, statistic),
    concurrentAxis: resolvePaperAxis(CONCURRENT_DELETE_AXIS.key, grid)!,
  };
}

/** The panels of the given axis keys that exist, in the order of the keys. */
export const panelsOf = (
  sweeps: BranchSweeps,
  keys: readonly string[],
): readonly Figure3PanelData[] =>
  keys.flatMap((key) => {
    const panel = sweeps.panels.get(key);
    return panel ? [panel] : [];
  });

/** How many points the panels leave out because their storage was not measured. */
export const omittedStorage = (panels: readonly Figure3PanelData[]) =>
  panels.reduce((sum, panel) => sum + panel.omittedUnmeasuredStorage, 0);

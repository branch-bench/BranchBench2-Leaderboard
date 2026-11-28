import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { collectLegendEntries } from './figure-data';
import {
  ConcurrentDeletePlot,
  LatencyStoragePlot,
  SeriesLegend,
} from './figures';
import { count } from './format';
import { resolvePaperAxis, type Measurement } from './model';
import {
  axisKey,
  FIGURE_3_HIGHLIGHTED_KEYS,
  OPERATION_DESCRIPTIONS,
  operationAxesMeta,
  type BranchOperation,
  type PaperAxisMeta,
} from './operations';
import type { Statistic } from './stats';
import { HeatmapKey, SweepHeatmap } from './sweep';
import { omittedStorage, panelsOf, type BranchSweeps } from './sweeps';

/** What every branch-operation sheet reads and reports. */
interface SheetProps {
  readonly sweeps: BranchSweeps;
  readonly statistic: Statistic;
  /** The measurement whose evidence is open. */
  readonly selected: Measurement | null;
  /** The condition value under the pointer, in the selected plot or in its heatmap. */
  readonly hoverValue: number | null;
  readonly onHoverValue: (value: number | null) => void;
  readonly onOpen: (
    measurement: Measurement,
    opener: HTMLButtonElement,
  ) => void;
  /** Shows another sheet or another condition. */
  readonly onView: (view: {
    readonly operation?: BranchOperation;
    readonly condition: string;
  }) => void;
}

/** One plot of a sheet. Selecting the plot shows its measurements in the heatmap below. */
function Plate({
  active,
  batch = false,
  title,
  onPick,
  children,
}: {
  active: boolean;
  /** The plot times a whole batch, not one call. */
  batch?: boolean;
  title: ReactNode;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <figure
      className={clsx(
        'micro-plate',
        active && 'is-active',
        batch && 'is-batch',
      )}
    >
      <button
        type="button"
        className="micro-plate-btn"
        aria-pressed={active}
        onClick={onPick}
      >
        {title}
      </button>
      <div className="micro-plate-plot" onClick={onPick}>
        {children}
      </div>
    </figure>
  );
}

function OmittedStorageNote({ points }: { points: number }) {
  if (points <= 0) return null;
  return (
    <p className="micro-fig-note">
      Omitted {count(points, 'point')} where storage was not measured.
    </p>
  );
}

/** The six key sweeps, the measurements of the selected one, and concurrent branch deletion. */
export function OverviewSheet({
  sweeps,
  statistic,
  selected,
  hoverValue,
  onHoverValue,
  onOpen,
  onView,
  activeKey,
  hoverParallel,
  onHoverParallel,
}: SheetProps & {
  /** The axis key of the selected sweep. */
  readonly activeKey: string;
  /** The count of deleted branches under the pointer, in the concurrent plot or in its heatmap. */
  readonly hoverParallel: number | null;
  readonly onHoverParallel: (value: number | null) => void;
}) {
  const panels = panelsOf(sweeps, FIGURE_3_HIGHLIGHTED_KEYS),
    active = sweeps.panels.get(activeKey) ?? panels[0] ?? null,
    legend = collectLegendEntries([...panels, sweeps.concurrent]),
    heatmap = {
      measurements: sweeps.measurements,
      columns: sweeps.columns,
      statistic,
      selected,
      onOpen,
    };
  return (
    <div className="micro-overview" id="micro-overview">
      <div className="micro-sheet-head">
        <div className="micro-sheet-head-live" aria-live="polite">
          {active ? (
            <div className="micro-sheet-summary" key={active.meta.key}>
              <div className="micro-sheet-copy">
                <h2 className="micro-active-heading">
                  <span className="micro-active-op">{active.meta.verb}</span>
                  <span>{active.meta.titleLabel}</span>
                </h2>
                <p className="micro-op-desc">{active.meta.description}</p>
              </div>
              <button
                type="button"
                className="micro-inline-btn"
                onClick={() =>
                  onView({
                    operation: active.meta.verb,
                    condition: active.meta.name,
                  })
                }
              >
                All{' '}
                {count(operationAxesMeta(active.meta.verb).length, 'condition')}{' '}
                for {active.meta.verb}
              </button>
            </div>
          ) : (
            <div className="micro-sheet-copy">
              <h2>Key sweeps</h2>
              <p className="micro-op-desc">
                Select a plot to inspect its latency and storage measurements
                below.
              </p>
            </div>
          )}
        </div>
        <SeriesLegend
          entries={legend}
          showSizeKey={legend.length > 0}
          medianNote={statistic === 'mean'}
        />
      </div>
      <div className="micro-plate-grid is-overview" id="micro-tradeoff-grid">
        {panels.map((panel) => {
          const isSelected = panel.meta.key === activeKey;
          return (
            <Plate
              key={panel.meta.key}
              active={isSelected}
              title={
                <>
                  <span className="micro-plate-op">{panel.meta.verb}</span>
                  <span className="micro-plate-title">
                    {panel.meta.titleLabel}
                  </span>
                </>
              }
              onPick={() => {
                onHoverValue(null);
                onView({ condition: panel.meta.key });
              }}
            >
              <LatencyStoragePlot
                data={panel}
                sharedLatencyValues={sweeps.sharedLatencyValues}
                compact
                hoverValue={isSelected ? hoverValue : null}
                onHoverValue={isSelected ? onHoverValue : undefined}
              />
            </Plate>
          );
        })}
      </div>
      <OmittedStorageNote points={omittedStorage(panels)} />
      {active && (
        <section className="micro-sweep-section" key={active.meta.key}>
          <SweepHeatmap
            {...heatmap}
            axis={active.axis}
            showOperationInHead
            hoverValue={hoverValue}
            onHoverValue={onHoverValue}
            scrollKey={`overview-${active.meta.key}`}
          />
          <HeatmapKey sharedProtocol={sweeps.sharedProtocol} />
        </section>
      )}

      <section
        className="micro-concurrent-band"
        id="micro-concurrent-delete"
        aria-labelledby="micro-concurrent-title"
      >
        <div className="micro-sheet-head">
          <div className="micro-sheet-summary">
            <div className="micro-sheet-copy">
              <h2 id="micro-concurrent-title">Concurrent branch deletion</h2>
              <p className="micro-op-desc">
                Median batch wall-clock elapsed time against <em>k</em> branches
                deleted at once, one client per branch (<code>W = 1</code>, 100
                rows and one commit per branch).
              </p>
            </div>
            <button
              type="button"
              className="micro-inline-btn"
              onClick={() =>
                onView({ operation: 'delete', condition: 'parallel' })
              }
            >
              Open delete sheet
            </button>
          </div>
        </div>
        <div
          className={clsx(
            'micro-concurrent-layout',
            sweeps.columns.length <= 3 && 'is-split',
          )}
        >
          <div className="micro-concurrent-plot">
            <ConcurrentDeletePlot
              data={sweeps.concurrent}
              hoverValue={hoverParallel}
              onHoverValue={onHoverParallel}
            />
          </div>
          <div className="micro-concurrent-table">
            <SweepHeatmap
              {...heatmap}
              axis={sweeps.concurrentAxis}
              hoverValue={hoverParallel}
              onHoverValue={onHoverParallel}
              scrollKey="overview-parallel"
            />
          </div>
        </div>
      </section>
    </div>
  );
}

/** One branch operation: a plot per condition, and the measurements of the selected condition. */
export function OperationSheet({
  sweeps,
  statistic,
  selected,
  hoverValue,
  onHoverValue,
  onOpen,
  onView,
  operation,
  active,
}: SheetProps & {
  readonly operation: BranchOperation;
  /** The selected condition of the operation. */
  readonly active: PaperAxisMeta;
}) {
  const metas = operationAxesMeta(operation),
    panels = panelsOf(
      sweeps,
      metas
        .filter((meta) => meta.kind === 'single-client')
        .map((meta) => meta.key),
    ),
    legend = collectLegendEntries(
      operation === 'delete' ? [...panels, sweeps.concurrent] : panels,
    ),
    axis = resolvePaperAxis(active.key, sweeps.grid);
  return (
    <div className="micro-op-sheet" id={`micro-sheet-${operation}`}>
      <div className="micro-sheet-head">
        <div>
          <h2>{operation}</h2>
          <p className="micro-op-desc">{OPERATION_DESCRIPTIONS[operation]}</p>
        </div>
        <SeriesLegend
          entries={legend}
          showSizeKey={panels.some((panel) => panel.series.length > 0)}
          medianNote={statistic === 'mean'}
        />
      </div>

      <div className={clsx('micro-plate-grid', `is-cols-${metas.length}`)}>
        {metas.map((meta) => {
          const isSelected = active.key === meta.key,
            batch = meta.kind === 'concurrent',
            panel = sweeps.panels.get(meta.key),
            hover = {
              hoverValue: isSelected ? hoverValue : null,
              onHoverValue: isSelected ? onHoverValue : undefined,
            };
          return (
            <Plate
              key={meta.key}
              active={isSelected}
              batch={batch}
              title={
                <>
                  <span className="micro-plate-title">{meta.titleLabel}</span>
                  {batch && (
                    <span className="micro-plate-sub">Batch wall-clock</span>
                  )}
                </>
              }
              onPick={() => {
                onHoverValue(null);
                onView({ condition: meta.name });
              }}
            >
              {batch ? (
                <ConcurrentDeletePlot
                  data={sweeps.concurrent}
                  compact
                  {...hover}
                />
              ) : panel ? (
                <LatencyStoragePlot
                  data={panel}
                  sharedLatencyValues={sweeps.sharedLatencyValues}
                  compact={metas.length >= 3}
                  {...hover}
                />
              ) : null}
            </Plate>
          );
        })}
      </div>
      <OmittedStorageNote points={omittedStorage(panels)} />

      {axis && (
        <section className="micro-sweep-section" key={axisKey(axis)}>
          <div className="micro-sweep-bar">
            <p className="micro-sweep-desc">
              <strong>{active.titleLabel}.</strong> {active.description}
            </p>
          </div>
          <SweepHeatmap
            axis={axis}
            measurements={sweeps.measurements}
            columns={sweeps.columns}
            statistic={statistic}
            selected={selected}
            hoverValue={hoverValue}
            onHoverValue={onHoverValue}
            onOpen={onOpen}
            scrollKey={`op-${axisKey(axis)}`}
          />
          <HeatmapKey sharedProtocol={sweeps.sharedProtocol} />
        </section>
      )}
    </div>
  );
}

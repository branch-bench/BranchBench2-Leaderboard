import { clsx } from 'clsx';
import { useState, type ReactNode } from 'react';
import { collectLegendEntries } from './figure-data';
import {
  ConcurrentDeletePlot,
  LatencyStoragePlot,
  MiniConcurrentDeletePlot,
  MiniTradeoffPlot,
  SeriesLegend,
} from './figures';
import { count } from './format';
import { resolvePaperAxis, type Measurement } from './model';
import {
  axisKey,
  BRANCH_OPERATIONS,
  OPERATION_DESCRIPTIONS,
  OPERATION_GLOSSES,
  operationAxesMeta,
  OVERVIEW_DEFAULT_KEYS,
  overviewOperationAxes,
  paperAxisMetaByKey,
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

/** All eight branch operations in a compact 1x8 strip, paired with an equal-height focus stage and condition radio cards. */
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
  const [rememberedByOp, setRememberedByOp] = useState<
    Readonly<Record<BranchOperation, string>>
  >(() => ({ ...OVERVIEW_DEFAULT_KEYS }));

  const activeMeta =
      paperAxisMetaByKey(activeKey) ??
      paperAxisMetaByKey(OVERVIEW_DEFAULT_KEYS.branch)!,
    activeOp = activeMeta.verb,
    opAxes = overviewOperationAxes(activeOp),
    activeIsBatch = activeMeta.kind === 'concurrent',
    activePanel = activeIsBatch
      ? null
      : (sweeps.panels.get(activeMeta.key) ?? null),
    activeAxis = activeIsBatch
      ? sweeps.concurrentAxis
      : (activePanel?.axis ?? resolvePaperAxis(activeMeta.key, sweeps.grid)),
    legend = collectLegendEntries([
      ...sweeps.panels.values(),
      sweeps.concurrent,
    ]),
    heatmap = {
      measurements: sweeps.measurements,
      columns: sweeps.columns,
      statistic,
      selected,
      onOpen,
    };

  const stripItems = BRANCH_OPERATIONS.map((op) => {
    const shownKey = op === activeOp ? activeMeta.key : rememberedByOp[op];
    const shownMeta =
      paperAxisMetaByKey(shownKey) ??
      paperAxisMetaByKey(OVERVIEW_DEFAULT_KEYS[op])!;
    return {
      op,
      shownMeta,
      panel:
        shownMeta.kind === 'single-client'
          ? (sweeps.panels.get(shownMeta.key) ?? null)
          : null,
      sweepCount: operationAxesMeta(op).length,
    };
  });

  const pickCondition = (meta: PaperAxisMeta) => {
    onHoverValue(null);
    setRememberedByOp((prev) =>
      prev[meta.verb] === meta.key ? prev : { ...prev, [meta.verb]: meta.key },
    );
    onView({ condition: meta.key });
  };

  return (
    <div className="micro-overview" id="micro-overview">
      <div className="micro-atlas-top">
        <p className="micro-atlas-prompt">
          Select one of the eight branch operations to inspect its conditions
          and measurements below.
        </p>
        <SeriesLegend
          entries={legend}
          showSizeKey={legend.length > 0}
          medianNote={statistic === 'mean'}
        />
      </div>

      <div
        className="micro-mini-grid"
        id="micro-tradeoff-grid"
        role="group"
        aria-label="Branch operations overview"
      >
        {stripItems.map(({ op, shownMeta, panel, sweepCount }) => {
          const isSelected = op === activeOp;
          return (
            <figure
              key={op}
              className={clsx('micro-mini-plate', isSelected && 'is-active')}
            >
              <button
                type="button"
                className="micro-mini-btn"
                aria-pressed={isSelected}
                onClick={() => pickCondition(shownMeta)}
              >
                <span className="micro-mini-top">
                  <span className="micro-mini-op">{op}</span>
                  <span className="micro-mini-count">{sweepCount} sweeps</span>
                </span>
                <span className="micro-mini-gloss">
                  {OPERATION_GLOSSES[op]}
                </span>
                <span className="micro-mini-plot">
                  {shownMeta.kind === 'concurrent' ? (
                    <MiniConcurrentDeletePlot data={sweeps.concurrent} />
                  ) : panel ? (
                    <MiniTradeoffPlot
                      data={panel}
                      sharedLatencyValues={sweeps.sharedLatencyValues}
                    />
                  ) : null}
                </span>
                <span className="micro-mini-cond">{shownMeta.titleLabel}</span>
              </button>
            </figure>
          );
        })}
      </div>

      <section
        className="micro-atlas-focus"
        aria-labelledby="micro-atlas-active-heading"
      >
        <div className="micro-atlas-op-head" aria-live="polite">
          <div className="micro-sheet-summary" key={activeOp}>
            <div className="micro-sheet-copy">
              <h2
                className="micro-active-heading"
                id="micro-atlas-active-heading"
              >
                <span className="micro-active-op">{activeOp}</span>
                <span>{activeMeta.titleLabel}</span>
              </h2>
              <p className="micro-op-desc">
                {OPERATION_DESCRIPTIONS[activeOp]}
              </p>
            </div>
            <button
              type="button"
              className="micro-inline-btn"
              onClick={() =>
                onView({
                  operation: activeOp,
                  condition: activeMeta.name,
                })
              }
            >
              All {count(opAxes.length, 'plot')} side by side
            </button>
          </div>
        </div>

        <div className="micro-atlas-stage">
          <div className="micro-atlas-graph-col">
            <figure className="micro-atlas-plot-plate" key={activeMeta.key}>
              <figcaption className="micro-atlas-plot-head">
                <div className="micro-atlas-plot-title-row">
                  <span className="micro-atlas-plot-title">
                    {activeMeta.titleLabel}
                  </span>
                  <span className="micro-atlas-plot-sub">
                    {activeIsBatch ? 'Batch wall-clock' : 'Latency vs. storage'}
                  </span>
                </div>
                <p className="micro-atlas-plot-desc">
                  {activeMeta.description}
                </p>
              </figcaption>
              <div className="micro-atlas-plot-body">
                {activeIsBatch ? (
                  <ConcurrentDeletePlot
                    data={sweeps.concurrent}
                    hoverValue={hoverValue}
                    onHoverValue={onHoverValue}
                  />
                ) : activePanel ? (
                  <LatencyStoragePlot
                    data={activePanel}
                    sharedLatencyValues={sweeps.sharedLatencyValues}
                    hoverValue={hoverValue}
                    onHoverValue={onHoverValue}
                  />
                ) : null}
              </div>
              {activePanel && (
                <OmittedStorageNote
                  points={activePanel.omittedUnmeasuredStorage}
                />
              )}
              <p className="micro-atlas-plot-foot">
                Hover a marker or table row to highlight both.{' '}
                {activeIsBatch
                  ? 'Batch wall-clock plots stay on Median.'
                  : 'Tradeoff plots stay on Median latency.'}
              </p>
            </figure>
          </div>

          <div className="micro-atlas-table-col">
            <fieldset className="micro-cond-fieldset">
              <legend className="sr-only">
                Condition sweep for {activeOp}
              </legend>
              <div
                className={clsx('micro-cond-grid', `is-count-${opAxes.length}`)}
              >
                {opAxes.map((meta) => {
                  const checked = meta.key === activeMeta.key;
                  const inputId = `micro-cond-${meta.key.replace(':', '-')}`;
                  return (
                    <div
                      key={meta.key}
                      className={clsx(
                        'micro-cond-card',
                        checked && 'is-checked',
                      )}
                    >
                      <input
                        type="radio"
                        id={inputId}
                        name={`micro-overview-cond-${activeOp}`}
                        className="micro-cond-radio"
                        checked={checked}
                        onChange={() => pickCondition(meta)}
                      />
                      <label htmlFor={inputId} className="micro-cond-label">
                        <span className="micro-cond-title">
                          {meta.titleLabel}
                        </span>
                        <span className="micro-cond-desc">
                          {meta.shortDescription}
                        </span>
                      </label>
                    </div>
                  );
                })}
              </div>
            </fieldset>

            {activeAxis && (
              <div className="micro-atlas-heatmap" key={activeMeta.key}>
                <SweepHeatmap
                  {...heatmap}
                  axis={activeAxis}
                  hoverValue={hoverValue}
                  onHoverValue={onHoverValue}
                  scrollKey={`overview-${activeMeta.key}`}
                />
              </div>
            )}
          </div>
        </div>

        <HeatmapKey sharedProtocol={sweeps.sharedProtocol} />
      </section>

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

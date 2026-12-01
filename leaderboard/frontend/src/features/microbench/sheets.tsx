import { clsx } from 'clsx';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Heatmap } from '../../components/heatmap';
import { collectLegendEntries } from './figure-data';
import {
  ConcurrentDeletePlot,
  LatencyStoragePlot,
  SeriesLegend,
} from './figures';
import { count } from './format';
import { resolvePaperAxis, sourceKey, type Measurement } from './model';
import { MatrixCell, SystemHead } from './matrix-cell';
import {
  OperationDagGlyph,
  OperationDagKey,
  OperationDiagram,
} from './operation-diagrams';
import {
  axisKey,
  axisNote,
  BRANCH_OPERATIONS,
  OVERVIEW_DEFAULT_KEYS,
  overviewOperationAxes,
  paperAxisMetaByKey,
  OPERATION_DESCRIPTIONS,
  OPERATION_GLOSSES,
  operationAxesMeta,
  type BranchOperation,
  type PaperAxisMeta,
} from './operations';
import type { Statistic } from './stats';
import { HeatmapKey, MeasurementReading, SweepHeatmap } from './sweep';
import { baselineRows, sweepColumnHeads } from './sweep-model';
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
}: SheetProps & {
  /** The axis key of the selected sweep. */
  readonly activeKey: string;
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
      scaleColumns: sweeps.allColumns,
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
    <div className="micro-overview">
      <div className="micro-atlas-top">
        <p className="micro-atlas-prompt">
          Select one of the eight branch operations to inspect its conditions
          and measurements below.
        </p>
        <OperationDagKey />
      </div>

      <div
        className="micro-mini-grid"
        id="micro-tradeoff-grid"
        role="group"
        aria-label="Branch operations overview"
      >
        {stripItems.map(({ op, shownMeta, sweepCount }) => {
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
                  <OperationDagGlyph operation={op} />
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
          <SeriesLegend
            entries={legend}
            showSizeKey={!activeIsBatch && legend.length > 0}
          />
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
                Hover a marker or table row to highlight both.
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
                  showNote={false}
                  hoverValue={hoverValue}
                  onHoverValue={onHoverValue}
                  scrollKey={`overview-${activeMeta.key}`}
                />
              </div>
            )}
          </div>
        </div>

        {activeAxis && axisNote(activeAxis) && (
          <p className="micro-sweep-note">{axisNote(activeAxis)}</p>
        )}
        <HeatmapKey sharedProtocol={sweeps.sharedProtocol} />
      </section>
    </div>
  );
}

const baselineCellId = (measurement: Measurement) =>
  `micro-cell-baseline-${encodeURIComponent(sourceKey(measurement))}`;

/** All eight branch operations compared at the W = 1 baseline, each linking to its dedicated sweep tab. */
export function BaselineSheet({
  sweeps,
  statistic,
  selected,
  onOpen,
  onSelectOperation,
}: {
  readonly sweeps: BranchSweeps;
  readonly statistic: Statistic;
  readonly selected: Measurement | null;
  readonly onOpen: (
    measurement: Measurement,
    opener: HTMLButtonElement,
  ) => void;
  readonly onSelectOperation: (operation: BranchOperation) => void;
}) {
  if (!sweeps.columns.length) return null;
  const rows = baselineRows(
    sweeps.measurements,
    sweeps.columns,
    sweeps.grid,
    statistic,
    sweeps.allColumns,
  );
  return (
    <section
      className="micro-baseline"
      aria-labelledby="micro-baseline-heading"
    >
      <header className="micro-sheet-head">
        <h2 id="micro-baseline-heading">Baseline latency by operation</h2>
        <p className="micro-op-desc">
          At W = 1 (1 warehouse): per-call latency and median storage delta.
        </p>
      </header>
      <div
        className="micro-baseline-table"
        style={{ '--micro-cols': sweeps.columns.length } as CSSProperties}
      >
        <Heatmap
          variant="matrix"
          regionLabel={`Baseline latency by operation at W = 1: ${statistic} latency and storage overhead`}
          remember={{ group: 'micro-sweep', key: 'overview-baseline' }}
          aria-labelledby="micro-baseline-heading"
          corner="Operation (W = 1)"
          columns={sweepColumnHeads(sweeps.columns).map(
            ({ key, system, meta, label }) => ({
              key,
              label,
              head: <SystemHead system={system}>{meta}</SystemHead>,
            }),
          )}
          groups={[
            {
              key: 'baseline',
              label: 'Branch operations at W = 1',
              rows: rows.map(({ operation, cells }) => {
                const sweepCount = operationAxesMeta(operation).length;
                return {
                  key: operation,
                  head: (
                    <button
                      type="button"
                      className="micro-op-row-btn"
                      onClick={() => onSelectOperation(operation)}
                    >
                      <span className="micro-op-row-main">
                        <span className="micro-op-row-name">{operation}</span>
                        <span className="micro-op-row-gloss">
                          {OPERATION_GLOSSES[operation]}
                        </span>
                      </span>
                      <span className="micro-op-row-sweeps">
                        {count(sweepCount, 'sweep')} →
                      </span>
                    </button>
                  ),
                  cells,
                };
              }),
            },
          ]}
          isSelected={(measurement) =>
            selected !== null && sourceKey(selected) === sourceKey(measurement)
          }
          renderCell={(cell, open) => (
            <MatrixCell
              id={baselineCellId(cell.subject)}
              fastest={cell.kind === 'value' && cell.fastest}
              selected={open}
              onOpen={(opener) => onOpen(cell.subject, opener)}
            >
              <MeasurementReading cell={cell} statistic={statistic} />
            </MatrixCell>
          )}
        />
      </div>
      <HeatmapKey sharedProtocol={sweeps.sharedProtocol} />
    </section>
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
      <div className="micro-sheet-head has-diagram">
        <div className="micro-sheet-head-copy">
          <h2>{operation}</h2>
          <p className="micro-op-desc">{OPERATION_DESCRIPTIONS[operation]}</p>
        </div>
        <OperationDiagram operation={operation} />
      </div>

      <SeriesLegend
        entries={legend}
        showSizeKey={panels.some((panel) => panel.series.length > 0)}
      />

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
      <p className="micro-fig-note">
        {active.kind === 'concurrent' ? (
          <>
            Concurrent deletion: one client deletes each branch. The plot shows
            the {statistic} time for all deletions to finish.
          </>
        ) : (
          <>
            Single-client plots show {statistic} latency against the median
            change in storage after each call. Larger points represent larger
            condition values.
          </>
        )}
      </p>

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
            scaleColumns={sweeps.allColumns}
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

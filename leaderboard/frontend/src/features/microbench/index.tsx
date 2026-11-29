import { useEffect, useMemo, useState } from 'react';
import { BoardControls } from '../../app/board-controls';
import { useCellEvidence } from '../../app/cell-evidence';
import { useApp } from '../../app/context';
import { Modes } from '../../components/modes';
import type { PublishedRecord } from '../../data/types';
import { matchesFilters } from '../../domain/filter';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { BranchEvidencePanel } from './branch-evidence';
import { DataOperations, DataOpsEvidencePanel } from './dataops';
import { dataOpsKey, type DataOpsMeasurement } from './dataops-model';
import { sourceKey, type Measurement } from './model';
import {
  axisKey,
  CONCURRENT_DELETE_AXIS,
  isBranchOperation,
  matchOperationCondition,
  operationAxesMeta,
  OVERVIEW_DEFAULT_KEYS,
  paperAxisMetaByKey,
} from './operations';
import { OperationSheet, OverviewSheet } from './sheets';
import { STATISTICS, type Statistic } from './stats';
import { branchSweeps } from './sweeps';
import {
  microTabs,
  OperationTabBar,
  SimulationCheckbox,
  tabId,
  type MicroTab,
} from './tabs';

export { MicroMethodology } from './methodology';

/** The cell whose evidence is open: a branch-operation condition or a data-operation point. */
type MicroSelection =
  | { readonly lane: 'branch'; readonly measurement: Measurement }
  | { readonly lane: 'data'; readonly measurement: DataOpsMeasurement };

/**
 * The Microbenchmark: the records of the selected host as an overview, one sheet per branch operation and the data
 * operations. It owns which sheet and condition show, the hover that links a plot to its heatmap, and the open evidence.
 */
export function MicrobenchView() {
  const { bootstrap, state, dispatch } = useApp();
  const { filters, search, statistic, simulation, operation, condition } =
    state.micro;
  const evidence = useCellEvidence<MicroSelection>('micro-evidence-title');
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const [hoverParallel, setHoverParallel] = useState<number | null>(null);
  const clearHover = () => {
    setHoverValue(null);
    setHoverParallel(null);
  };

  const { host } = state;
  const shownOnHost = useMemo(() => {
    const shown = (record: PublishedRecord) =>
      hostKey(record) === host &&
      matchesFilters(record, filters) &&
      matchesSearch(record, search);
    return {
      verbs: bootstrap.verbs.filter(shown),
      dataOps: bootstrap.dataOps.filter(shown),
    };
  }, [bootstrap, host, filters, search]);
  const hostHasRecords = bootstrap.verbs.some(
      (record) => hostKey(record) === host,
    ),
    hostHasDataOps = bootstrap.dataOps.some(
      (record) => hostKey(record) === host,
    ),
    otherModeExists = shownOnHost.verbs.some(
      (record) => record.native_only === simulation,
    );
  const sweeps = useMemo(
    () =>
      branchSweeps(
        shownOnHost.verbs.filter((record) => record.native_only !== simulation),
        bootstrap.verbsGrid,
      ),
    [shownOnHost, simulation, bootstrap.verbsGrid],
  );

  const activeTab: MicroTab =
    operation === 'data' && hostHasDataOps
      ? 'data'
      : isBranchOperation(operation)
        ? operation
        : '';
  const overviewKey =
    paperAxisMetaByKey(condition)?.key ?? OVERVIEW_DEFAULT_KEYS.branch;
  const operationAxis =
    activeTab === '' || activeTab === 'data'
      ? null
      : (operationAxesMeta(activeTab).find((meta) => meta.name === condition) ??
        operationAxesMeta(activeTab)[0]!);
  /** The axes whose measurements the active sheet shows as cells. */
  const shownAxes =
    activeTab === ''
      ? [overviewKey, CONCURRENT_DELETE_AXIS.key]
      : operationAxis
        ? [operationAxis.key]
        : [];

  const selectTab = (next: MicroTab) => {
    clearHover();
    dispatch({
      type: 'microView',
      patch: {
        operation: next,
        // A branch operation keeps the condition family of the sheet that the reader leaves.
        condition:
          next === '' || next === 'data'
            ? ''
            : matchOperationCondition(
                next,
                activeTab === '' ? overviewKey : (operationAxis?.key ?? null),
              ),
      },
    });
  };

  // Evidence stays open only while its cell is on the active sheet.
  const onSheet = (selection: MicroSelection) =>
    selection.lane === 'branch'
      ? sweeps.measurements.some(
          (measurement) =>
            sourceKey(measurement) === sourceKey(selection.measurement) &&
            shownAxes.includes(axisKey(measurement.axis)),
        )
      : activeTab === 'data' &&
        shownOnHost.dataOps.includes(selection.measurement.record);
  const open = evidence.selection,
    selected = open && onSheet(open) ? open : null,
    dismissEvidence = evidence.dismiss;
  useEffect(() => {
    if (open && !selected) dismissEvidence();
  }, [dismissEvidence, open, selected]);

  const sheet = {
    sweeps,
    statistic,
    selected: selected?.lane === 'branch' ? selected.measurement : null,
    hoverValue,
    onHoverValue: setHoverValue,
    onOpen: (measurement: Measurement, opener: HTMLButtonElement) =>
      evidence.open({ lane: 'branch', measurement }, opener),
    onView: (patch: { operation?: string; condition: string }) =>
      dispatch({ type: 'microView', patch }),
  };

  return (
    <section
      className="suite-view microbench"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      <div className="micro-table-tools">
        <div className="micro-intro-copy">
          {activeTab === 'data' ? (
            <>
              <p className="table-caption">
                Single-client cells show {statistic} per-call latency and
                storage overhead. Concurrent cells show {statistic} per-call
                latency and throughput (ops/s). Select a cell for evidence and
                raw JSON.
              </p>
              <p className="micro-source">
                <span className="micro-ext-badge">Leaderboard extension</span>{' '}
                Source: verified SQL data-operation records from the pinned
                BranchBench2 engine ·{' '}
                <a className="micro-inline-link" href="#methodology">
                  Measurement rules
                </a>
              </p>
            </>
          ) : (
            <>
              <p className="table-caption">
                Each cell shows {statistic} latency and signed median storage
                overhead from one run. Select a cell for evidence and raw JSON.
              </p>
              <p className="micro-source">
                Source: verified branch-operation records from the pinned
                BranchBench2 engine ·{' '}
                <a className="micro-inline-link" href="#methodology">
                  Measurement rules
                </a>
              </p>
            </>
          )}
        </div>
        <div className="micro-table-actions">
          <div className="micro-statistic">
            <span id="micro-statistic-label">Latency</span>
            <Modes
              label="Latency statistic"
              variant="segmented"
              options={Object.entries(STATISTICS) as [Statistic, string][]}
              value={statistic}
              onChange={(next) =>
                dispatch({ type: 'microView', patch: { statistic: next } })
              }
            />
          </div>
          {activeTab !== 'data' && (
            <SimulationCheckbox
              checked={simulation}
              onChange={(next) => {
                clearHover();
                dispatch({ type: 'microView', patch: { simulation: next } });
              }}
            />
          )}
          {(hostHasRecords || hostHasDataOps) && <BoardControls />}
        </div>
      </div>

      {(hostHasRecords || hostHasDataOps) && (
        <OperationTabBar
          tabs={microTabs(hostHasDataOps)}
          active={activeTab}
          onSelect={selectTab}
        />
      )}

      <div
        className="micro-stage"
        key={activeTab || 'overview'}
        role="tabpanel"
        aria-labelledby={tabId(activeTab)}
      >
        {activeTab === 'data' ? (
          <DataOperations
            records={shownOnHost.dataOps}
            statistic={statistic}
            selected={selected?.lane === 'data' ? selected.measurement : null}
            onOpen={(measurement, opener) =>
              evidence.open({ lane: 'data', measurement }, opener)
            }
          />
        ) : !sweeps.measurements.length ? (
          <div className="micro-empty" role="status">
            <strong>
              {otherModeExists
                ? simulation
                  ? 'No simulation records for this host.'
                  : 'No native-only records for this host.'
                : 'No verified engine results.'}
            </strong>
            <span>
              {!hostHasRecords
                ? 'No branch-operation records are published for this host configuration.'
                : !shownOnHost.verbs.length
                  ? 'No branch-operation records match the search and filters.'
                  : simulation
                    ? 'No simulation-enabled branch-operation records are published for this host configuration.'
                    : 'No native-only branch-operation records are published for this host configuration.'}
            </span>
            {otherModeExists ? (
              <button
                type="button"
                className="link"
                onClick={() =>
                  dispatch({
                    type: 'microView',
                    patch: { simulation: !simulation },
                  })
                }
              >
                {simulation
                  ? 'Switch to native-only runs'
                  : 'Enable simulation'}
              </button>
            ) : (
              bootstrap.phase === 'local' && (
                <a className="link" href="run.html#microbench">
                  Run the microbenchmark
                </a>
              )
            )}
          </div>
        ) : operationAxis ? (
          <OperationSheet
            {...sheet}
            operation={operationAxis.verb}
            active={operationAxis}
          />
        ) : (
          <OverviewSheet
            {...sheet}
            activeKey={overviewKey}
            hoverParallel={hoverParallel}
            onHoverParallel={setHoverParallel}
          />
        )}
      </div>

      {selected?.lane === 'branch' && (
        <BranchEvidencePanel
          measurement={selected.measurement}
          statistic={statistic}
          onClose={evidence.close}
        />
      )}
      {selected?.lane === 'data' && (
        <DataOpsEvidencePanel
          key={dataOpsKey(selected.measurement)}
          measurement={selected.measurement}
          statistic={statistic}
          onClose={evidence.close}
        />
      )}
    </section>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { BoardControls } from '../../app/board-controls';
import { useCellEvidence } from '../../app/cell-evidence';
import { useApp } from '../../app/context';
import { ExecutionModeControl } from '../../components/execution-mode';
import { Modes } from '../../components/modes';
import type { PublishedRecord } from '../../data/types';
import { clearFilters, isFiltered, matchesFilters } from '../../domain/filter';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { BranchEvidencePanel } from './branch-evidence';
import { DataOperations, DataOpsEvidencePanel } from './dataops';
import { dataOpsKey, type DataOpsMeasurement } from './dataops-model';
import { configurationKey, sourceKey, type Measurement } from './model';
import {
  axisKey,
  OVERVIEW_DEFAULT_KEYS,
  paperAxisMetaByKey,
  isBranchOperation,
  matchOperationCondition,
  operationAxesMeta,
} from './operations';
import { BaselineSheet, OperationSheet, OverviewSheet } from './sheets';
import { STATISTICS, type Statistic } from './stats';
import { SummaryView } from './summary';
import { branchSweeps } from './sweeps';
import { microTabs, OperationTabBar, tabId, type MicroTab } from './tabs';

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
  const clearHover = () => {
    setHoverValue(null);
  };

  const { host } = state;
  const filteredOnHost = useMemo(() => {
    const onHost = (record: PublishedRecord) =>
      hostKey(record) === host && matchesFilters(record, filters);
    return {
      verbs: bootstrap.verbs.filter(onHost),
      dataOps: bootstrap.dataOps.filter(onHost),
    };
  }, [bootstrap, host, filters]);
  const shownDataOps = useMemo(
    () =>
      filteredOnHost.dataOps.filter((record) => matchesSearch(record, search)),
    [filteredOnHost.dataOps, search],
  );
  const matchingVerbs = useMemo(
    () =>
      filteredOnHost.verbs.filter((record) => matchesSearch(record, search)),
    [filteredOnHost.verbs, search],
  );
  const hostHasRecords = bootstrap.verbs.some(
      (record) => hostKey(record) === host,
    ),
    hostHasDataOps = bootstrap.dataOps.some(
      (record) => hostKey(record) === host,
    ),
    otherModeExists = matchingVerbs.some(
      (record) => record.native_only === simulation,
    );
  const sweeps = useMemo(
    () =>
      branchSweeps(
        filteredOnHost.verbs.filter(
          (record) => record.native_only !== simulation,
        ),
        bootstrap.verbsGrid,
        statistic,
        search.trim() ? (record) => matchesSearch(record, search) : undefined,
      ),
    [filteredOnHost.verbs, simulation, bootstrap.verbsGrid, statistic, search],
  );

  const activeTab: MicroTab =
    operation === 'data' && hostHasDataOps
      ? 'data'
      : operation === 'explorer'
        ? 'explorer'
        : isBranchOperation(operation)
          ? operation
          : '';
  const overviewKey =
    paperAxisMetaByKey(condition)?.key ?? OVERVIEW_DEFAULT_KEYS.branch;
  const operationAxis =
    activeTab === '' || activeTab === 'explorer' || activeTab === 'data'
      ? null
      : (operationAxesMeta(activeTab).find((meta) => meta.name === condition) ??
        operationAxesMeta(activeTab)[0]!);

  const selectTab = (next: MicroTab) => {
    clearHover();
    dispatch({
      type: 'microView',
      patch: {
        operation: next,
        // Keep the condition family when moving between Explorer and operation sheets.
        condition:
          next === '' || next === 'explorer' || next === 'data'
            ? ''
            : matchOperationCondition(next, operationAxis?.key ?? overviewKey),
      },
    });
  };

  // Evidence stays open only while its cell is on the active sheet.
  const onSheet = (selection: MicroSelection) =>
    selection.lane === 'branch'
      ? sweeps.columns.some(
          (column) =>
            column.key === configurationKey(selection.measurement.record),
        ) &&
        sweeps.measurements.some(
          (measurement) =>
            sourceKey(measurement) === sourceKey(selection.measurement) &&
            (activeTab === ''
              ? measurement.axis.name === 'scale' && measurement.value === 1
              : activeTab === 'explorer'
                ? axisKey(measurement.axis) === overviewKey
                : operationAxis !== null &&
                  axisKey(measurement.axis) === operationAxis.key),
        )
      : activeTab === 'data' &&
        shownDataOps.includes(selection.measurement.record);
  const open = evidence.selection,
    selected = open && onSheet(open) ? open : null,
    dismissEvidence = evidence.dismiss;
  useEffect(() => {
    if (open && !selected) dismissEvidence();
  }, [dismissEvidence, open, selected]);

  const openBranchEvidence = (
    measurement: Measurement,
    opener: HTMLButtonElement,
  ) => evidence.open({ lane: 'branch', measurement }, opener);

  const filtered = isFiltered(filters);
  const hasSearch = search.trim().length > 0;
  const resetFilters = () =>
    dispatch({
      type: 'filters',
      suite: 'micro',
      filters: clearFilters(filters),
    });
  const clearSearch = () => {
    dispatch({ type: 'search', suite: 'micro', search: '' });
    document.getElementById('matrix-search')?.focus();
  };
  const narrowedOut =
    hostHasRecords && !matchingVerbs.length && (hasSearch || filtered);

  const emptyBranchState = (
    <div className="micro-empty" role="status">
      <strong>
        {narrowedOut
          ? hasSearch
            ? `No system matches “${search.trim()}”.`
            : 'No system matches these filters.'
          : otherModeExists
            ? simulation
              ? 'No simulation records for this host.'
              : 'No native-only records for this host.'
            : 'No verified engine results.'}
      </strong>
      <span>
        {!hostHasRecords
          ? 'No branch-operation records are published for this host configuration.'
          : narrowedOut
            ? 'Clear the search or reset the filters to show all recorded systems on this host.'
            : simulation
              ? 'No simulation-enabled branch-operation records are published for this host configuration.'
              : 'No native-only branch-operation records are published for this host configuration.'}
      </span>
      {narrowedOut ? (
        <div className="micro-empty-actions">
          {hasSearch && (
            <button type="button" className="link" onClick={clearSearch}>
              Clear the search
            </button>
          )}
          {filtered && (
            <button type="button" className="link" onClick={resetFilters}>
              Reset the filters
            </button>
          )}
        </div>
      ) : otherModeExists ? (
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
            ? 'View native-only runs'
            : 'View simulation-enabled runs'}
        </button>
      ) : (
        bootstrap.phase === 'local' && (
          <a className="link" href="run.html#microbench">
            Run the microbenchmark
          </a>
        )
      )}
    </div>
  );

  const sheet = {
    sweeps,
    statistic,
    selected: selected?.lane === 'branch' ? selected.measurement : null,
    hoverValue,
    onHoverValue: setHoverValue,
    onOpen: openBranchEvidence,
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
            <ExecutionModeControl
              simulation={simulation}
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
        id={
          activeTab === ''
            ? 'micro-overview'
            : activeTab === 'explorer'
              ? 'micro-explorer'
              : undefined
        }
        key={`${activeTab || 'overview'}-${activeTab === 'data' ? 'data' : simulation ? 'sim' : 'native'}`}
        role="tabpanel"
        aria-labelledby={tabId(activeTab)}
      >
        {activeTab === 'data' ? (
          <DataOperations
            records={shownDataOps}
            statistic={statistic}
            selected={selected?.lane === 'data' ? selected.measurement : null}
            onOpen={(measurement, opener) =>
              evidence.open({ lane: 'data', measurement }, opener)
            }
            onClearSearch={hasSearch ? clearSearch : undefined}
            onResetFilters={filtered ? resetFilters : undefined}
          />
        ) : activeTab === '' ? (
          narrowedOut && !shownDataOps.length ? (
            emptyBranchState
          ) : (
            <div className="micro-overview-grid">
              <SummaryView />
              {sweeps.columns.length > 0 ? (
                <BaselineSheet {...sheet} onSelectOperation={selectTab} />
              ) : (
                emptyBranchState
              )}
            </div>
          )
        ) : activeTab === 'explorer' ? (
          !sweeps.columns.length ? (
            emptyBranchState
          ) : (
            <OverviewSheet {...sheet} activeKey={overviewKey} />
          )
        ) : !sweeps.columns.length ? (
          emptyBranchState
        ) : operationAxis ? (
          <OperationSheet
            {...sheet}
            operation={operationAxis.verb}
            active={operationAxis}
          />
        ) : null}
      </div>

      {selected?.lane === 'branch' && (
        <BranchEvidencePanel
          measurement={selected.measurement}
          grid={sweeps.grid}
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

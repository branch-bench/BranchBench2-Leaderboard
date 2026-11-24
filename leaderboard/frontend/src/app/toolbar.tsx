import { useMemo } from 'react';
import { FilterChips } from '../components/filter-chips';
import { Icon } from '../components/icon';
import { Select } from '../components/select';
import { activeFilterCount } from '../domain/filter';
import { hostLabel, hostsFor, isUnrecordedHost } from '../domain/host';
import { useCatalog } from '../features/macrobench/hooks';
import { ScoreInputs } from '../features/microbench';
import { useApp } from './context';
import type { SuiteName, ViewName } from './state';

function SuiteTabs() {
  const { bootstrap, state, dispatch } = useApp();
  const switchSuite = (suite: SuiteName) => {
    dispatch({ type: 'suite', suite });
    document.getElementById(`tab-${suite}`)?.focus();
  };
  return (
    <div
      className="tabs"
      id="selectors-suite"
      role="tablist"
      aria-label="Benchmark suite"
    >
      {(['macro', 'micro'] as const).map((suite) => (
        <button
          key={suite}
          id={`tab-${suite}`}
          className="tab"
          type="button"
          role="tab"
          aria-selected={state.suite === suite}
          aria-controls={`${suite}-view`}
          tabIndex={state.suite === suite ? 0 : -1}
          onClick={() => switchSuite(suite)}
          onKeyDown={(event) => {
            const key = event.key;
            if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) {
              event.preventDefault();
              switchSuite(
                key === 'ArrowLeft' || key === 'Home' ? 'macro' : 'micro',
              );
            }
          }}
        >
          <Icon kind={suite === 'macro' ? 'macro' : 'micro'} />
          {suite === 'macro' ? 'Macrobench' : 'Microbench'}
          <span className="n">
            {suite === 'macro'
              ? `${Object.keys(bootstrap.macroSuite.scenarios).length} workflows`
              : `${bootstrap.suite.rows.length} operations`}
          </span>
        </button>
      ))}
    </div>
  );
}

/** The ranking page's workflow tabs; the selected tab carries the plate. */
function WorkflowTabs() {
  const { state, dispatch } = useApp(),
    { keys, workflow } = useCatalog(),
    current = state.macro.rank;
  const choose = (key: string) => {
    dispatch({ type: 'rank', workflow: key });
    document.getElementById(`workflow-tab-${key}`)?.focus();
  };
  return (
    <div className="tabs wf-tabs" role="tablist" aria-label="Workflow">
      {keys.map((key, index) => (
        <button
          key={key}
          type="button"
          className="tab"
          role="tab"
          id={`workflow-tab-${key}`}
          aria-selected={key === current}
          aria-controls="ranking-view"
          tabIndex={key === current ? 0 : -1}
          onClick={() => choose(key)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const step = event.key === 'ArrowRight' ? 1 : -1;
            choose(keys[(index + step + keys.length) % keys.length] ?? key);
          }}
        >
          {workflow(key).name}
        </button>
      ))}
    </div>
  );
}

/** Search and the filter disclosure for the suite on the board. */
function BoardSearch() {
  const { state, dispatch } = useApp(),
    { suite } = state,
    { search, filters, filtersOpen } = state[suite],
    active = activeFilterCount(filters);
  return (
    <>
      <label className="field search">
        <Icon kind="search" />
        <span className="sr-only">Search systems and configurations</span>
        <input
          id="matrix-search"
          type="search"
          placeholder="Search systems"
          autoComplete="off"
          value={search}
          onChange={(event) =>
            dispatch({ type: 'search', suite, search: event.target.value })
          }
        />
      </label>
      <button
        type="button"
        className="btn line"
        id="matrix-filter-toggle"
        aria-expanded={filtersOpen}
        aria-controls={`${suite}-filters`}
        onClick={() => dispatch({ type: 'toggleFilters', suite })}
      >
        <Icon kind="filters" />
        Filters
        {active > 0 && <span className="count">{active}</span>}
      </button>
    </>
  );
}

/** Host selection defines the comparison cohort. Search and filters only narrow it. */
export function HardwareControls() {
  const { bootstrap, state, dispatch } = useApp(),
    hosts = useMemo(() => hostsFor(bootstrap), [bootstrap]),
    unrecorded = isUnrecordedHost(state.host),
    selected = hosts.find(([key]) => key === state.host)?.[1],
    demoNote = selected?.demo ? selected.note : undefined;
  const note = !hosts.length
    ? 'No published hardware configurations.'
    : unrecorded
      ? 'CPU capacity is not recorded. This run is shown alone, without a cross-system comparison.'
      : 'Host configuration stays fixed across Macrobench, Microbench, and their charts.';
  return (
    <div id="hardware-controls">
      <Select
        id="host-cpu"
        className="host"
        label={
          <>
            Host<span className="sr-only"> CPU configuration</span>
          </>
        }
        describedBy="host-note"
        options={hosts.map(([value, record]) => ({
          value,
          label:
            (record.demo ? 'Demo: ' : '') + hostLabel(record, bootstrap.phase),
        }))}
        value={state.host}
        onChange={(host) => dispatch({ type: 'host', host })}
      />
      <p
        id="host-note"
        role="status"
        className={
          !hosts.length || unrecorded || demoNote ? 'host-note' : 'sr-only'
        }
      >
        {demoNote ?? note}
      </p>
    </div>
  );
}

export function Toolbar({ view }: { view: ViewName }) {
  const { state, dispatch } = useApp();
  if (view === 'ranking')
    return (
      <div className="tools">
        <WorkflowTabs />
      </div>
    );
  if (view !== 'leaderboard') return null;
  return (
    <>
      <div className="tools">
        <SuiteTabs />
        <div className="controls">
          <BoardSearch />
        </div>
      </div>
      {state[state.suite].filtersOpen && (
        <FilterChips
          id={`${state.suite}-filters`}
          chipPrefix={`${state.suite}-`}
          filters={state[state.suite].filters}
          onChange={(filters) =>
            dispatch({ type: 'filters', suite: state.suite, filters })
          }
        >
          {state.suite === 'micro' && <ScoreInputs />}
        </FilterChips>
      )}
    </>
  );
}

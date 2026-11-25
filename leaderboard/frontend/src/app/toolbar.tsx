import { useMemo } from 'react';
import { Icon } from '../components/icon';
import { Select } from '../components/select';
import { hostLabel, hostsFor, isUnrecordedHost } from '../domain/host';
import { useCatalog } from '../features/macrobench/hooks';
import { ScoreInputs } from '../features/microbench';
import { BoardControls } from './board-controls';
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

/** Host selection defines the comparison cohort. Search and filters only narrow it. */
export function HardwareControls() {
  const { bootstrap, state, dispatch } = useApp(),
    hosts = useMemo(() => hostsFor(bootstrap), [bootstrap]),
    unrecorded = isUnrecordedHost(state.host);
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
        className={!hosts.length || unrecorded ? 'host-note' : 'sr-only'}
      >
        {note}
      </p>
    </div>
  );
}

export function Toolbar({ view }: { view: ViewName }) {
  const { state } = useApp();
  if (view === 'ranking')
    return (
      <div className="tools">
        <WorkflowTabs />
        <HardwareControls />
      </div>
    );
  if (view === 'workflows')
    return (
      <div className="tools tools-host-only">
        <HardwareControls />
      </div>
    );
  if (view !== 'leaderboard') return null;
  return (
    <>
      <div className="tools">
        <SuiteTabs />
        <HardwareControls />
      </div>
      {state.suite === 'micro' && (
        <BoardControls>
          <ScoreInputs />
        </BoardControls>
      )}
    </>
  );
}

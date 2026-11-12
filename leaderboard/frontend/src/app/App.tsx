import { useLayoutEffect, useRef, useState } from 'react';
import { AppProvider, useApp } from './context';
import { hostsFor } from './state';
import { boardHash, viewFor, routeHash } from './routes';
import type { Bootstrap, DetailSelection } from '../data/types';
import { hostLabel } from '../domain/host';
import { Icon, Parts, Select } from '../components/ui';
import {
  MicrobenchView,
  OperationExplorer,
  MicroMethodology,
} from '../features/microbench';
import {
  MacrobenchView,
  WorkflowExplorer,
  MacroMethodology,
  getMacroSelection,
} from '../features/macrobench';
import { Insights } from '../features/insights';

const headings = {
  leaderboard: [
    'Compare database branching.',
    'Systems, measurements, and the evidence behind each result.',
  ],
  insights: [
    'Benchmark insights',
    'Explore timings, trade-offs, and outcomes from the leaderboard records.',
  ],
  workflows: [
    'Explore agent workflows.',
    'Six scenarios drawn from current agent practice. Watch how each uses branches, commits, and recovery.',
  ],
  operations: [
    'Operation explorer',
    'What each operation does, how it runs, and exactly what gets timed.',
  ],
  methodology: [
    'Benchmark methodology',
    'Scoring, dataset provenance, and the reasons a run does not appear in the rankings.',
  ],
};
function Shell() {
  const { bootstrap, state, update, hash, navigate } = useApp(),
    view = viewFor(hash),
    hosts = hostsFor(bootstrap),
    [title, description] = headings[view],
    board = boardHash(state, bootstrap),
    method = state.suite === 'macro' ? '#macro-guide' : '#methodology';
  useLayoutEffect(() => {
    document.body.dataset.view = view;
  }, [view]);
  const selection = getMacroSelection(bootstrap, state);
  const choices = selection.comparisons.map((group) => {
    const c = group.rows[0];
    return {
      value: group.group,
      label: c
        ? `${c.preset === 'mini' ? 'Smoke' : 'Full'} · ${c.native_only ? 'Native-only' : 'Simulation enabled'} · ${c.started.slice(0, 10)}`
        : group.group,
    };
  });
  const options = choices.map((choice) => ({
    ...choice,
    label:
      choices.filter((other) => other.label === choice.label).length > 1
        ? `${choice.label} · ${choice.value.split(':')[0]}`
        : choice.label,
  }));
  const switchSuite = (suite: 'micro' | 'macro') => {
    update({ suite });
    document.getElementById(`tab-${suite}`)?.focus();
  };
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="site-header shell">
        <a className="brand" href="#leaderboard" aria-label="BranchBench2 home">
          <svg
            className="brand-mark"
            width="28"
            height="28"
            viewBox="0 0 28 28"
            aria-hidden="true"
          >
            <path d="M7 5v18M7 14h7a7 7 0 0 0 7-7V5" />
            <g>
              <circle cx="7" cy="5" r="3" />
              <circle cx="7" cy="23" r="3" />
              <circle cx="21" cy="5" r="3" />
            </g>
          </svg>
          <span className="brand-name">
            BranchBench2<span className="brand-period">.</span>
          </span>
        </a>
        <nav className="header-nav" aria-label="Main navigation">
          <a
            className="nav-link"
            id="nav-board"
            onClick={(event) => {
              if (new URL(event.currentTarget.href).hash === location.hash) {
                event.preventDefault();
                navigate(location.hash);
              }
            }}
            href={board}
            aria-current={view === 'leaderboard' ? 'page' : undefined}
            aria-label="Leaderboard"
            title="Leaderboard"
          >
            <svg className="nav-icon" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M3 3h6v6H3zM13 3h6v6h-6zM3 13h6v6H3zM13 13h6v6h-6z" />
            </svg>
            <span>Leaderboard</span>
          </a>
          <a
            className="nav-link"
            id="nav-workflows"
            onClick={(event) => {
              if (new URL(event.currentTarget.href).hash === location.hash) {
                event.preventDefault();
                navigate(location.hash);
              }
            }}
            href={routeHash(state, bootstrap, '#workflows')}
            aria-current={view === 'workflows' ? 'page' : undefined}
            aria-label="Workflows"
            title="Workflows"
          >
            <svg className="nav-icon" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M5 3v16M5 7h7a5 5 0 0 0 5-5M5 13h7a5 5 0 0 1 5 5" />
            </svg>
            <span>Workflows</span>
          </a>
          <a
            className="nav-link"
            id="doc-nav"
            href="architecture.html"
            aria-label="Architecture"
            title="Architecture"
          >
            <svg className="nav-icon" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M3 3h6v5H3zM13 14h6v5h-6zM3 14h6v5H3zM6 8v3h10v3M6 11v3" />
            </svg>
            <span>Architecture</span>
          </a>
        </nav>
        <div className="header-actions">
          <a
            className="button source-action"
            href="https://github.com/branch-bench/BranchBench2"
            aria-label="Engine source"
            title="Engine source"
          >
            <svg className="nav-icon" viewBox="0 0 22 22" aria-hidden="true">
              <path d="M8 6l-5 5 5 5m6-10 5 5-5 5" />
            </svg>
            <span className="action-label">Source</span>
          </a>
          {bootstrap.phase === 'local' && (
            <a
              className="button button-primary"
              id="nav-run"
              href={
                state.suite === 'macro'
                  ? 'run.html#agent-workflows'
                  : 'run.html'
              }
              aria-label="Run a benchmark"
              title="Run a benchmark"
            >
              <svg className="nav-icon" viewBox="0 0 22 22" aria-hidden="true">
                <path d="M7 4l11 7-11 7z" />
              </svg>
              <span className="action-label">Run benchmark</span>
            </a>
          )}
        </div>
      </header>
      <main className="shell" id="main-content">
        <section id="leaderboard" aria-labelledby="leaderboard-title">
          <div className="page-header">
            <div>
              <h1 className="page-title" id="leaderboard-title" tabIndex={-1}>
                {title}
              </h1>
              <p className="page-subtitle" id="page-description">
                {description}
              </p>
            </div>
            {(view === 'leaderboard' || view === 'insights') && (
              <div
                className="suite-tabs"
                id="selectors-suite"
                role="tablist"
                aria-label="Benchmark suite"
              >
                {(['macro', 'micro'] as const).map((suite) => (
                  <button
                    key={suite}
                    id={`tab-${suite}`}
                    className="suite-tab"
                    type="button"
                    role="tab"
                    aria-selected={state.suite === suite}
                    aria-controls={
                      view === 'insights' ? 'insights-view' : `${suite}-view`
                    }
                    tabIndex={state.suite === suite ? 0 : -1}
                    onClick={() => switchSuite(suite)}
                    onKeyDown={(event) => {
                      const key = event.key;
                      if (
                        ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)
                      ) {
                        event.preventDefault();
                        switchSuite(
                          key === 'ArrowLeft' || key === 'Home'
                            ? 'macro'
                            : 'micro',
                        );
                      }
                    }}
                  >
                    <Icon kind={suite} className="icon suite-icon" />
                    <span className="suite-name">
                      {suite === 'macro' ? 'Macrobench' : 'Microbench'}
                    </span>
                    <span className="suite-detail">
                      {suite === 'macro'
                        ? `${Object.keys(bootstrap.macroSuite.scenarios).length} workflows`
                        : `${bootstrap.suite.rows.length} operations`}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="comparison-controls" id="hardware-controls">
            <Select
              id="host-cpu"
              label="Host CPU configuration"
              describedBy="host-note"
              options={hosts.map(([value, record]) => ({
                value,
                label: hostLabel(record, bootstrap.phase),
              }))}
              value={state.host}
              onChange={(host) =>
                update({
                  host,
                  comparison: '',
                  campaign: new Set(),
                  matrix: {
                    micro: { ...state.matrix.micro, pages: {} },
                    macro: { ...state.matrix.macro, pages: {} },
                  },
                })
              }
            />
            {state.suite === 'macro' && (
              <div id="macro-comparison-field" className="select-field">
                <Select
                  id="macro-comparison"
                  label="Benchmark configuration"
                  title="Compare runs with the same workload settings and operation mode."
                  options={options}
                  value={selection.comparison}
                  onChange={(comparison) => update({ comparison })}
                />
              </div>
            )}
            <p id="host-note" role="status">
              {!hosts.length
                ? 'No published hardware configurations.'
                : state.host.startsWith('["unrecorded"')
                  ? 'CPU capacity is not recorded. This run is shown alone, without a cross-system comparison.'
                  : 'Host configuration stays fixed across Macrobench, Microbench, and their charts.'}
            </p>
          </div>
          <div
            hidden={view !== 'insights'}
            id="insights-view"
            role="tabpanel"
            aria-labelledby={`tab-${state.suite}`}
          >
            <Insights />
          </div>
          {view === 'leaderboard' &&
            (state.suite === 'macro' ? <MacrobenchView /> : <MicrobenchView />)}
          {view === 'workflows' && <WorkflowExplorer />}
          {view === 'operations' && <OperationExplorer />}
          {view === 'methodology' && (
            <section id="methodology-view" aria-label="Benchmark methodology">
              <nav className="methodology-tabs" aria-label="Methodology suite">
                <a
                  id="method-micro"
                  href="#methodology"
                  aria-current={state.suite === 'micro' ? 'page' : undefined}
                >
                  Microbench
                </a>
                <a
                  id="method-macro"
                  href="#macro-guide"
                  aria-current={state.suite === 'macro' ? 'page' : undefined}
                >
                  Macrobench
                </a>
              </nav>
              {state.suite === 'macro' ? (
                <MacroMethodology />
              ) : (
                <MicroMethodology />
              )}
            </section>
          )}
        </section>
      </main>
      <footer className="site-footer shell">
        <span>
          BranchBench2 <span aria-hidden="true">·</span> Open benchmarks, every
          attempt published.
        </span>
        <nav aria-label="Benchmark resources">
          <a id="methodology-footer" href={method}>
            Methodology
          </a>
          <a id="doc-footer" href="architecture.html#what-we-test">
            What we measure
          </a>
        </nav>
      </footer>
    </>
  );
}
function EvidenceDialog({
  selection,
  onClose,
}: {
  selection: DetailSelection | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null),
    body = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!selection) return;
    const dialog = ref.current!;
    selection.opener.setAttribute('aria-expanded', 'true');
    if (!dialog.open) dialog.showModal();
    body.current!.scrollTop = 0;
    close.current!.focus({ preventScroll: true });
    return () => {
      selection.opener.removeAttribute('aria-expanded');
    };
  }, [selection]);
  const finish = () => {
    if (!selection) return;
    const opener =
      document.getElementById(selection.opener.id) ?? selection.opener;
    onClose();
    if (opener.isConnected) opener.focus();
  };
  return (
    <dialog
      ref={ref}
      id="run-dialog"
      className="dialog"
      aria-labelledby="run-title"
      aria-describedby="run-subtitle"
      onClose={finish}
      onClick={(event) => {
        if (event.target === ref.current) {
          const box = ref.current.getBoundingClientRect();
          if (
            event.clientX < box.left ||
            event.clientX > box.right ||
            event.clientY < box.top ||
            event.clientY > box.bottom
          )
            ref.current.close();
        }
      }}
    >
      <header className="dialog-head">
        <div className="dialog-title">
          <h2 id="run-title">{selection?.title}</h2>
          <p id="run-subtitle">
            <Parts items={selection?.subtitle ?? []} />
          </p>
        </div>
        <button
          ref={close}
          id="close-run"
          className="close-run"
          type="button"
          aria-label="Close details"
          onClick={() => ref.current?.close()}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4l8 8m0-8l-8 8" />
          </svg>
        </button>
      </header>
      <div
        ref={body}
        className="dialog-body"
        id="run-body"
        tabIndex={0}
        role="region"
        aria-label="Result details"
      >
        {selection?.content}
      </div>
      <footer className="dialog-foot">
        <span>Recorded measurements and run provenance.</span>
        {selection?.source && (
          <a
            className="text-link"
            id="run-source"
            href={selection.source}
            target="_blank"
            rel="noopener"
          >
            Raw record JSON{' '}
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </footer>
    </dialog>
  );
}
export function App({ bootstrap }: { bootstrap: Bootstrap }) {
  const [selection, setSelection] = useState<DetailSelection | null>(null);
  return (
    <AppProvider bootstrap={bootstrap} openDetails={setSelection}>
      <Shell />
      <EvidenceDialog
        selection={selection}
        onClose={() => setSelection(null)}
      />
    </AppProvider>
  );
}

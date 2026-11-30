import { useRef, type MouseEvent } from 'react';
import { useApp } from './context';
import { boardHash, routeHash, viewFor } from './routes';

export const SOURCE = 'https://github.com/branch-bench/BranchBench2';

/** A link to the page already shown refocuses its title instead of doing nothing. */
function useSameHash() {
  const { navigate } = useApp();
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (new URL(event.currentTarget.href).hash === location.hash) {
      event.preventDefault();
      navigate(location.hash);
    }
  };
}

export function TopBar() {
  const { bootstrap, state, hash, goHome } = useApp(),
    view = viewFor(hash),
    local = bootstrap.phase === 'local',
    sameHash = useSameHash(),
    board = boardHash(state, bootstrap),
    workflows = routeHash(state, bootstrap, '#workflows'),
    run = state.suite === 'macro' ? 'run.html#agent-workflows' : 'run.html',
    menu = useRef<HTMLDetailsElement>(null);
  const links = (compact: boolean) => (
    <>
      <a
        id={compact ? undefined : 'nav-board'}
        href={board}
        onClick={sameHash}
        aria-current={
          view === 'leaderboard' || view === 'ranking' ? 'page' : undefined
        }
      >
        Leaderboard
      </a>
      <a
        id={compact ? undefined : 'nav-workflows'}
        href={workflows}
        onClick={sameHash}
        aria-current={view === 'workflows' ? 'page' : undefined}
      >
        Workflows
      </a>
      {!local && (
        <a
          href="#progress"
          onClick={sameHash}
          aria-current={view === 'progress' ? 'page' : undefined}
        >
          Progress
        </a>
      )}
    </>
  );
  return (
    <header className="bar">
      <div className="bar-in">
        <a
          className="brand"
          href="./"
          onClick={(event) => {
            if (
              event.button === 0 &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              goHome();
            }
          }}
          aria-label="BranchBench2 home"
        >
          <svg viewBox="0 0 28 28" aria-hidden="true">
            <path d="M7 5v18M7 14h7a7 7 0 0 0 7-7V5" />
            <circle cx="7" cy="5" r="3" />
            <circle cx="7" cy="23" r="3" />
            <circle cx="21" cy="5" r="3" />
          </svg>
          <span>BranchBench2.</span>
        </a>
        <nav className="nav" aria-label="Main navigation">
          {links(false)}
        </nav>
        <div className="bar-actions">
          <a className="bar-link" id="source-action" href={SOURCE}>
            Source
          </a>
          {local && (
            <a className="bar-btn" id="nav-run" href={run}>
              Run benchmark
            </a>
          )}
        </div>
        <details className="menu" ref={menu}>
          <summary>Menu</summary>
          <nav
            aria-label="Main navigation, compact"
            onClick={() => {
              if (menu.current) menu.current.open = false;
            }}
          >
            {links(true)}
            <a href={SOURCE}>Source</a>
            {local && <a href={run}>Run benchmark</a>}
          </nav>
        </details>
      </div>
    </header>
  );
}

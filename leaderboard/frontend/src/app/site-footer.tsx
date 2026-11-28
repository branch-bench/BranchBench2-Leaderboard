import { useApp } from './context';
import { routeHash } from './routes';
import { SOURCE } from './top-bar';

const DAPLAB = 'https://daplab.cs.columbia.edu';

export function SiteFooter() {
  const { bootstrap, state } = useApp();
  return (
    <footer className="foot">
      <div className="foot-in">
        <div className="foot-brand">
          <p className="foot-name">BranchBench2</p>
          <p>Every published result links to its raw record.</p>
        </div>
        <nav className="foot-nav" aria-labelledby="foot-benchmark">
          <h2 id="foot-benchmark">Benchmark</h2>
          <ul>
            <li>
              <a
                id="methodology-footer"
                href={state.suite === 'macro' ? '#macro-guide' : '#methodology'}
              >
                Methodology
              </a>
            </li>
            <li>
              <a href={routeHash(state, bootstrap, '#workflows')}>Workflows</a>
            </li>
          </ul>
        </nav>
        <nav className="foot-nav" aria-labelledby="foot-project">
          <h2 id="foot-project">Project</h2>
          <ul>
            <li>
              <a href={SOURCE}>Engine source</a>
            </li>
            {bootstrap.phase === 'local' && (
              <li>
                <a id="doc-footer" href="architecture.html">
                  Architecture
                </a>
              </li>
            )}
            <li>
              <a href={DAPLAB}>DAPLab, Columbia University</a>
            </li>
          </ul>
        </nav>
      </div>
    </footer>
  );
}

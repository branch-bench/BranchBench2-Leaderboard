import { useCatalog } from '../features/macrobench/hooks';
import { useApp } from './context';
import { boardHash } from './routes';
import type { ViewName } from './state';

const HEADINGS = {
  leaderboard: [
    'Is your database really agent-ready?',
    'Fast branch operations are not enough. Compare six end-to-end agent workflows, then inspect the evidence behind every result.',
  ],
  workflows: [
    'Explore agent workflows.',
    'Six scenarios drawn from current agent practice. Watch how each uses branches, commits, and recovery.',
  ],
  methodology: [
    'Benchmark methodology',
    'Scoring, dataset provenance, and the reasons a run does not appear in the rankings.',
  ],
} as const;

/** The page title and its description. The ranking view names its workflow under a breadcrumb back to the board. */
export function PageHead({ view }: { view: ViewName }) {
  const { bootstrap, state } = useApp(),
    { workflow } = useCatalog();
  if (view === 'ranking') {
    const ranked = workflow(state.macro.rank);
    return (
      <div className="head">
        <nav className="crumbs" aria-label="Breadcrumb">
          <a className="link" href={boardHash(state, bootstrap)}>
            Agent workflows
          </a>
        </nav>
        <h1 id="leaderboard-title" tabIndex={-1}>
          {ranked.name}
        </h1>
        <p className="sub" id="page-description">
          {ranked.caption}
        </p>
      </div>
    );
  }
  const [title, description] = HEADINGS[view];
  return (
    <div className="head">
      <h1 id="leaderboard-title" tabIndex={-1}>
        {title}
      </h1>
      <p className="sub" id="page-description">
        {description}
      </p>
    </div>
  );
}

import { useCatalog } from '../features/macrobench/hooks';
import { useApp } from './context';
import { boardHash } from './routes';
import type { ViewName } from './state';

const HEADINGS = {
  progress: [
    'Benchmark progress',
    'Progress counts finished measurements, including failures. It is not a time estimate.',
  ],
  leaderboard: [
    'Is your database really agent-ready?',
    'AI agents branch, rewind, and merge state at machine speed. BranchBench2 tests databases across six end-to-end agent scenarios and eight branch operations, measuring wall-clock time, worker time, correctness, and storage.',
  ],
  workflows: [
    'Six scenarios',
    'Our six scenarios follow an online retailer’s agentic development from training (S1), through context and multi-agent state management (S2–S3), to development, incident recovery, and warehouse maintenance (S4–S6).',
  ],
  methodology: [
    'Benchmark methodology',
    'How the benchmark measures operations and scenarios.',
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
            Agent scenarios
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
  const [title, description] =
    view === 'leaderboard' && state.suite === 'micro'
      ? [
          'Branching operation costs',
          'We measure each operation’s median latency and storage overhead over repeated timed runs, varying one condition at a time.',
        ]
      : HEADINGS[view];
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

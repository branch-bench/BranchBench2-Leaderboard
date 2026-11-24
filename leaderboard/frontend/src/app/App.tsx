import { useLayoutEffect, useState } from 'react';
import { TipProvider } from '../components/tip';
import type { Bootstrap, Evidence } from '../data/types';
import {
  MacrobenchView,
  MacroMethodology,
  WorkflowExplorer,
  WorkflowRanking,
} from '../features/macrobench';
import { MicrobenchView, MicroMethodology } from '../features/microbench';
import { AppProvider, useApp } from './context';
import { EvidenceDialog } from './evidence-dialog';
import { PageHead } from './page-head';
import { viewFor } from './routes';
import { SiteFooter } from './site-footer';
import { HardwareControls, Toolbar } from './toolbar';
import { TopBar } from './top-bar';

function MethodologyView() {
  const { state } = useApp();
  return (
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
      {state.suite === 'macro' ? <MacroMethodology /> : <MicroMethodology />}
    </section>
  );
}

function Shell() {
  const { state, hash } = useApp(),
    view = viewFor(hash);
  // Layout effects of the views run first, so a view mounts while the body still names the previous view.
  useLayoutEffect(() => {
    document.body.dataset.view = view;
  }, [view]);
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <TopBar />
      <main className="page" id="main-content">
        <div id="leaderboard">
          <div className="workspace-heading">
            <PageHead view={view} />
            <HardwareControls />
          </div>
          <Toolbar view={view} />
          {view === 'leaderboard' &&
            (state.suite === 'macro' ? <MacrobenchView /> : <MicrobenchView />)}
          {view === 'ranking' && <WorkflowRanking />}
          {view === 'workflows' && <WorkflowExplorer />}
          {view === 'methodology' && <MethodologyView />}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}

export function App({ bootstrap }: { bootstrap: Bootstrap }) {
  const [evidence, setEvidence] = useState<Evidence | null>(null);
  return (
    <AppProvider bootstrap={bootstrap} openEvidence={setEvidence}>
      <TipProvider>
        <Shell />
        <EvidenceDialog evidence={evidence} onClose={() => setEvidence(null)} />
      </TipProvider>
    </AppProvider>
  );
}

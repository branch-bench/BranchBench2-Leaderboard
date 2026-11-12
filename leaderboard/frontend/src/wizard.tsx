import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RunWizard } from './features/wizard/RunWizard';
import { readWizardData } from './features/wizard/model';

declare const systems: unknown;
declare const suite: unknown;

const root = document.getElementById('wizard-root');
if (!root) throw new Error('The wizard mount is missing.');
const data = readWizardData(
  typeof systems === 'undefined' ? null : systems,
  typeof suite === 'undefined' ? null : suite,
);
createRoot(root).render(
  <StrictMode>
    {data ? (
      <RunWizard data={data} />
    ) : (
      <main className="shell" id="wizard">
        <h1 className="page-title">Run a benchmark</h1>
        <p role="alert">
          data.js is missing or invalid. From the repository root, run: python
          -m leaderboard.site --phase local
        </p>
      </main>
    )}
  </StrictMode>,
);

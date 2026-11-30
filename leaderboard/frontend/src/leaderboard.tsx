import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import type { Bootstrap, PublishedRecord } from './data/types';
import { normalizeRecords } from './data/normalize';
import { SCENARIOS } from './features/macrobench/definitions';
type RawRecord<T extends PublishedRecord> = Omit<T, 'execution_profile'> & {
  readonly execution_profile?: string;
};

declare const site: { phase: Bootstrap['phase'] };
declare const verbs: readonly RawRecord<Bootstrap['verbs'][number]>[];
declare const verbsGrid: Bootstrap['verbsGrid'];
declare const verbsExcluded: Bootstrap['verbsExcluded'];
declare const dataOps: Bootstrap['dataOps'];
declare const dataOpsExcluded: Bootstrap['dataOpsExcluded'];
declare const macroSuite: Bootstrap['macroSuite'];
declare const macroCampaigns: readonly RawRecord<
  Bootstrap['macroCampaigns'][number]
>[];
declare const macroExcluded: Bootstrap['macroExcluded'];
declare const macroArchive: Bootstrap['macroArchive'];

const container = document.getElementById('app')!;
const root = createRoot(container);
// Python validates these generated records. Check the loading boundary before mounting.
if (typeof site === 'undefined')
  root.render(
    <p role="alert">
      data.js is missing or invalid. Run python -m leaderboard.site --phase
      local.
    </p>,
  );
else {
  const bootstrap: Bootstrap = {
    phase: typeof site === 'undefined' ? 'prod' : site.phase,
    verbs: normalizeRecords(typeof verbs === 'undefined' ? [] : verbs).map(
      (record) => ({ ...record, tags: record.tags ?? [] }),
    ),
    verbsGrid: typeof verbsGrid === 'undefined' ? [] : verbsGrid,
    verbsExcluded: typeof verbsExcluded === 'undefined' ? [] : verbsExcluded,
    dataOps: typeof dataOps === 'undefined' ? [] : dataOps,
    dataOpsExcluded:
      typeof dataOpsExcluded === 'undefined' ? [] : dataOpsExcluded,
    macroSuite:
      typeof macroSuite === 'undefined' ? { scenarios: SCENARIOS } : macroSuite,
    macroCampaigns: normalizeRecords(
      typeof macroCampaigns === 'undefined' ? [] : macroCampaigns,
    ),
    macroExcluded: typeof macroExcluded === 'undefined' ? [] : macroExcluded,
    macroArchive: typeof macroArchive === 'undefined' ? [] : macroArchive,
  };
  root.render(
    <StrictMode>
      <App bootstrap={bootstrap} />
    </StrictMode>,
  );
}
container.dataset.started = '';

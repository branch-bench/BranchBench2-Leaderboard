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
declare const suite: Bootstrap['suite'];
declare const data: readonly RawRecord<Bootstrap['data'][number]>[];
declare const excluded: Bootstrap['excluded'];
declare const verbs: readonly RawRecord<Bootstrap['verbs'][number]>[];
declare const verbsExcluded: Bootstrap['verbsExcluded'];
declare const macroSuite: Bootstrap['macroSuite'];
declare const macroCampaigns: readonly RawRecord<
  Bootstrap['macroCampaigns'][number]
>[];
declare const macroExcluded: Bootstrap['macroExcluded'];

const root = createRoot(document.getElementById('app')!);
// Python validates these generated records. Check the loading boundary before mounting.
if (
  typeof suite === 'undefined' ||
  typeof data === 'undefined' ||
  !Array.isArray(data) ||
  !Array.isArray(suite.rows)
)
  root.render(
    <p role="alert">
      data.js is missing or invalid. Run python -m leaderboard.site --phase
      local.
    </p>,
  );
else {
  const bootstrap: Bootstrap = {
    phase: typeof site === 'undefined' ? 'prod' : site.phase,
    suite,
    data: normalizeRecords(data),
    excluded,
    verbs: normalizeRecords(typeof verbs === 'undefined' ? [] : verbs),
    verbsExcluded: typeof verbsExcluded === 'undefined' ? [] : verbsExcluded,
    macroSuite:
      typeof macroSuite === 'undefined' ? { scenarios: SCENARIOS } : macroSuite,
    macroCampaigns: normalizeRecords(
      typeof macroCampaigns === 'undefined' ? [] : macroCampaigns,
    ),
    macroExcluded: typeof macroExcluded === 'undefined' ? [] : macroExcluded,
  };
  root.render(
    <StrictMode>
      <App bootstrap={bootstrap} />
    </StrictMode>,
  );
}

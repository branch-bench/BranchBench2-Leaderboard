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
declare const data: readonly (RawRecord<PublishedRecord> & {
  readonly suite: string;
  readonly max_batch?: number;
  readonly result: readonly (readonly (number | null)[])[];
})[];
declare const suite: {
  readonly suite: string;
  readonly rows: readonly { op: string; batch: number }[];
};
declare const verbs: readonly RawRecord<Bootstrap['verbs'][number]>[];
declare const verbsExcluded: Bootstrap['verbsExcluded'];
declare const macroSuite: Bootstrap['macroSuite'];
declare const macroCampaigns: readonly RawRecord<
  Bootstrap['macroCampaigns'][number]
>[];
declare const macroExcluded: Bootstrap['macroExcluded'];

const root = createRoot(document.getElementById('app')!);
// Python validates these generated records. Check the loading boundary before mounting.
if (typeof site === 'undefined')
  root.render(
    <p role="alert">
      data.js is missing or invalid. Run python -m leaderboard.site --phase
      local.
    </p>,
  );
else {
  const branchIndex =
    typeof suite === 'undefined'
      ? -1
      : suite.rows.findIndex(
          (row) => row.op === 'branch_create' && row.batch === 1,
        );
  const statements: Readonly<Record<string, string>> = {
    read: 'SELECT (point)',
    range_read: 'SELECT (range)',
    insert: 'INSERT',
    update: 'UPDATE (point)',
    range_update: 'UPDATE (range)',
  };
  const bootstrap: Bootstrap = {
    branchRuns:
      branchIndex < 0 || typeof data === 'undefined'
        ? []
        : normalizeRecords(data).flatMap((record) => {
            const times = record.result[branchIndex];
            return record.suite === suite.suite && times
              ? [
                  {
                    ...record,
                    times,
                    sql: suite.rows.flatMap((row, i) => {
                      const statement = statements[row.op];
                      const tries = record.result[i];
                      return statement && tries
                        ? [
                            {
                              statement,
                              batch: Math.min(
                                row.batch,
                                record.max_batch ?? row.batch,
                              ),
                              tries,
                            },
                          ]
                        : [];
                    }),
                  },
                ]
              : [];
          }),
    phase: typeof site === 'undefined' ? 'prod' : site.phase,
    verbs: normalizeRecords(typeof verbs === 'undefined' ? [] : verbs).map(
      (record) => ({ ...record, tags: record.tags ?? [] }),
    ),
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

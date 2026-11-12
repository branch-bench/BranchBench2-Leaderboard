import type { Bootstrap } from '../data/types';
import { hostKey } from '../domain/host';
import { uniq } from '../domain/format';

export type SuiteName = 'micro' | 'macro';
export type ViewName =
  'leaderboard' | 'insights' | 'workflows' | 'operations' | 'methodology';
export interface MatrixState {
  readonly search: string;
  readonly columns: ReadonlySet<string> | null;
  readonly pin: string;
  readonly sort: string;
  readonly descending: boolean;
  readonly pages: Readonly<Record<string, number>>;
  readonly filters: boolean;
}
export interface AppState {
  readonly host: string;
  readonly comparison: string;
  readonly suite: SuiteName;
  readonly rank: string;
  readonly rankDesc: boolean;
  readonly workflow: string;
  readonly analysisWorkflow: string;
  readonly campaign: ReadonlySet<string>;
  readonly macroHosted: Readonly<Record<string, boolean>>;
  readonly macroSystem: Readonly<Record<string, boolean>>;
  readonly macroMachine: Readonly<Record<string, boolean>>;
  readonly macroTag: Readonly<Record<string, boolean>>;
  readonly mode: 'first' | 'best';
  readonly sort: string;
  readonly sortDesc: boolean;
  readonly ticked: ReadonlySet<string>;
  readonly op: string;
  readonly hosted: Readonly<Record<string, boolean>>;
  readonly system: Readonly<Record<string, boolean>>;
  readonly machine: Readonly<Record<string, boolean>>;
  readonly tag: Readonly<Record<string, boolean>>;
  readonly matrix: Readonly<Record<SuiteName, MatrixState>>;
}
export const newMatrixView = (): MatrixState => ({
  search: '',
  columns: null,
  pin: '',
  sort: '',
  descending: false,
  pages: {},
  filters: false,
});
export const allOn = (values: readonly string[]) =>
  Object.fromEntries(values.map((v) => [v, true]));
export function hostsFor(bootstrap: Bootstrap) {
  return [
    ...new Map(
      [...bootstrap.macroCampaigns, ...bootstrap.data, ...bootstrap.verbs].map(
        (record) => [hostKey(record, bootstrap.phase), record],
      ),
    ).entries(),
  ].sort(
    ([a], [b]) =>
      Number(a.startsWith('["unrecorded"')) -
      Number(b.startsWith('["unrecorded"')),
  );
}
export function initialState(bootstrap: Bootstrap): AppState {
  const macro = bootstrap.macroCampaigns,
    rows = bootstrap.data,
    workflow = Object.keys(bootstrap.macroSuite.scenarios)[0] ?? 'rl_env';
  return {
    host: hostsFor(bootstrap)[0]?.[0] ?? '',
    comparison: '',
    suite: macro.length ? 'macro' : 'micro',
    rank: workflow,
    rankDesc: false,
    workflow,
    analysisWorkflow: workflow,
    campaign: new Set(),
    matrix: { micro: newMatrixView(), macro: newMatrixView() },
    macroHosted: allOn(['no', 'yes']),
    macroSystem: allOn(uniq(macro.map((c) => c.system))),
    macroMachine: allOn(uniq(macro.map((c) => c.machine))),
    macroTag: allOn(uniq(macro.flatMap((c) => c.tags))),
    mode: 'first',
    sort: 'branch',
    sortDesc: false,
    ticked: new Set(bootstrap.suite.rows.map((r) => r.op)),
    op: bootstrap.suite.rows[0]?.op ?? '',
    hosted: allOn(['no', 'yes']),
    system: allOn(uniq(rows.map((e) => e.system))),
    machine: allOn(uniq(rows.map((e) => e.machine))),
    tag: allOn(uniq(rows.flatMap((e) => e.tags))),
  };
}

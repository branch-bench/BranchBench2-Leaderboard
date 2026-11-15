import type { Bootstrap } from '../data/types';
import { filtersFor, type RecordFilters } from '../domain/filter';
import { hostsFor } from '../domain/host';
import { workflowKeys } from '../features/macrobench/definitions';
import type { WorkflowKey } from '../features/macrobench/types';
import type { ScoreKey, TryMode } from '../features/microbench/types';
import { applyHash } from './routes';

export type SuiteName = 'micro' | 'macro';
export type ViewName = 'leaderboard' | 'ranking' | 'workflows' | 'methodology';

/** Search and filters narrow the rows a suite shows without changing their comparison. */
interface Narrowing {
  readonly search: string;
  readonly filters: RecordFilters;
  /** Whether the filter bar is open. */
  readonly filtersOpen: boolean;
}
export interface MacroState extends Narrowing {
  /** The comparison group shown on the host. */
  readonly comparison: string;
  /** The workflow that sorts the timetable and that the ranking view shows. */
  readonly rank: WorkflowKey;
  readonly rankDesc: boolean;
  /** The workflow the explorer shows. */
  readonly workflow: WorkflowKey;
  /** Runs chosen instead of the newest run of their history slot. */
  readonly campaign: ReadonlySet<string>;
}
export interface MicroState extends Narrowing {
  readonly mode: TryMode;
  /** The score that ranks the systems. */
  readonly sort: ScoreKey;
  readonly sortDesc: boolean;
  /** The operations counted in the reads and writes score. */
  readonly ticked: ReadonlySet<string>;
  /** The visible matrix columns, or null for the default columns. */
  readonly columns: ReadonlySet<string> | null;
  readonly pin: string;
  /** A column that orders the matrix rows for reading without changing their ranks. */
  readonly metric: string;
  readonly descending: boolean;
  readonly pages: Readonly<Record<string, number>>;
}
export interface AppState {
  readonly host: string;
  readonly suite: SuiteName;
  readonly macro: MacroState;
  readonly micro: MicroState;
}

export function initialState(bootstrap: Bootstrap): AppState {
  const workflow = workflowKeys(bootstrap.macroSuite.scenarios)[0];
  return {
    host: hostsFor(bootstrap)[0]?.[0] ?? '',
    suite: bootstrap.macroCampaigns.length ? 'macro' : 'micro',
    macro: {
      search: '',
      filters: filtersFor(bootstrap.macroCampaigns),
      filtersOpen: false,
      comparison: '',
      rank: workflow,
      rankDesc: false,
      workflow,
      campaign: new Set(),
    },
    micro: {
      search: '',
      filters: filtersFor(bootstrap.data),
      filtersOpen: false,
      mode: 'first',
      sort: 'branch',
      sortDesc: false,
      ticked: new Set(bootstrap.suite.rows.map((row) => row.op)),
      columns: null,
      pin: '',
      metric: '',
      descending: false,
      pages: {},
    },
  };
}

export type AppAction =
  /** A followed link or browser navigation replaced the hash. */
  | { readonly type: 'route'; readonly hash: string }
  | { readonly type: 'suite'; readonly suite: SuiteName }
  /** Another host starts from its own default comparison, newest runs and first pages. */
  | { readonly type: 'host'; readonly host: string }
  | {
      readonly type: 'search';
      readonly suite: SuiteName;
      readonly search: string;
    }
  | {
      readonly type: 'filters';
      readonly suite: SuiteName;
      readonly filters: RecordFilters;
    }
  | { readonly type: 'toggleFilters'; readonly suite: SuiteName }
  /** Ranks by a workflow; the order stays unless a direction is given. */
  | {
      readonly type: 'rank';
      readonly workflow: WorkflowKey;
      readonly descending?: boolean;
    }
  | { readonly type: 'explore'; readonly workflow: WorkflowKey }
  /** Shows one run of a history slot, whose newest run comes first. */
  | {
      readonly type: 'run';
      readonly slot: readonly string[];
      readonly campaign: string;
    }
  | { readonly type: 'mode'; readonly mode: TryMode }
  /** Ranks by a score and drops any presentation sort. */
  | {
      readonly type: 'scoreSort';
      readonly sort: ScoreKey;
      readonly descending: boolean;
    }
  | { readonly type: 'ticked'; readonly ticked: ReadonlySet<string> }
  /** Shows these columns; a pin or presentation sort on a hidden column ends. */
  | { readonly type: 'columns'; readonly columns: ReadonlySet<string> }
  | { readonly type: 'resetColumns' }
  | { readonly type: 'pin'; readonly pin: string }
  | {
      readonly type: 'metricSort';
      readonly metric: string;
      readonly descending: boolean;
    }
  | { readonly type: 'page'; readonly matrix: string; readonly page: number };

/** The state transitions of the leaderboard. Only a route needs the published records. */
export const appReducer =
  (bootstrap: Bootstrap) =>
  (state: AppState, action: AppAction): AppState => {
    const macro = (patch: Partial<MacroState>): AppState => ({
      ...state,
      macro: { ...state.macro, ...patch },
    });
    const micro = (patch: Partial<MicroState>): AppState => ({
      ...state,
      micro: { ...state.micro, ...patch },
    });
    const narrowing = (suite: SuiteName, patch: Partial<Narrowing>) =>
      suite === 'macro' ? macro(patch) : micro(patch);
    switch (action.type) {
      case 'route':
        return applyHash(state, action.hash, bootstrap);
      case 'suite':
        return { ...state, suite: action.suite };
      case 'host':
        return {
          ...state,
          host: action.host,
          macro: { ...state.macro, comparison: '', campaign: new Set() },
          micro: { ...state.micro, pages: {} },
        };
      case 'search':
        return action.suite === 'macro'
          ? macro({ search: action.search })
          : micro({ search: action.search, pages: {} });
      case 'filters':
        return narrowing(action.suite, { filters: action.filters });
      case 'toggleFilters':
        return narrowing(action.suite, {
          filtersOpen: !state[action.suite].filtersOpen,
        });
      case 'rank':
        return macro({
          rank: action.workflow,
          rankDesc: action.descending ?? state.macro.rankDesc,
        });
      case 'explore':
        return macro({ workflow: action.workflow });
      case 'run': {
        const campaign = new Set(
          [...state.macro.campaign].filter((id) => !action.slot.includes(id)),
        );
        if (action.campaign !== action.slot[0]) campaign.add(action.campaign);
        return macro({ campaign });
      }
      case 'mode':
        return micro({ mode: action.mode });
      case 'scoreSort':
        return micro({
          sort: action.sort,
          sortDesc: action.descending,
          metric: '',
        });
      case 'ticked':
        return micro({ ticked: action.ticked });
      case 'columns': {
        const { pin, metric } = state.micro;
        return micro({
          columns: action.columns,
          pin: action.columns.has(pin) ? pin : '',
          metric: action.columns.has(metric) ? metric : '',
        });
      }
      case 'resetColumns':
        return micro({ columns: null, pin: '', metric: '' });
      case 'pin':
        return micro({ pin: action.pin });
      case 'metricSort':
        return micro({
          metric: action.metric,
          descending: action.descending,
          pages: {},
        });
      case 'page':
        return micro({
          pages: { ...state.micro.pages, [action.matrix]: action.page },
        });
      default: {
        const unknown: never = action;
        return unknown;
      }
    }
  };

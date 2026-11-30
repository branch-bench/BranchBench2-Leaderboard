import type { Bootstrap } from '../data/types';
import { filtersFor, type RecordFilters } from '../domain/filter';
import { defaultHost } from '../domain/host';
import { archiveOptions } from '../features/macrobench/archive-model';
import { workflowKeys } from '../features/macrobench/definitions';
import type { WorkflowKey } from '../features/macrobench/types';
import { applyHash } from './routes';

export type SuiteName = 'micro' | 'macro';
export type ViewName =
  'leaderboard' | 'ranking' | 'workflows' | 'methodology' | 'progress';

/** Search and filters narrow the rows a suite shows without changing their comparison. */
interface Narrowing {
  readonly search: string;
  readonly filters: RecordFilters;
  /** Whether the filter bar is open. */
  readonly filtersOpen: boolean;
}
export interface MacroState extends Narrowing {
  /** A local archive selected in place of the verified campaign data. */
  readonly archive: string;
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
  readonly statistic: 'median' | 'mean';
  readonly simulation: boolean;
  readonly operation: string; // '' = Overview, BranchOperation, or 'data'
  readonly condition: string; // axis name within operation, or 'verb:axis' on Overview
}
export interface AppState {
  readonly host: string;
  readonly suite: SuiteName;
  readonly macro: MacroState;
  readonly micro: MicroState;
}

export function initialState(bootstrap: Bootstrap): AppState {
  const workflow = workflowKeys(bootstrap.macroSuite.scenarios)[0];
  const archive = archiveOptions(bootstrap)[0]?.value ?? '';
  return {
    host: defaultHost(bootstrap),
    suite: archive || bootstrap.macroCampaigns.length ? 'macro' : 'micro',
    macro: {
      archive,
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
      filters: filtersFor([...bootstrap.verbs, ...bootstrap.dataOps]),
      filtersOpen: false,
      statistic: 'median',
      simulation: true,
      operation: '',
      condition: '',
    },
  };
}

export type AppAction =
  /** A followed link or browser navigation replaced the hash. */
  | { readonly type: 'route'; readonly hash: string }
  /** Return to the default landing view and clear filters, search, and overrides. */
  | { readonly type: 'home' }
  | { readonly type: 'suite'; readonly suite: SuiteName }
  /** Another host starts from its own default comparison, newest runs and first pages. */
  | { readonly type: 'host'; readonly host: string }
  /** Another comparison of the same host, such as the runs made before the current phase. */
  | { readonly type: 'comparison'; readonly comparison: string }
  | { readonly type: 'archive'; readonly archive: string }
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
  | {
      readonly type: 'microView';
      readonly patch: Partial<
        Pick<MicroState, 'statistic' | 'simulation' | 'operation' | 'condition'>
      >;
    }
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
    };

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
      case 'home':
        return initialState(bootstrap);
      case 'suite':
        return { ...state, suite: action.suite };
      case 'host':
        return {
          ...state,
          host: action.host,
          macro: { ...state.macro, comparison: '', campaign: new Set() },
        };
      case 'comparison':
        return macro({ comparison: action.comparison });
      case 'archive':
        return macro({ archive: action.archive });
      case 'search':
        return narrowing(action.suite, { search: action.search });
      case 'filters':
        return narrowing(action.suite, { filters: action.filters });
      case 'toggleFilters':
        return narrowing(action.suite, {
          filtersOpen: !state[action.suite].filtersOpen,
        });
      case 'microView':
        return micro(action.patch);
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
      default: {
        const unknown: never = action;
        return unknown;
      }
    }
  };

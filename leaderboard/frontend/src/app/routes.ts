import type { Bootstrap } from '../data/types';
import {
  FILTER_KEYS,
  mapFilters,
  narrows,
  type FilterKey,
  type RecordFilters,
} from '../domain/filter';
import { defaultHost as defaultHostOf, hostsFor } from '../domain/host';
import { archiveOptions } from '../features/macrobench/archive-model';
import { workflowKeys } from '../features/macrobench/definitions';
import { macroSelection } from '../features/macrobench/selection';
import { isBranchOperation } from '../features/microbench/operations';
import type { AppState, MacroState, MicroState, ViewName } from './state';

type Params = Readonly<Record<string, string>>;

const FILTER_PARAMS: Readonly<Record<FilterKey, string>> = {
  hosted: 'hosting',
  systems: 'systems',
  machines: 'machines',
  tags: 'capabilities',
};

export function parseHash(hash: string) {
  const [path, query = ''] = hash.replace(/^#/, '').split('?');
  const params: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const [k, v = ''] = pair.split('=');
    // Treat malformed external links as absent, matching the existing route contract.
    try {
      params[decodeURIComponent(k)] = decodeURIComponent(v);
    } catch {
      continue;
    }
  }
  return { path, params: params as Params };
}
export const viewFor = (hash: string): ViewName => {
  const { path } = parseHash(hash);
  if (path === 'progress') return 'progress';
  return path === 'ranking'
    ? 'ranking'
    : path === 'workflows'
      ? 'workflows'
      : ['methodology', 'macro-guide'].includes(path)
        ? 'methodology'
        : 'leaderboard';
};

/** A listed filter parameter switches on only its values; an absent one keeps its default (all on, or no required capabilities). */
const readFilters = (filters: RecordFilters, params: Params) =>
  mapFilters(filters, (toggles, key) => {
    const param = FILTER_PARAMS[key];
    const selected = param in params ? new Set(params[param].split(',')) : null;
    return Object.fromEntries(
      Object.keys(toggles).map((value) => [
        value,
        selected ? selected.has(value) : key !== 'tags',
      ]),
    );
  });

function readMacro(
  macro: MacroState,
  params: Params,
  bootstrap: Bootstrap,
  host: string,
): MacroState {
  const workflows = workflowKeys(bootstrap.macroSuite.scenarios);
  // The Macrobench timetable shows the workflows only, so search is its one presentation parameter.
  const next: MacroState = {
    ...macro,
    rank: workflows.includes(params.workflow) ? params.workflow : workflows[0],
    rankDesc: params.order === 'desc',
    campaign: new Set((params.campaign ?? '').split(',').filter(Boolean)),
    filters: readFilters(macro.filters, params),
    search: params.q ?? '',
  };
  return {
    ...next,
    comparison: macroSelection(bootstrap, host, next).comparison,
  };
}

function readMicro(micro: MicroState, params: Params): MicroState {
  const op =
    params.op === 'data' ||
    params.op === 'explorer' ||
    isBranchOperation(params.op)
      ? params.op
      : params.cond?.includes(':')
        ? 'explorer'
        : '';
  return {
    ...micro,
    filters: readFilters(micro.filters, params),
    search: params.q ?? '',
    statistic: params.stat === 'mean' ? 'mean' : 'median',
    simulation: params.mode !== 'native',
    operation: op,
    condition: params.cond ?? '',
  };
}

/** The state a link describes. Unknown hosts, workflows, columns and malformed pairs fall back to the current state. */
export function applyHash(
  previous: AppState,
  hash: string,
  bootstrap: Bootstrap,
): AppState {
  const { path, params } = parseHash(hash);
  const state: AppState = {
    ...previous,
    host: hostsFor(bootstrap).some(([key]) => key === params.host)
      ? params.host
      : previous.host,
    macro: params.comparison
      ? { ...previous.macro, comparison: params.comparison }
      : previous.macro,
  };
  switch (path) {
    case 'workflows': {
      const archive = archiveOptions(bootstrap).find(
        (option) => option.value === params.source,
      );
      const nextArchive =
        archive?.value ??
        (params.source === 'leaderboard' ||
        (params.host !== undefined && params.source === undefined)
          ? ''
          : state.macro.archive);
      const nextWorkflow = workflowKeys(
        bootstrap.macroSuite.scenarios,
      ).includes(params.workflow)
        ? params.workflow
        : state.macro.workflow;
      return {
        ...state,
        suite: 'macro',
        macro: {
          ...state.macro,
          workflow: nextWorkflow,
          archive: nextArchive,
        },
      };
    }
    case 'agent-workflows': {
      const macro = readMacro(state.macro, params, bootstrap, state.host);
      const archive = archiveOptions(bootstrap).find(
        (option) => option.value === params.source,
      );
      const savedCampaign = params.host === state.host || params.campaign;
      return {
        ...state,
        suite: 'macro',
        macro: {
          ...macro,
          archive:
            archive?.value ??
            (params.source === 'leaderboard' || savedCampaign
              ? ''
              : macro.archive),
        },
      };
    }
    case 'ranking':
      return {
        ...state,
        suite: 'macro',
        macro: readMacro(state.macro, params, bootstrap, state.host),
      };
    case 'microbench':
      return {
        ...state,
        suite: 'micro',
        micro: readMicro(state.micro, params),
      };
    case 'methodology':
      return { ...state, suite: 'micro' };
    case 'macro-guide':
      return { ...state, suite: 'macro' };
    default:
      return state;
  }
}

/** The shortest link to the leaderboard as it is: parameters at their defaults are left out. */
export function boardHash(
  state: AppState,
  bootstrap: Bootstrap,
  path = state.suite === 'macro' ? 'agent-workflows' : 'microbench',
) {
  const parts: [string, string][] = [];
  const add = (key: string, value: string | false) => {
    if (value) parts.push([key, value]);
  };
  const { macro } = state,
    shown = state[state.suite];
  const defaultHost = defaultHostOf(bootstrap);
  const defaultArchive = archiveOptions(bootstrap)[0]?.value;
  if (state.suite === 'macro') {
    if (
      path === 'agent-workflows' &&
      defaultArchive &&
      (macro.archive !== defaultArchive || state.host !== defaultHost)
    ) {
      add('source', macro.archive || 'leaderboard');
    }
    add(
      'workflow',
      macro.rank !== workflowKeys(bootstrap.macroSuite.scenarios)[0] &&
        macro.rank,
    );
    add('order', macro.rankDesc && 'desc');
    add(
      'campaign',
      macro.campaign.size > 0 &&
        [...macro.campaign]
          .filter((id) =>
            bootstrap.macroCampaigns.some((c) => c.campaign_id === id),
          )
          .join(','),
    );
  }
  if (state.suite === 'micro') {
    add('stat', state.micro.statistic === 'mean' && 'mean');
    add('mode', !state.micro.simulation && 'native');
    add('op', state.micro.operation);
    add('cond', state.micro.condition);
  }
  add('q', shown.search);
  for (const key of FILTER_KEYS) {
    const toggles = shown.filters[key];
    if (narrows(toggles, key))
      parts.push([
        FILTER_PARAMS[key],
        Object.keys(toggles)
          .filter((value) => toggles[value])
          .join(','),
      ]);
  }
  add('host', state.host !== defaultHost && state.host);
  add(
    'comparison',
    state.suite === 'macro' &&
      macro.comparison !==
        macroSelection(bootstrap, state.host, macro).defaultComparison &&
      macro.comparison,
  );
  return `#${path}${parts.length ? '?' + parts.map(([key, value]) => `${key}=${encodeURIComponent(value).replaceAll('%2C', ',')}`).join('&') : ''}`;
}

/** The link to the view that a hash names, carrying the current selections. */
export function routeHash(state: AppState, bootstrap: Bootstrap, hash: string) {
  const { path } = parseHash(hash);
  if (path === 'progress') return '#progress';
  if (path === 'ranking')
    return boardHash({ ...state, suite: 'macro' }, bootstrap, 'ranking');
  if (path === 'workflows') {
    const { macro } = state,
      defaultArchive = archiveOptions(bootstrap)[0]?.value,
      source = macro.archive
        ? `&source=${encodeURIComponent(macro.archive)}`
        : defaultArchive
          ? '&source=leaderboard'
          : '',
      comparison =
        state.suite === 'macro' &&
        !macro.archive &&
        macro.comparison &&
        macro.comparison !==
          macroSelection(bootstrap, state.host, macro).defaultComparison
          ? `&comparison=${encodeURIComponent(macro.comparison)}`
          : '',
      host =
        !macro.archive && state.host !== defaultHostOf(bootstrap)
          ? `&host=${encodeURIComponent(state.host)}`
          : '';
    return `#workflows?workflow=${macro.workflow}${source}${host}${comparison}`;
  }
  if (path === 'methodology' || path === 'macro-guide')
    return state.suite === 'macro' ? '#macro-guide' : '#methodology';
  return boardHash(state, bootstrap);
}

import type { Bootstrap } from '../data/types';
import {
  FILTER_KEYS,
  mapFilters,
  narrows,
  type FilterKey,
  type RecordFilters,
} from '../domain/filter';
import { hostsFor } from '../domain/host';
import { workflowKeys } from '../features/macrobench/definitions';
import { macroSelection } from '../features/macrobench/selection';
import { columnIds, isScoreColumnId } from '../features/microbench/columns';
import {
  branchRows,
  dataRows,
  isScoreKey,
} from '../features/microbench/domain';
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
  return path === 'ranking'
    ? 'ranking'
    : path === 'workflows'
      ? 'workflows'
      : ['methodology', 'macro-guide'].includes(path)
        ? 'methodology'
        : 'leaderboard';
};

/** A listed filter parameter switches on only its values; an absent one keeps every value on. */
const readFilters = (filters: RecordFilters, params: Params) =>
  mapFilters(filters, (toggles, key) => {
    const param = FILTER_PARAMS[key];
    const selected = param in params ? new Set(params[param].split(',')) : null;
    return Object.fromEntries(
      Object.keys(toggles).map((value) => [
        value,
        !selected || selected.has(value),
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

function readMicro(
  micro: MicroState,
  params: Params,
  bootstrap: Bootstrap,
): MicroState {
  const operations: readonly string[] = bootstrap.suite.rows.map(
      (row) => row.op,
    ),
    data = dataRows(operations),
    selected = (params.workloads ?? '')
      .split(',')
      .filter((op) => data.includes(op));
  const ids = columnIds(bootstrap.suite),
    columns = (params.columns ?? '').split(',').filter((id) => ids.all.has(id)),
    visible = columns.length ? new Set(columns) : ids.defaults;
  return {
    ...micro,
    mode: params.try === 'best' ? 'best' : 'first',
    sort: isScoreKey(params.sort) ? params.sort : 'branch',
    sortDesc: params.order === 'desc',
    ticked: new Set([
      ...branchRows(operations),
      ...(selected.length ? selected : data),
    ]),
    filters: readFilters(micro.filters, params),
    search: params.q ?? '',
    pages: {},
    columns: columns.length ? new Set(columns) : null,
    pin: visible.has(params.pin) ? params.pin : '',
    metric:
      visible.has(params.metric) && !isScoreColumnId(params.metric)
        ? params.metric
        : '',
    descending: params.direction === 'desc',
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
    case 'workflows':
      return {
        ...state,
        suite: 'macro',
        macro: workflowKeys(bootstrap.macroSuite.scenarios).includes(
          params.workflow,
        )
          ? { ...state.macro, workflow: params.workflow }
          : state.macro,
      };
    case 'agent-workflows':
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
        micro: readMicro(state.micro, params, bootstrap),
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
  const { macro, micro } = state,
    shown = state[state.suite];
  if (state.suite === 'macro') {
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
  } else {
    add('try', micro.mode === 'best' && 'best');
    add('sort', micro.sort !== 'branch' && micro.sort);
    add('order', micro.sortDesc && 'desc');
    const data = dataRows(bootstrap.suite.rows.map((row) => row.op));
    add(
      'workloads',
      data.some((op) => !micro.ticked.has(op)) &&
        data.filter((op) => micro.ticked.has(op)).join(','),
    );
  }
  add('q', shown.search);
  if (state.suite === 'micro') {
    add('columns', micro.columns !== null && [...micro.columns].join(','));
    add('pin', micro.pin);
    add('metric', micro.metric);
    add('direction', Boolean(micro.metric) && micro.descending && 'desc');
  }
  for (const key of FILTER_KEYS) {
    const toggles = shown.filters[key];
    if (narrows(toggles))
      parts.push([
        FILTER_PARAMS[key],
        Object.keys(toggles)
          .filter((value) => toggles[value])
          .join(','),
      ]);
  }
  add('host', state.host !== hostsFor(bootstrap)[0]?.[0] && state.host);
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
  if (path === 'ranking')
    return boardHash({ ...state, suite: 'macro' }, bootstrap, 'ranking');
  if (path === 'workflows') {
    const { macro } = state,
      comparison =
        state.suite === 'macro' &&
        macro.comparison &&
        macro.comparison !==
          macroSelection(bootstrap, state.host, macro).defaultComparison
          ? `&comparison=${encodeURIComponent(macro.comparison)}`
          : '',
      host =
        state.host !== hostsFor(bootstrap)[0]?.[0]
          ? `&host=${encodeURIComponent(state.host)}`
          : '';
    return `#workflows?workflow=${macro.workflow}${host}${comparison}`;
  }
  if (path === 'methodology' || path === 'macro-guide')
    return state.suite === 'macro' ? '#macro-guide' : '#methodology';
  return boardHash(state, bootstrap);
}

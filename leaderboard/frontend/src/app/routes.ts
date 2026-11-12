import { getMacroSelection } from '../features/macrobench/model';
import type { Bootstrap } from '../data/types';
import type { AppState, MatrixState, ViewName } from './state';
import { hostsFor } from './state';

const FILTERS = {
  hosted: 'hosting',
  system: 'systems',
  machine: 'machines',
  tag: 'capabilities',
} as const;
const MACRO_FILTERS = {
  macroHosted: 'hosting',
  macroSystem: 'systems',
  macroMachine: 'machines',
  macroTag: 'capabilities',
} as const;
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
  return { path, params };
}
export const viewFor = (hash: string): ViewName => {
  const { path } = parseHash(hash);
  return path === 'insights'
    ? 'insights'
    : path === 'workflows'
      ? 'workflows'
      : path === 'dataset'
        ? 'operations'
        : ['methodology', 'macro-guide'].includes(path)
          ? 'methodology'
          : 'leaderboard';
};
export function applyHash(
  previous: AppState,
  hash: string,
  bootstrap: Bootstrap,
): AppState {
  const { path, params } = parseHash(hash);
  const state = { ...previous };
  if (hostsFor(bootstrap).some(([key]) => key === params.host))
    state.host = params.host;
  if (params.comparison) state.comparison = params.comparison;
  const workflows = Object.keys(bootstrap.macroSuite.scenarios);
  if (path === 'insights') {
    if (params.suite === 'micro' || params.suite === 'macro')
      state.suite = params.suite;
    return state;
  }
  if (path === 'workflows') {
    state.suite = 'macro';
    if (workflows.includes(params.workflow)) state.workflow = params.workflow;
    return state;
  }
  if (['microbench', 'dataset', 'methodology'].includes(path))
    state.suite = 'micro';
  if (path === 'macro-guide') state.suite = 'macro';
  if (
    path === 'dataset' &&
    [...bootstrap.suite.rows.map((r) => r.op), 'load', 'provision'].includes(
      params.operation,
    )
  )
    state.op = params.operation;
  if (path !== 'microbench' && path !== 'agent-workflows') return state;
  if (path === 'agent-workflows') {
    state.suite = 'macro';
    state.rank = workflows.includes(params.workflow)
      ? params.workflow
      : workflows[0];
    state.rankDesc = params.order === 'desc';
    state.campaign = new Set(
      (params.campaign ?? '').split(',').filter(Boolean),
    );
  } else {
    state.mode = params.try === 'best' ? 'best' : 'first';
    state.sort = ['branch', 'data', 'load'].includes(params.sort)
      ? params.sort
      : 'branch';
    state.sortDesc = params.order === 'desc';
    const dataRows = bootstrap.suite.rows.slice(3).map((r) => r.op),
      selected = (params.workloads ?? '')
        .split(',')
        .filter((op) => dataRows.some((key) => key === op));
    state.ticked = new Set([
      ...bootstrap.suite.rows.slice(0, 3).map((r) => r.op),
      ...(selected.length ? selected : dataRows),
    ]);
  }
  const filters = state.suite === 'macro' ? MACRO_FILTERS : FILTERS;
  for (const [key, param] of Object.entries(filters)) {
    const field = key as keyof typeof FILTERS | keyof typeof MACRO_FILTERS,
      map = state[field],
      selected = param in params ? new Set(params[param].split(',')) : null;
    state[field] = Object.fromEntries(
      Object.keys(map).map((value) => [
        value,
        !selected || selected.has(value),
      ]),
    );
  }
  const metrics = [
    'hosting',
    'version',
    'machine',
    'cpus',
    'memory',
    'capabilities',
    'region',
    'date',
    'profile',
  ];
  const native =
    state.suite === 'micro'
      ? [
          'score-branch',
          'score-data',
          'score-load',
          ...bootstrap.suite.rows.map((r) => r.op),
          'load',
          'provision',
        ]
      : workflows;
  const valid = new Set([
    ...native,
    ...metrics,
    ...(state.suite === 'macro' ? workflows.map((k) => `setup-${k}`) : []),
  ]);
  const columns = (params.columns ?? '')
    .split(',')
    .filter((id) => valid.has(id));
  const visible = new Set(
    columns.length ? columns : [...native, 'hosting', 'version'],
  );
  const matrix: MatrixState = {
    ...state.matrix[state.suite],
    search: params.q ?? '',
    pages: {},
    columns: columns.length ? new Set(columns) : null,
    pin: visible.has(params.pin) ? params.pin : '',
    sort:
      visible.has(params.metric) &&
      !params.metric?.startsWith('score-') &&
      !workflows.includes(params.metric)
        ? params.metric
        : '',
    descending: params.direction === 'desc',
  };
  state.matrix = { ...state.matrix, [state.suite]: matrix };
  if (state.suite === 'macro')
    state.comparison = getMacroSelection(bootstrap, state).comparison;
  return state;
}
export function boardHash(state: AppState, bootstrap: Bootstrap) {
  const parts: [string, string][] = [];
  const add = (key: string, value: string | false) => {
    if (value) parts.push([key, value]);
  };
  if (state.suite === 'macro') {
    add(
      'workflow',
      state.rank !== Object.keys(bootstrap.macroSuite.scenarios)[0] &&
        state.rank,
    );
    add('order', state.rankDesc && 'desc');
    add(
      'campaign',
      state.campaign.size > 0 &&
        [...state.campaign]
          .filter((id) =>
            bootstrap.macroCampaigns.some((c) => c.campaign_id === id),
          )
          .join(','),
    );
  } else {
    add('try', state.mode === 'best' && 'best');
    add('sort', state.sort !== 'branch' && state.sort);
    add('order', state.sortDesc && 'desc');
    const dataRows = bootstrap.suite.rows.slice(3).map((r) => r.op);
    add(
      'workloads',
      dataRows.some((op) => !state.ticked.has(op)) &&
        dataRows.filter((op) => state.ticked.has(op)).join(','),
    );
  }
  const matrix = state.matrix[state.suite];
  add('q', matrix.search);
  add('columns', matrix.columns !== null && [...matrix.columns].join(','));
  add('pin', matrix.pin);
  add('metric', matrix.sort);
  add('direction', Boolean(matrix.sort) && matrix.descending && 'desc');
  for (const [key, param] of Object.entries(
    state.suite === 'macro' ? MACRO_FILTERS : FILTERS,
  )) {
    const map = state[key as keyof typeof FILTERS | keyof typeof MACRO_FILTERS];
    if (Object.values(map).some((v) => !v))
      parts.push([
        param,
        Object.keys(map)
          .filter((v) => map[v])
          .join(','),
      ]);
  }
  add('host', state.host !== hostsFor(bootstrap)[0]?.[0] && state.host);
  add(
    'comparison',
    state.suite === 'macro' &&
      state.comparison !==
        getMacroSelection(bootstrap, { ...state, comparison: '' }).comparison &&
      state.comparison,
  );
  return `#${state.suite === 'macro' ? 'agent-workflows' : 'microbench'}${parts.length ? '?' + parts.map(([key, value]) => `${key}=${encodeURIComponent(value).replaceAll('%2C', ',')}`).join('&') : ''}`;
}
export function routeHash(state: AppState, bootstrap: Bootstrap, hash: string) {
  const { path } = parseHash(hash),
    comparison =
      state.suite === 'macro' &&
      state.comparison &&
      state.comparison !==
        getMacroSelection(bootstrap, { ...state, comparison: '' }).comparison
        ? `&comparison=${encodeURIComponent(state.comparison)}`
        : '',
    host =
      state.host !== hostsFor(bootstrap)[0]?.[0]
        ? `&host=${encodeURIComponent(state.host)}`
        : '';
  if (path === 'insights')
    return `#insights?suite=${state.suite}${host}${comparison}`;
  if (path === 'workflows')
    return `#workflows?workflow=${state.workflow}${host}${comparison}`;
  if (path === 'dataset')
    return `#dataset?operation=${state.op}${host}${comparison}`;
  if (path === 'methodology' || path === 'macro-guide')
    return state.suite === 'macro' ? '#macro-guide' : '#methodology';
  return boardHash(state, bootstrap);
}

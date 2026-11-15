import { describe, expect, it } from 'vitest';
import type { Bootstrap } from '../data/types';
import type { MacroRecord, WorkflowKey } from '../features/macrobench/types';
import type { MicroRecord, Suite } from '../features/microbench/types';
import { hostsFor } from '../domain/host';
import { applyHash, boardHash, parseHash, routeHash, viewFor } from './routes';
import { appReducer, initialState } from './state';

const operations = [
  'time_to_first_query',
  'branch_create',
  'branch_connect',
  'read',
  'range_read',
  'insert',
  'update',
  'range_update',
] as const;
const workflows: readonly WorkflowKey[] = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
];
const suite: Suite = {
  suite: 'unit-1',
  seed: 1,
  tries: 3,
  table: 'item',
  range_size: 10,
  chain_length: 4,
  rows: operations.map((op) => ({ op, batch: 1 })),
  dataset: {
    path: 'seed.sql',
    sha256: 'a'.repeat(64),
    row_counts: { item: 10 },
  },
};
const environment = {
  cpu: 'Recorded CPU',
  cpus: 8,
  memory_bytes: 16 * 2 ** 30,
};
const alpha: MicroRecord = {
  system: 'Alpha',
  machine: 'bench-01',
  source: 'alpha/results/20261111/bench-01.json',
  version: '1',
  hosted: 'no',
  execution_profile: 'local_single_host',
  tags: ['SQL', 'branching'],
  environment,
  date: '2026-11-11',
  result: operations.map(() => [1, 1, 1] as const),
  load_time: 1,
  provision_time: 1,
};
const beta: MicroRecord = {
  ...alpha,
  system: 'Beta',
  machine: 'bench-02',
  hosted: 'yes',
  tags: ['SQL'],
  environment: { ...environment, cpus: 16 },
  source: 'beta/results/20261111/bench-02.json',
};
const attempts = Object.fromEntries(
  workflows.map((key) => [
    key,
    {
      attempt_id: `bb_${key}`,
      date: '2026-11-11',
      source: `alpha/macro/${key}.json`,
      outcome: { status: 'verified', completion_sec: 1, reasons: [] },
    },
  ]),
) as MacroRecord['attempts'];
const campaign: MacroRecord = {
  ...alpha,
  folder: 'alpha',
  campaign_id: 'campaign-alpha',
  group: 'cohort',
  preset: 'full',
  native_only: false,
  commit: '0'.repeat(40),
  started: '2026-11-11T12:00:00+00:00',
  attempts,
};
const bootstrap: Bootstrap = {
  phase: 'local',
  suite,
  data: [alpha, beta],
  excluded: [],
  macroCampaigns: [
    campaign,
    {
      ...campaign,
      system: beta.system,
      machine: beta.machine,
      source: 'beta/macro/campaign-beta.json',
      tags: beta.tags,
      hosted: beta.hosted,
      environment: beta.environment,
      campaign_id: 'campaign-beta',
    },
  ],
  macroExcluded: [],
  verbs: [],
  verbsExcluded: [],
  macroSuite: {
    scenarios: Object.fromEntries(workflows.map((key) => [key, key])),
  },
};

describe('external hash parsing', () => {
  it.each([
    ['#agent-workflows?workflow=%&view=old', { view: 'old' }],
    ['#agent-workflows?workflow=%E0%A4%A&view=old', { view: 'old' }],
    ['#agent-workflows?%zz=1&workflow=ops_agent', { workflow: 'ops_agent' }],
    ['#agent-workflows?a%ZZ=1&b=%C3&c=ok', { c: 'ok' }],
  ])(
    'ignores malformed pairs without losing valid siblings: %s',
    (hash, expected) => {
      expect({ ...parseHash(hash).params }).toEqual(expected);
    },
  );

  it('keeps prototype-shaped fields as data and rejects them as workflow or operation names', () => {
    const parsed = parseHash(
      '#agent-workflows?__proto__=polluted&constructor=own&workflow=constructor',
    );
    expect(Object.getPrototypeOf(parsed.params)).toBeNull();
    expect(parsed.params.__proto__).toBe('polluted');
    expect(parsed.params.constructor).toBe('own');
    expect(
      applyHash(
        initialState(bootstrap),
        '#agent-workflows?workflow=constructor',
        bootstrap,
      ).macro.rank,
    ).toBe('rl_env');
    expect(Object.hasOwn({}, 'polluted')).toBe(false);
  });

  it('restores only published hosts and known columns', () => {
    const initial = initialState(bootstrap);
    const state = applyHash(
      initial,
      '#microbench?host=unknown&columns=constructor,read,unknown&pin=constructor&metric=unknown',
      bootstrap,
    );
    expect(state.host).toBe(initial.host);
    expect([...(state.micro.columns ?? [])]).toEqual(['read']);
    expect(state.micro.pin).toBe('');
    expect(state.micro.metric).toBe('');
  });
});

describe('saved comparison links', () => {
  it('roundtrips every microbenchmark query field while preserving macro selections', () => {
    const host = hostsFor(bootstrap)[1]?.[0];
    expect(host).toBeDefined();
    const hash =
      '#microbench?try=best&sort=data&order=desc&workloads=read,insert&q=Alpha%20SQL&columns=score-data,read,hosting&pin=read&metric=hosting&direction=desc&hosting=no&systems=Alpha&machines=bench-01&capabilities=SQL&host=' +
      encodeURIComponent(host ?? '');
    const state = applyHash(initialState(bootstrap), hash, bootstrap);
    expect(state.suite).toBe('micro');
    expect(state.micro.mode).toBe('best');
    expect(state.micro.sort).toBe('data');
    expect(state.micro.sortDesc).toBe(true);
    expect([...state.micro.ticked]).toEqual([
      ...operations.slice(0, 3),
      'read',
      'insert',
    ]);
    expect(state.host).toBe(host);
    expect(state.micro.filters).toEqual({
      hosted: { no: true, yes: false },
      systems: { Alpha: true, Beta: false },
      machines: { 'bench-01': true, 'bench-02': false },
      tags: { SQL: true, branching: false },
    });
    expect(state.micro).toMatchObject({
      search: 'Alpha SQL',
      pin: 'read',
      metric: 'hosting',
      descending: true,
      pages: {},
    });
    const restored = applyHash(
      initialState(bootstrap),
      boardHash(state, bootstrap),
      bootstrap,
    );
    expect(restored).toEqual(state);
    expect(restored.macro.filters.systems).toEqual({ Alpha: true, Beta: true });
  });

  it('roundtrips macro campaigns, comparison settings, search, and filters', () => {
    const hash =
      '#agent-workflows?workflow=ops_agent&order=desc&campaign=campaign-alpha&comparison=cohort%3Alocal_single_host%3Afalse&q=Alpha&columns=ops_agent,setup-ops_agent,cpus&pin=cpus&metric=setup-ops_agent&direction=desc&hosting=no&systems=Alpha&machines=bench-01&capabilities=branching';
    const state = applyHash(initialState(bootstrap), hash, bootstrap);
    expect(state.suite).toBe('macro');
    expect(state.macro.rank).toBe('ops_agent');
    expect(state.macro.rankDesc).toBe(true);
    expect(state.macro.workflow).toBe('rl_env');
    expect([...state.macro.campaign]).toEqual(['campaign-alpha']);
    expect(state.macro.comparison).toBe('cohort:local_single_host:false');
    expect(state.macro.filters).toEqual({
      hosted: { no: true, yes: false },
      systems: { Alpha: true, Beta: false },
      machines: { 'bench-01': true, 'bench-02': false },
      tags: { SQL: false, branching: true },
    });
    expect(state.macro.search).toBe('Alpha');
    // The timetable shows the six workflows only, so column, pin and metric parameters do not apply to Macrobench.
    expect(state.micro).toEqual(initialState(bootstrap).micro);
    expect(boardHash(state, bootstrap)).not.toMatch(/columns=|pin=|metric=/);
    expect(
      applyHash(
        initialState(bootstrap),
        boardHash(state, bootstrap),
        bootstrap,
      ),
    ).toEqual(state);
  });

  it("opens one workflow's ranking with the leaderboard filters and roundtrips it", () => {
    const hash = '#ranking?workflow=dev_agent&q=Alpha&hosting=no';
    expect(viewFor(hash)).toBe('ranking');
    const state = applyHash(initialState(bootstrap), hash, bootstrap);
    expect(state.suite).toBe('macro');
    expect(state.macro.rank).toBe('dev_agent');
    expect(state.macro.search).toBe('Alpha');
    expect(state.macro.filters.hosted).toEqual({ no: true, yes: false });
    const saved = routeHash(state, bootstrap, hash);
    expect(saved.startsWith('#ranking?')).toBe(true);
    expect(applyHash(initialState(bootstrap), saved, bootstrap)).toEqual(state);
  });

  it('preserves explicit all-off filters rather than resetting them to all-on', () => {
    for (const suite of ['microbench', 'agent-workflows']) {
      const state = applyHash(
        initialState(bootstrap),
        `#${suite}?hosting=&systems=&machines=&capabilities=`,
        bootstrap,
      );
      for (const map of Object.values(state[state.suite].filters))
        expect(Object.values(map).every((value) => !value)).toBe(true);
      const saved = boardHash(state, bootstrap);
      expect(saved).toContain('systems=');
      expect(applyHash(initialState(bootstrap), saved, bootstrap)).toEqual(
        state,
      );
    }
  });

  it('keeps ranking independent of explorer selection and switches suites for each view', () => {
    const ranked = applyHash(
      initialState(bootstrap),
      '#agent-workflows?workflow=dev_agent',
      bootstrap,
    );
    const explorer = applyHash(
      ranked,
      '#workflows?workflow=ops_agent',
      bootstrap,
    );
    expect(explorer.macro.rank).toBe('dev_agent');
    expect(explorer.macro.workflow).toBe('ops_agent');
    expect(applyHash(explorer, '#workflows', bootstrap).macro.workflow).toBe(
      'ops_agent',
    );
    expect(applyHash(explorer, '#leaderboard', bootstrap).macro.rank).toBe(
      'dev_agent',
    );
    for (const hash of ['#microbench', '#methodology'])
      expect(applyHash(explorer, hash, bootstrap).suite).toBe('micro');
    expect(applyHash(explorer, '#macro-guide', bootstrap).suite).toBe('macro');
    expect(viewFor('#macro-guide')).toBe('methodology');
    expect(viewFor('#workflows')).toBe('workflows');
    expect(routeHash(explorer, bootstrap, '#workflows')).toBe(
      '#workflows?workflow=ops_agent',
    );
  });

  it('keeps at least one reads-and-writes workload when an external selection is absent or invalid', () => {
    for (const selection of ['', 'unknown', 'branch_create']) {
      const state = applyHash(
        initialState(bootstrap),
        `#microbench?workloads=${selection}`,
        bootstrap,
      );
      expect([...state.micro.ticked]).toEqual(operations);
    }
  });
});

describe('state transitions', () => {
  const reduce = appReducer(bootstrap),
    initial = initialState(bootstrap);

  it('starts another host from its default comparison, newest runs and first pages', () => {
    const host = hostsFor(bootstrap)[1]?.[0] ?? '';
    const chosen = reduce(
      reduce(reduce(initial, { type: 'page', matrix: 'micro-no', page: 1 }), {
        type: 'run',
        slot: ['campaign-alpha', 'old'],
        campaign: 'old',
      }),
      { type: 'host', host },
    );
    expect(chosen.host).toBe(host);
    expect(chosen.macro.comparison).toBe('');
    expect([...chosen.macro.campaign]).toEqual([]);
    expect(chosen.micro.pages).toEqual({});
  });

  it('returns to the first page when the Microbench search changes, but keeps Macrobench pages out of its search', () => {
    const paged = reduce(initial, {
      type: 'page',
      matrix: 'micro-no',
      page: 1,
    });
    expect(
      reduce(paged, { type: 'search', suite: 'micro', search: 'Alpha' }).micro,
    ).toMatchObject({ search: 'Alpha', pages: {} });
    expect(
      reduce(paged, { type: 'search', suite: 'macro', search: 'Alpha' }),
    ).toMatchObject({
      macro: { search: 'Alpha' },
      micro: { search: '', pages: { 'micro-no': 1 } },
    });
  });

  it('ends a pin or presentation sort on a hidden column, and Reset columns ends both', () => {
    const sorted = reduce(reduce(initial, { type: 'pin', pin: 'read' }), {
      type: 'metricSort',
      metric: 'hosting',
      descending: true,
    });
    expect(
      reduce(sorted, { type: 'columns', columns: new Set(['read']) }).micro,
    ).toMatchObject({ pin: 'read', metric: '' });
    expect(
      reduce(sorted, { type: 'columns', columns: new Set(['hosting']) }).micro,
    ).toMatchObject({ pin: '', metric: 'hosting' });
    expect(reduce(sorted, { type: 'resetColumns' }).micro).toMatchObject({
      columns: null,
      pin: '',
      metric: '',
    });
  });

  it('ranks by a score and drops the presentation sort without changing pages', () => {
    const paged = reduce(
      reduce(initial, {
        type: 'metricSort',
        metric: 'hosting',
        descending: true,
      }),
      { type: 'page', matrix: 'micro-no', page: 1 },
    );
    expect(
      reduce(paged, { type: 'scoreSort', sort: 'data', descending: true })
        .micro,
    ).toMatchObject({
      sort: 'data',
      sortDesc: true,
      metric: '',
      pages: { 'micro-no': 1 },
    });
  });

  it('keeps the order when only the ranked workflow changes', () => {
    const descending = reduce(initial, {
      type: 'rank',
      workflow: 'rl_env',
      descending: true,
    });
    expect(
      reduce(descending, { type: 'rank', workflow: 'dev_agent' }).macro,
    ).toMatchObject({ rank: 'dev_agent', rankDesc: true });
  });

  it('records only an older run of a slot and replaces the earlier choice', () => {
    const slot = ['newest', 'older', 'oldest'];
    const older = reduce(initial, { type: 'run', slot, campaign: 'older' });
    expect([...older.macro.campaign]).toEqual(['older']);
    expect([
      ...reduce(older, { type: 'run', slot, campaign: 'oldest' }).macro
        .campaign,
    ]).toEqual(['oldest']);
    expect([
      ...reduce(older, { type: 'run', slot, campaign: 'newest' }).macro
        .campaign,
    ]).toEqual([]);
  });
});

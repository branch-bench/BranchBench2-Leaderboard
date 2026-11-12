import { describe, expect, it } from 'vitest';
import type { Bootstrap } from '../data/types';
import type { MacroRecord, WorkflowKey } from '../features/macrobench/types';
import type { MicroRecord, Suite } from '../features/microbench/types';
import { applyHash, boardHash, parseHash, routeHash, viewFor } from './routes';
import { hostsFor, initialState } from './state';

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
  systems: {},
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
    suite: 'macro-1',
    scenarios: Object.fromEntries(workflows.map((key) => [key, key])),
    outcomes: ['verified', 'incomplete', 'failed', 'timed_out'],
    verbs: [],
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
      ).rank,
    ).toBe('rl_env');
    expect(
      applyHash(
        initialState(bootstrap),
        '#dataset?operation=constructor',
        bootstrap,
      ).op,
    ).toBe('time_to_first_query');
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
    expect([...(state.matrix.micro.columns ?? [])]).toEqual(['read']);
    expect(state.matrix.micro.pin).toBe('');
    expect(state.matrix.micro.sort).toBe('');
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
    expect(state.mode).toBe('best');
    expect(state.sort).toBe('data');
    expect(state.sortDesc).toBe(true);
    expect([...state.ticked]).toEqual([
      ...operations.slice(0, 3),
      'read',
      'insert',
    ]);
    expect(state.host).toBe(host);
    expect(state.hosted).toEqual({ no: true, yes: false });
    expect(state.system).toEqual({ Alpha: true, Beta: false });
    expect(state.machine).toEqual({ 'bench-01': true, 'bench-02': false });
    expect(state.tag).toEqual({ SQL: true, branching: false });
    expect(state.matrix.micro).toMatchObject({
      search: 'Alpha SQL',
      pin: 'read',
      sort: 'hosting',
      descending: true,
      pages: {},
    });
    const restored = applyHash(
      initialState(bootstrap),
      boardHash(state, bootstrap),
      bootstrap,
    );
    expect(restored).toEqual(state);
    expect(restored.macroSystem).toEqual({ Alpha: true, Beta: true });
  });

  it('roundtrips macro campaigns, comparison settings, presentation, and filters', () => {
    const hash =
      '#agent-workflows?workflow=ops_agent&order=desc&campaign=campaign-alpha&comparison=cohort%3Alocal_single_host%3Afalse&q=Alpha&columns=ops_agent,setup-ops_agent,cpus&pin=cpus&metric=setup-ops_agent&direction=desc&hosting=no&systems=Alpha&machines=bench-01&capabilities=branching';
    const state = applyHash(initialState(bootstrap), hash, bootstrap);
    expect(state.suite).toBe('macro');
    expect(state.rank).toBe('ops_agent');
    expect(state.rankDesc).toBe(true);
    expect(state.workflow).toBe('rl_env');
    expect([...state.campaign]).toEqual(['campaign-alpha']);
    expect(state.comparison).toBe('cohort:local_single_host:false');
    expect(state.macroHosted).toEqual({ no: true, yes: false });
    expect(state.macroSystem).toEqual({ Alpha: true, Beta: false });
    expect(state.macroMachine).toEqual({ 'bench-01': true, 'bench-02': false });
    expect(state.macroTag).toEqual({ SQL: false, branching: true });
    expect(state.matrix.macro).toMatchObject({
      search: 'Alpha',
      pin: 'cpus',
      sort: 'setup-ops_agent',
      descending: true,
    });
    expect(
      applyHash(
        initialState(bootstrap),
        boardHash(state, bootstrap),
        bootstrap,
      ),
    ).toEqual(state);
  });

  it('preserves explicit all-off filters rather than resetting them to all-on', () => {
    for (const suite of ['microbench', 'agent-workflows']) {
      const state = applyHash(
        initialState(bootstrap),
        `#${suite}?hosting=&systems=&machines=&capabilities=`,
        bootstrap,
      );
      const macro = state.suite === 'macro';
      for (const map of macro
        ? [
            state.macroHosted,
            state.macroSystem,
            state.macroMachine,
            state.macroTag,
          ]
        : [state.hosted, state.system, state.machine, state.tag])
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
    expect(explorer.rank).toBe('dev_agent');
    expect(explorer.workflow).toBe('ops_agent');
    expect(applyHash(explorer, '#workflows', bootstrap).workflow).toBe(
      'ops_agent',
    );
    expect(applyHash(explorer, '#leaderboard', bootstrap).rank).toBe(
      'dev_agent',
    );
    for (const hash of ['#microbench', '#dataset', '#methodology'])
      expect(applyHash(explorer, hash, bootstrap).suite).toBe('micro');
    expect(applyHash(explorer, '#macro-guide', bootstrap).suite).toBe('macro');
    expect(applyHash(explorer, '#insights?suite=micro', bootstrap).suite).toBe(
      'micro',
    );
    expect(viewFor('#dataset?operation=read')).toBe('operations');
    expect(viewFor('#macro-guide')).toBe('methodology');
    expect(viewFor('#workflows')).toBe('workflows');
    expect(viewFor('#insights')).toBe('insights');
    expect(routeHash(explorer, bootstrap, '#workflows')).toBe(
      '#workflows?workflow=ops_agent',
    );
    expect(routeHash({ ...explorer, op: 'read' }, bootstrap, '#dataset')).toBe(
      '#dataset?operation=read',
    );
  });

  it('keeps at least one reads-and-writes workload when an external selection is absent or invalid', () => {
    for (const selection of ['', 'unknown', 'branch_create']) {
      const state = applyHash(
        initialState(bootstrap),
        `#microbench?workloads=${selection}`,
        bootstrap,
      );
      expect([...state.ticked]).toEqual(operations);
    }
  });
});

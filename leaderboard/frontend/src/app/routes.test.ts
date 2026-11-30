import { describe, expect, it } from 'vitest';
import type { Bootstrap } from '../data/types';
import type {
  MacroRecord,
  VerbRecord,
  WorkflowKey,
} from '../features/macrobench/types';
import { shortVersion, systemLabel } from '../domain/format';
import { hostsFor } from '../domain/host';
import { applyHash, boardHash, parseHash, routeHash, viewFor } from './routes';
import { appReducer, initialState } from './state';

const workflows: readonly WorkflowKey[] = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
];
const environment = {
  cpu: 'Recorded CPU',
  cpus: 8,
  memory_bytes: 16 * 2 ** 30,
};
const alpha: VerbRecord = {
  system: 'Alpha',
  machine: 'bench-01',
  source: 'alpha/verbs/20261111/bench-01.json',
  version: '1',
  hosted: 'no',
  execution_profile: 'local_single_host',
  tags: ['SQL', 'branching'],
  environment,
  date: '2026-11-11',
  scale: 1,
  run_id: 'bb_00000001',
  native_only: false,
  verbs: ['branch'],
  axes: null,
  reps: 10,
  warmup: 3,
  engine_commit: '1'.repeat(40),
  commit: '2'.repeat(40),
  points: [],
};
const beta: VerbRecord = {
  ...alpha,
  system: 'Beta',
  machine: 'bench-02',
  hosted: 'yes',
  tags: ['SQL'],
  environment: { ...environment, cpus: 16 },
  source: 'beta/verbs/20261111/bench-02.json',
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
  macroArchive: [],
  verbs: [alpha, beta],
  verbsGrid: [],
  verbsExcluded: [],
  dataOps: [],
  dataOpsExcluded: [],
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

  it('keeps prototype-shaped fields as data and rejects them as workflow names', () => {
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

  it('ignores retired connector and operation parameters', () => {
    const initial = initialState(bootstrap);
    const state = applyHash(
      initial,
      '#microbench?host=unknown&sort=branch&operation=constructor',
      bootstrap,
    );
    expect(state.host).toBe(initial.host);
    expect(boardHash(state, bootstrap)).toBe('#microbench');
  });
});

describe('saved comparison links', () => {
  it('roundtrips the Microbenchmark host, view settings, and system search', () => {
    const host = hostsFor(bootstrap)[1]![0];
    const state = applyHash(
      initialState(bootstrap),
      '#microbench?operation=diff&stat=mean&mode=native&op=branch&cond=live&q=Alpha&host=' +
        encodeURIComponent(host),
      bootstrap,
    );
    expect(state.micro.search).toBe('Alpha');
    expect(state.micro.statistic).toBe('mean');
    expect(state.micro.simulation).toBe(false);
    expect(state.micro.operation).toBe('branch');
    expect(state.micro.condition).toBe('live');
    expect(state.host).toBe(host);
    const saved = boardHash(state, bootstrap);
    expect(saved).not.toContain('operation=');
    expect(saved).toContain('stat=mean');
    expect(saved).toContain('mode=native');
    expect(saved).toContain('op=branch');
    expect(saved).toContain('cond=live');
    expect(applyHash(initialState(bootstrap), saved, bootstrap)).toEqual(state);
    const defaults = applyHash(
      initialState(bootstrap),
      '#microbench',
      bootstrap,
    );
    expect(boardHash(defaults, bootstrap)).toBe('#microbench');
  });

  it('carries and restores the active archive source on #workflows links', () => {
    const withArchive: Bootstrap = {
      ...bootstrap,
      macroArchive: [
        {
          archive: 'macro_20261110',
          source: 'archive/macro/macro_20261110/dolt/ops_agent.json',
          backend: 'DOLT',
          folder: 'dolt',
          system: 'Dolt',
          scenario: 'ops_agent',
          elapsed_sec: 12.5,
          evidence: {
            status: 'completed',
            timed_out: false,
            native_only: false,
            unsupported_ops: [],
          },
          unverified: ['archive'],
        },
      ],
    };
    const start = initialState(withArchive);
    expect(start.macro.archive).toBe('macro_20261110/simulated');
    const wfHash = routeHash(
      { ...start, macro: { ...start.macro, workflow: 'ops_agent' } },
      withArchive,
      '#workflows',
    );
    expect(wfHash).toBe(
      '#workflows?workflow=ops_agent&source=macro_20261110%2Fsimulated',
    );
    const restored = applyHash(
      { ...start, macro: { ...start.macro, archive: '' } },
      wfHash,
      withArchive,
    );
    expect(restored.macro.workflow).toBe('ops_agent');
    expect(restored.macro.archive).toBe('macro_20261110/simulated');
    const boardWf = routeHash(
      {
        ...start,
        macro: { ...start.macro, archive: '', workflow: 'ops_agent' },
      },
      withArchive,
      '#workflows',
    );
    expect(boardWf).toBe('#workflows?workflow=ops_agent&source=leaderboard');
    expect(applyHash(start, boardWf, withArchive).macro.archive).toBe('');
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
});

describe('state transitions', () => {
  const reduce = appReducer(bootstrap),
    initial = initialState(bootstrap);

  it('resets the macro comparison but keeps the Microbenchmark search when changing hosts', () => {
    const selected = reduce(initial, {
      type: 'search',
      suite: 'micro',
      search: 'Dolt',
    });
    const state = reduce(selected, {
      type: 'host',
      host: hostsFor(bootstrap)[1]![0],
    });
    expect(state.micro.search).toBe('Dolt');
    expect(state.macro.comparison).toBe('');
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

  it('resets suite, search, and filters back to the main page on home', () => {
    const away = applyHash(
      initial,
      '#microbench?op=branch&q=Alpha&mode=native',
      bootstrap,
    );
    expect(away.suite).toBe('micro');
    expect(away.micro.search).toBe('Alpha');
    expect(reduce(away, { type: 'home' })).toEqual(initialState(bootstrap));
  });

  it('formats compact engine versions for narrow table cells', () => {
    expect(shortVersion('0.2.0a1 (pg 18.7 (Ubuntu 18.7-1.pgdg24.04+5))')).toBe(
      '0.2.0a1',
    );
    expect(shortVersion('18.7 (Ubuntu 18.7-1.pgdg24.04+5)')).toBe('18.7');
    expect(shortVersion('1.4.0')).toBe('1.4.0');
    expect(shortVersion('2.4.2')).toBe('2.4.2');
    expect(shortVersion('8.0.30-MatrixOne-v4.2.5')).toBe('4.2.5');
    expect(shortVersion('5.7.25-OceanBase seekdb-v1.4.1.0')).toBe('1.4.1.0');
    expect(shortVersion('v2.0')).toBe('2.0');
    expect(shortVersion('')).toBe('');
  });

  it('adds version and machine suffixes to systemLabel only where peer records collide', () => {
    const peers = [
      { system: 'Chronos', version: '0.2.0a1', machine: 'aws-1' },
      { system: 'Doltgres', version: '1.4.0', machine: 'aws-1' },
      { system: 'Doltgres', version: '1.5.0', machine: 'aws-1' },
    ];
    expect(systemLabel(peers[0]!, peers)).toBe('Chronos');
    expect(systemLabel(peers[1]!, peers)).toBe('Doltgres v1.4.0');
    expect(systemLabel(peers[2]!, peers)).toBe('Doltgres v1.5.0');

    const sameShort = [
      { system: 'Chronos', version: '0.2.0a1 (pg 17)', machine: 'aws-1' },
      { system: 'Chronos', version: '0.2.0a1 (pg 18)', machine: 'aws-1' },
    ];
    expect(systemLabel(sameShort[0]!, sameShort)).toBe(
      'Chronos v0.2.0a1 (pg 17)',
    );
    expect(systemLabel(sameShort[1]!, sameShort)).toBe(
      'Chronos v0.2.0a1 (pg 18)',
    );

    const sameVersionTwoBoxes = [
      { system: 'Doltgres', version: '1.5.0', machine: 'box-a' },
      { system: 'Doltgres', version: '1.5.0', machine: 'box-b' },
    ];
    expect(systemLabel(sameVersionTwoBoxes[0]!, sameVersionTwoBoxes)).toBe(
      'Doltgres (box-a)',
    );
  });
});

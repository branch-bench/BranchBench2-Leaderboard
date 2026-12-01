import { describe, expect, it } from 'vitest';
import { appReducer, initialState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import { defaultHost, hostKey, hostsFor } from '../../domain/host';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import {
  comparisonLabel,
  macroSelection,
  otherModeComparison,
} from './selection';
import type { Attempt, MacroRecord, VerbRecord } from './types';

const attempt: Attempt = {
  attempt_id: 'attempt',
  date: '2026-11-15',
  source: 'attempt.json',
  outcome: { status: 'verified', reasons: [], completion_sec: 10 },
};
const alphaHost = { cpu: 'AMD EPYC 7571', cpus: 4, memory_bytes: 16 * 2 ** 30 };
const prodHost = {
  cpu: 'Intel Xeon 6975P-C',
  cpus: 16,
  memory_bytes: 32 * 2 ** 30,
};

function campaign(
  system: string,
  group: string,
  started: string,
  patch: Partial<MacroRecord> = {},
): MacroRecord {
  return {
    system,
    folder: system.toLowerCase(),
    machine: 'aws-alpha-t3a.xlarge-us-east-1',
    version: '1',
    source: `${system.toLowerCase()}/macro/20261115/campaign_${group}.json`,
    hosted: 'no',
    execution_profile: 'economic_single_vm',
    environment: alphaHost,
    tags: [],
    campaign_id: `${system}-${started}`,
    group,
    preset: 'mini',
    native_only: false,
    commit: 'leaderboard',
    started,
    attempts: Object.fromEntries(
      KNOWN_WORKFLOW_KEYS.map((key) => [key, attempt]),
    ),
    ...patch,
  };
}

/** The five campaigns the site held before run phases existed: three comparison groups of three, one and one. */
const legacy = [
  campaign('IK-DB', 'aaaaaaaaaaaa', '2026-11-15T13:00:00+00:00'),
  campaign('IK-DB-test', 'aaaaaaaaaaaa', '2026-11-15T14:00:00+00:00'),
  campaign('Dolt', 'aaaaaaaaaaaa', '2026-11-15T15:00:00+00:00'),
  campaign('Dolt', 'bbbbbbbbbbbb', '2026-11-10T15:00:00+00:00'),
  campaign('IK-DB', 'cccccccccccc', '2026-11-05T15:00:00+00:00'),
];
const currentAlpha = (system: string, started: string) =>
  campaign(
    system,
    'macro-1.4/alpha/mini/simulation/aws-alpha-t3a.xlarge-us-east-1',
    started,
    {
      phase: 'alpha',
      commit: 'engine',
      engine_commit: 'engine',
    },
  );
const currentProd = (system: string, started: string) =>
  campaign(
    system,
    'macro-1.4/prod/full/simulation/aws-prod-c8i.4xlarge-us-east-1',
    started,
    {
      phase: 'prod',
      preset: 'full',
      machine: 'aws-prod-c8i.4xlarge-us-east-1',
      environment: prodHost,
    },
  );

function bootstrapOf(
  macroCampaigns: readonly MacroRecord[],
  verbs: readonly VerbRecord[] = [],
): Bootstrap {
  return {
    phase: 'alpha',
    macroCampaigns: [...macroCampaigns].sort((a, b) =>
      b.started.localeCompare(a.started),
    ),
    macroExcluded: [],
    macroArchive: [],
    verbs,
    verbsGrid: [],
    verbsExcluded: [],
    dataOps: [],
    dataOpsExcluded: [],
    macroSuite: { scenarios: {} },
  };
}
const shown = (bootstrap: Bootstrap, comparison = '') => {
  const state = initialState(bootstrap);
  return macroSelection(bootstrap, state.host, { ...state.macro, comparison });
};
const systems = (rows: readonly MacroRecord[]) =>
  rows.map((row) => row.system).sort();

describe('the comparison shown on load', () => {
  it('keeps the legacy-only site as it was: the largest comparison', () => {
    const selection = shown(bootstrapOf(legacy));
    expect(selection.comparison).toBe(selection.defaultComparison);
    expect(systems(selection.selected)).toEqual([
      'Dolt',
      'IK-DB',
      'IK-DB-test',
    ]);
    expect(selection.comparisons.map((group) => group.rows.length)).toEqual([
      3, 1, 1,
    ]);
  });

  it('shows a newly published system at once, although its comparison is the smallest', () => {
    const bootstrap = bootstrapOf([
      ...legacy,
      currentAlpha('NewDB', '2026-12-01T10:00:00+00:00'),
    ]);
    const selection = shown(bootstrap);
    expect(systems(selection.selected)).toEqual(['NewDB']);
    expect(selection.selected.every((row) => row.phase === 'alpha')).toBe(true);
    // The runs made before run phases stay one choice away, and no row moves between comparisons.
    expect(selection.comparisons.map((group) => systems(group.rows))).toEqual([
      ['NewDB'],
      ['Dolt', 'IK-DB', 'IK-DB-test'],
      ['Dolt'],
      ['IK-DB'],
    ]);
    const legacyView = shown(bootstrap, selection.comparisons[1]!.group);
    expect(systems(legacyView.selected)).toEqual([
      'Dolt',
      'IK-DB',
      'IK-DB-test',
    ]);
    expect(legacyView.selected.some((row) => row.phase)).toBe(false);
  });

  it('prefers a Prod comparison and its host over Alpha and legacy runs', () => {
    const bootstrap = bootstrapOf([
      ...legacy,
      currentAlpha('NewDB', '2026-12-03T10:00:00+00:00'),
      currentAlpha('OtherDB', '2026-12-04T10:00:00+00:00'),
      currentProd('NewDB', '2026-12-02T10:00:00+00:00'),
    ]);
    // The newest campaign is an Alpha run, so the host list still starts with the Alpha host.
    expect(hostsFor(bootstrap)[0]![0]).toBe(hostKey(legacy[0]!));
    expect(defaultHost(bootstrap)).toBe(
      hostKey(currentProd('NewDB', '2026-12-02T10:00:00+00:00')),
    );
    const selection = shown(bootstrap);
    expect(selection.selected.map((row) => [row.system, row.phase])).toEqual([
      ['NewDB', 'prod'],
    ]);
    // On the Alpha host the current Alpha runs lead and the legacy runs follow.
    const alpha = macroSelection(
      bootstrap,
      hostKey(legacy[0]!),
      initialState(bootstrap).macro,
    );
    expect(systems(alpha.selected)).toEqual(['NewDB', 'OtherDB']);
    expect(alpha.comparisons).toHaveLength(4);
  });

  it('prefers Simulation enabled over Native only within the same phase', () => {
    const prodNative = (system: string, started: string) =>
      campaign(
        system,
        'macro-1.4/prod/full/native-only/aws-prod-c8i.4xlarge-us-east-1',
        started,
        {
          phase: 'prod',
          preset: 'full',
          native_only: true,
          machine: 'aws-prod-c8i.4xlarge-us-east-1',
          environment: prodHost,
        },
      );
    const bootstrap = bootstrapOf([
      currentProd('Chronos', '2026-11-30T04:00:00+00:00'),
      currentProd('Dolt', '2026-11-30T05:00:00+00:00'),
      // Native-only runs later and sorts alphabetically earlier ("native-only" < "simulation").
      prodNative('Chronos', '2026-11-30T06:00:00+00:00'),
      prodNative('Dolt', '2026-11-30T07:00:00+00:00'),
    ]);
    const selection = shown(bootstrap);
    expect(selection.group.nativeOnly).toBe(false);
    expect(selection.comparisons.map((group) => group.group)).toEqual([
      'macro-1.4/prod/full/simulation/aws-prod-c8i.4xlarge-us-east-1:economic_single_vm:false',
      'macro-1.4/prod/full/native-only/aws-prod-c8i.4xlarge-us-east-1:economic_single_vm:true',
    ]);
  });

  it('never ranks an Alpha run with a Prod run on one host', () => {
    const sameHost = { machine: 'shared', environment: prodHost };
    const bootstrap = bootstrapOf([
      { ...currentAlpha('NewDB', '2026-12-03T10:00:00+00:00'), ...sameHost },
      { ...currentAlpha('OtherDB', '2026-12-04T10:00:00+00:00'), ...sameHost },
      { ...currentProd('NewDB', '2026-12-02T10:00:00+00:00'), ...sameHost },
    ]);
    const selection = shown(bootstrap);
    expect(selection.selected.map((row) => row.phase)).toEqual(['prod']);
    expect(
      selection.comparisons.map((group) => group.rows.map((row) => row.phase)),
    ).toEqual([['prod'], ['alpha', 'alpha']]);
  });

  it('opens on the host of a current micro record when no macro campaign is current', () => {
    const verbs: VerbRecord = {
      system: 'NewDB',
      machine: 'aws-prod-c8i.4xlarge-us-east-1',
      source: 'newdb/verbs/20261201/bb_00000001.json',
      version: '1',
      hosted: 'no',
      execution_profile: 'economic_single_vm',
      environment: prodHost,
      phase: 'prod',
      tags: [],
      date: '2026-12-01',
      scale: 1,
      run_id: 'bb_00000001',
      native_only: false,
      verbs: ['branch'],
      axes: null,
      reps: 10,
      warmup: 3,
      engine_commit: 'engine',
      commit: 'engine',
      points: [],
    };
    expect(defaultHost(bootstrapOf(legacy, [verbs]))).toBe(hostKey(verbs));
    expect(defaultHost(bootstrapOf([]))).toBe('');
  });

  it('lets the reader switch to another comparison of the host', () => {
    const bootstrap = bootstrapOf([
      ...legacy,
      currentAlpha('NewDB', '2026-12-01T10:00:00+00:00'),
    ]);
    const start = initialState(bootstrap);
    const legacyGroup = shown(bootstrap).comparisons[1]!.group;
    const next = appReducer(bootstrap)(start, {
      type: 'comparison',
      comparison: legacyGroup,
    });
    expect(
      systems(macroSelection(bootstrap, next.host, next.macro).selected),
    ).toEqual(['Dolt', 'IK-DB', 'IK-DB-test']);
  });

  it('labels each comparison by workload and mode without CI phase prefixes, adding systems and date only when peers collide', () => {
    const selection = shown(
      bootstrapOf([
        ...legacy,
        currentAlpha('NewDB', '2026-12-01T10:00:00+00:00'),
      ]),
    );
    expect(
      selection.comparisons.map((group) =>
        comparisonLabel(group, selection.comparisons),
      ),
    ).toEqual([
      'Reduced workload · Simulation enabled · NewDB · 2026-12-01',
      'Reduced workload · Simulation enabled · Dolt, IK-DB, IK-DB-test · 2026-11-15',
      'Reduced workload · Simulation enabled · Dolt · 2026-11-10',
      'Reduced workload · Simulation enabled · IK-DB · 2026-11-05',
    ]);
    const many = ['E', 'D', 'C', 'B', 'A'].map((name, day) =>
      currentAlpha(name, `2026-12-0${day + 1}T10:00:00+00:00`),
    );
    const singleGroup = shown(bootstrapOf(many)).comparisons;
    expect(comparisonLabel(singleGroup[0]!, singleGroup)).toBe(
      'Reduced workload · Simulation enabled',
    );
    const collidingGroups = shown(
      bootstrapOf([...many, legacy[0]!]),
    ).comparisons;
    expect(comparisonLabel(collidingGroups[0]!, collidingGroups)).toBe(
      'Reduced workload · Simulation enabled · A, B and 3 more · 2026-12-05',
    );
  });
});

it('switches modes only for matching host and workload settings, even when database sets differ', () => {
  const modern = (
    system: string,
    group: string,
    native_only: boolean,
    effective: object,
  ) =>
    campaign(system, group, '2026-11-15', {
      phase: 'prod',
      native_only,
      attempts: { rl_env: { ...attempt, effective: { workload: effective } } },
    });
  const sim = modern('A', 'sim', false, { tasks: 4, steps: 8 });
  const matched = modern('B', 'native', true, { steps: 8, tasks: 4 });
  const different = modern('C', 'other', true, { tasks: 3, steps: 8 });
  expect(
    otherModeComparison(shown(bootstrapOf([sim, different, matched]))),
  ).toBe('native:economic_single_vm:true');
  expect(
    otherModeComparison(shown(bootstrapOf([sim, different]))),
  ).toBeUndefined();
});

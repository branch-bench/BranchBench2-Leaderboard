import type { BrowserContext, Page } from '@playwright/test';
import type {
  Attempt,
  MacroRecord,
  Outcome,
  OutcomeStatus,
  VerbRecord,
  WorkflowKey,
} from './src/features/macrobench/types';

const WORKFLOWS = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
] as const satisfies readonly WorkflowKey[];

const SCENARIOS: Readonly<Record<WorkflowKey, string>> = {
  rl_env: 'S1 Agentic RL environment',
  context_mgmt: 'S2 Agent context management',
  multi_agent: 'S3 Multi-agent collaboration',
  dev_agent: 'S4 Agentic development',
  ops_agent: 'S5 Operations agent',
  data_agent: 'S6 Data agent',
};

const SYSTEMS = [
  {
    folder: 'dolt_mysql',
    system: 'Dolt',
    version: '1.81.2',
    tags: ['Go', 'MySQL protocol', 'Git-style branches'],
  },
  {
    folder: 'dolt',
    system: 'Doltgres',
    version: '0.54.10',
    tags: ['Go', 'Postgres protocol', 'Git-style branches'],
  },
  {
    folder: 'chronos',
    system: 'Chronos',
    version: '0.1.0',
    tags: ['Python', 'Postgres protocol', 'Interval branching'],
  },
  {
    folder: 'matrixone',
    system: 'MatrixOne',
    version: '3.0.0',
    tags: ['Go', 'MySQL protocol', 'Copy-on-write branches'],
  },
  {
    folder: 'seekdb',
    system: 'SeekDB',
    version: '1.0.0',
    tags: ['C++', 'MySQL protocol', 'Copy-on-write branches'],
  },
  {
    folder: 'ik_db',
    system: 'IK-DB',
    version: '0.1.0',
    tags: ['MySQL protocol', 'Git-style branches'],
  },
  {
    folder: 'file_copy',
    system: 'PostgreSQL (FILE_COPY)',
    version: '18.0',
    tags: ['C', 'Postgres protocol', 'Full database copy'],
  },
  {
    folder: 'ik_db_test',
    system: 'IK-DB-test',
    version: '0.1.0',
    tags: ['MySQL protocol', 'Git-style branches'],
  },
] as const;

const WORKFLOW_OPERATIONS = [
  ['BRANCH', 'COMMIT', 'DIFF', 'DELETE'],
  ['BRANCH', 'COMMIT', 'MERGE', 'REVERT', 'REBASE', 'DELETE'],
  ['BRANCH', 'COMMIT', 'MERGE', 'DELETE'],
  ['BRANCH', 'COMMIT', 'REBASE', 'DELETE'],
  ['COMMIT', 'BRANCH', 'DIFF', 'RESET', 'DELETE'],
  ['BRANCH', 'COMMIT', 'RESET', 'REBASE', 'MERGE', 'DELETE'],
] as const;
const WORKFLOW_TIMES = [48, 22, 35, 67, 29, 81] as const;
type FixtureState = OutcomeStatus | 'unsupported';
const EXCEPTIONS: Readonly<Record<string, FixtureState>> = {
  '2:5': 'timed_out',
  '3:1': 'unsupported',
  '4:3': 'failed',
  '5:2': 'incomplete',
  '6:4': 'unsupported',
};

function fixtureAttempt(
  systemIndex: number,
  workflowIndex: number,
  cpus: number,
  elapsed: number,
  state: FixtureState,
): Attempt {
  const measured = state === 'timed_out' ? 300 : Number(elapsed.toFixed(3));
  const setup = Number((1.2 + workflowIndex * 0.45).toFixed(3));
  const status: OutcomeStatus = state === 'unsupported' ? 'incomplete' : state;
  const unsupported =
    state === 'unsupported' ? (workflowIndex === 4 ? 'RESET' : 'REBASE') : null;
  const expected = 128 + workflowIndex * 32;
  const succeeded =
    expected === 0
      ? 0
      : state === 'verified'
        ? expected
        : state === 'incomplete'
          ? expected - 8
          : expected / 2;
  const branchTime = measured * (0.3 + (workflowIndex % 3) * 0.2);
  const dataTime = measured * (1.5 - (workflowIndex % 3) * 0.25);
  const opStatusCounts: Record<
    string,
    { ok: number; failed: number; unsupported: number; ok_seconds: number }
  > = {};
  for (const operation of WORKFLOW_OPERATIONS[workflowIndex] ?? []) {
    opStatusCounts[operation] = {
      ok: 16 + workflowIndex * 4,
      failed: 0,
      unsupported: 0,
      ok_seconds: Number(
        (
          (branchTime * 0.94) /
          (WORKFLOW_OPERATIONS[workflowIndex]?.length ?? 1)
        ).toFixed(6),
      ),
    };
  }
  if (unsupported)
    opStatusCounts[unsupported] = {
      ok: 0,
      failed: 0,
      unsupported: 1,
      ok_seconds: 0,
    };
  for (const [operation, seconds] of [
    ['EXEC', dataTime + branchTime * 0.06],
    ['CONNECT', branchTime * 0.06],
    ['READ', dataTime * 0.7],
    ['UPDATE', dataTime * 0.3],
  ] as const)
    opStatusCounts[operation] = {
      ok: succeeded,
      failed: 0,
      unsupported: 0,
      ok_seconds: Number(seconds.toFixed(6)),
    };
  const reason =
    state === 'unsupported'
      ? `${unsupported} is not supported.`
      : state === 'failed'
        ? 'The workflow invariant did not hold.'
        : state === 'incomplete'
          ? 'Eight required work units were skipped.'
          : state === 'timed_out'
            ? 'The workflow exceeded its 300-second deadline.'
            : null;
  const outcome: Outcome =
    status === 'verified'
      ? {
          status,
          reasons: [],
          elapsed_sec: measured,
          setup_sec: setup,
          completion_sec: measured,
        }
      : {
          status,
          reasons: reason ? [reason] : [],
          elapsed_sec: measured,
          setup_sec: setup,
          completion_sec: null,
        };
  return {
    attempt_id: `bb_${cpus}${systemIndex}${workflowIndex}`.padEnd(11, '0'),
    date: '2026-11-11',
    source: `test-fixtures/${cpus}-${systemIndex}-${WORKFLOWS[workflowIndex]}.json`,
    outcome,
    cleanup: { status: 'verified', detail: 'Removed all workflow branches.' },
    child: {
      exit_code: state === 'timed_out' ? -9 : state === 'failed' ? 1 : 0,
      ended: state === 'timed_out' ? 'killed' : 'exited',
      deadline_sec: 300,
      log_tail:
        reason ??
        `Completed ${expected} work units. Passed all three correctness checks.`,
    },
    evidence: {
      status: unsupported ? `unsupported:${unsupported}` : 'completed',
      seed: 42,
      timed_out: state === 'timed_out',
      elapsed_sec: measured,
      work: {
        expected,
        succeeded,
        failed: state === 'failed' ? 1 : 0,
        skipped: state === 'incomplete' ? 8 : 0,
      },
      worker_errors: [],
      failed_verbs: { unexpected: {}, expected: {} },
      unsupported_ops: unsupported ? [unsupported] : [],
      op_status_counts: opStatusCounts,
      invariants: {
        enabled: true,
        checked: 3,
        passed: state === 'failed' ? 2 : 3,
        failed: state === 'failed' ? 1 : 0,
        not_applicable: 0,
        results: [
          'Branch isolation',
          'Expected database state',
          'Workflow invariant',
        ].map((name, index) => ({
          name,
          passed: !(state === 'failed' && index === 2),
          detail:
            state === 'failed' && index === 2
              ? 'Expected state differs.'
              : 'Expected state matches.',
        })),
      },
      worker_time: {
        branch_sec: Number(branchTime.toFixed(3)),
        data_sec: Number(dataTime.toFixed(3)),
        total_sec: Number((branchTime + dataTime).toFixed(3)),
        spine_sec: Number((measured * 0.2).toFixed(3)),
      },
    },
  };
}

function fixtureCampaign(cpus: number, systemIndex: number): MacroRecord {
  const system = SYSTEMS[systemIndex];
  if (!system) throw new Error(`Unknown fixture system ${systemIndex}`);
  const speed = cpus === 8 ? 1 : 0.72;
  const attempts = Object.fromEntries(
    WORKFLOWS.map((workflow, workflowIndex) => {
      const elapsed =
        (WORKFLOW_TIMES[workflowIndex] ?? 0) *
        speed *
        (0.8 + ((systemIndex * 5 + workflowIndex * 3) % 11) * 0.13);
      return [
        workflow,
        fixtureAttempt(
          systemIndex,
          workflowIndex,
          cpus,
          elapsed,
          EXCEPTIONS[`${systemIndex}:${workflowIndex}`] ?? 'verified',
        ),
      ];
    }),
  ) as MacroRecord['attempts'];
  return {
    system: system.system,
    folder: system.folder,
    machine: `test-m7a-${cpus}`,
    source: `test-fixtures/${system.folder}-${cpus}-campaign.json`,
    version: system.version,
    hosted: 'no',
    tags: system.tags,
    environment: {
      cpu: 'AMD EPYC',
      cpus,
      memory_bytes: cpus * 4 * 2 ** 30,
    },
    execution_profile: 'local_single_host',
    date: '2026-11-11',
    campaign_id: `fixture-${system.folder}-${cpus}`,
    group: `fixture-host-${cpus}`,
    preset: 'full',
    native_only: false,
    commit: '2'.repeat(40),
    started: '2026-11-11T12:00:00+00:00',
    finished: '2026-11-11T12:30:00+00:00',
    attempts,
  };
}

export interface MacroFixture {
  readonly macroSuite: {
    readonly suite: string;
    readonly scenarios: Readonly<Record<string, string>>;
  };
  readonly macroCampaigns: readonly MacroRecord[];
  readonly macroExcluded: readonly unknown[];
}

export const macroFixture: MacroFixture = {
  macroSuite: { suite: 'macro-1', scenarios: SCENARIOS },
  macroCampaigns: [8, 16].flatMap((cpus) =>
    SYSTEMS.map((_, systemIndex) => fixtureCampaign(cpus, systemIndex)),
  ),
  macroExcluded: [],
};

const timedRuns = Array.from({ length: 10 }, (_, index) => ({
  status: 'OK',
  latency: 0.008 + index / 1000,
  storage_delta: 4096,
}));

function verbRecord(
  cpus: number,
  system: string,
  source: string,
  patch: Partial<VerbRecord> = {},
): VerbRecord {
  return {
    system,
    machine: `test-m7a-${cpus}`,
    source,
    version: '1.0',
    hosted: 'no',
    tags: ['branching'],
    environment: {
      cpu: 'AMD EPYC',
      cpus,
      memory_bytes: cpus * 4 * 2 ** 30,
    },
    execution_profile: 'local_single_host',
    run_id: `bb_${cpus}${source.replace(/[^a-f0-9]/g, '')}`
      .padEnd(11, '0')
      .slice(0, 11),
    date: '2026-11-25',
    started: '2026-11-25T10:00:00+00:00',
    scale: 1,
    native_only: false,
    verbs: [
      'branch',
      'commit',
      'reset',
      'diff',
      'merge',
      'rebase',
      'revert',
      'delete',
    ],
    axes: null,
    reps: 10,
    warmup: 3,
    engine_commit: '1'.repeat(40),
    commit: '2'.repeat(40),
    points: [],
    ...patch,
  };
}

function hostVerbRecords(cpus: number): readonly VerbRecord[] {
  return [
    verbRecord(cpus, 'Dolt', `test-fixtures/dolt-w1-${cpus}.json`, {
      points: [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.0125 },
          storage: { n: 10, p50: 4096 },
          reps: timedRuns,
        },
        {
          id: 'branch:age=0',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.014 },
          storage: { n: 10, p50: 0 },
          reps: timedRuns,
        },
        {
          id: 'branch:live=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.016 },
          storage: { n: 10, p50: 8192 },
          reps: timedRuns,
        },
        {
          id: 'merge:rows=100',
          verb: 'merge',
          status: 'unsupported',
          unsupported: 'merge is unsupported by this implementation',
        },
      ],
    }),
    verbRecord(cpus, 'Dolt', `test-fixtures/dolt-w2-${cpus}.json`, {
      run_id: `bb_${cpus}0000002`,
      scale: 2,
      started: '2026-11-25T10:05:00+00:00',
      points: [
        {
          id: 'branch:scale=2',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.018 },
          storage: { n: 10, p50: 4096 },
          reps: timedRuns,
        },
      ],
    }),
    verbRecord(cpus, 'Doltgres', `test-fixtures/doltgres-w1-${cpus}.json`, {
      run_id: `bb_${cpus}0000003`,
      points: [
        {
          id: 'branch:scale=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.025 },
          storage: { n: 10, p50: 12288 },
          reps: timedRuns,
        },
        {
          id: 'branch:age=0',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.027 },
          storage: { n: 10, p50: 8192 },
          reps: timedRuns,
        },
        {
          id: 'branch:live=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.029 },
          storage: { n: 10, p50: 8192 },
          reps: timedRuns,
        },
      ],
    }),
    verbRecord(cpus, 'Dolt', `test-fixtures/dolt-native-${cpus}.json`, {
      run_id: `bb_${cpus}0000004`,
      native_only: true,
      points: [
        {
          id: 'branch:live=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.011 },
          storage: { n: 10, p50: 4096 },
          reps: timedRuns,
        },
      ],
    }),
  ];
}

export const verbFixture = [
  ...hostVerbRecords(8),
  ...hostVerbRecords(16),
  verbRecord(8, 'Three-run DB', 'test-fixtures/three-run.json', {
    run_id: 'bb_00000005',
    reps: 3,
    points: [
      {
        id: 'branch:live=1',
        verb: 'branch',
        status: 'ok',
        latency: { n: 3, p50: 9 },
      },
    ],
  }),
] as const;

const declarations = (fixture: MacroFixture) =>
  Object.entries(fixture)
    .map(([name, value]) => `const ${name} = ${JSON.stringify(value)};`)
    .join('\n');

export async function installMacroFixture(
  page: Page | BrowserContext,
  fixture: MacroFixture = macroFixture,
) {
  await page.route('**/macro-data.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: declarations(fixture),
    }),
  );
}

export async function replaceMacroFixture(page: Page, fixture: MacroFixture) {
  await page.unroute('**/macro-data.js*');
  await installMacroFixture(page, fixture);
}

export async function installVerbFixture(page: Page | BrowserContext) {
  await page.route('**/data.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: `${await response.text()}\nverbs.push(...${JSON.stringify(verbFixture)});`,
    });
  });
}

export async function installBenchmarkFixtures(page: Page | BrowserContext) {
  await installVerbFixture(page);
  await installMacroFixture(page);
}

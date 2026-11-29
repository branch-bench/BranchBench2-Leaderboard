import type { BrowserContext, Page } from '@playwright/test';
import type {
  ArchiveRun,
  Attempt,
  MacroRecord,
  Outcome,
  OutcomeStatus,
  VerbRecord,
  WorkflowKey,
} from './src/features/macrobench/types';
import type {
  DataOpsPoint,
  DataOpsRecord,
} from './src/features/microbench/dataops-model';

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
      status: unsupported
        ? `unsupported:${unsupported}`
        : state === 'incomplete'
          ? 'incomplete'
          : 'completed',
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
  readonly macroArchive: readonly ArchiveRun[];
}

/** One imported engine run: an older engine's summary, with counts and invariants and nothing else. */
const archiveRun = (
  backend: string,
  system: string,
  scenario: WorkflowKey,
  elapsed: number,
  failedChecks = 0,
): ArchiveRun => ({
  archive: 'macro_20261110',
  source: `archive/macro/macro_20261110/${backend}/macro_${scenario}_${backend}_e2e_stats.json`,
  backend: backend.toUpperCase(),
  folder: backend,
  system,
  scenario,
  elapsed_sec: elapsed,
  evidence: {
    run_id: `macro_${scenario}_${backend}`,
    backend: backend.toUpperCase(),
    scenario,
    status: 'completed',
    elapsed_sec: elapsed,
    timed_out: false,
    native_only: false,
    setup: { setup_sec: 33.5, schema_failed: [], seed_commit: 'OK' },
    unsupported_ops: [],
    op_status_counts: {
      BRANCH: { ok: 8, unsupported: 0, failed: 0 },
      RESET: { ok: 1, unsupported: 0, failed: 0 },
      EXEC: { ok: 400, unsupported: 0, failed: 7 },
    },
    invariants: {
      enabled: true,
      checked: 10,
      passed: 10 - failedChecks,
      failed: failedChecks,
      not_applicable: 0,
      results: Array.from({ length: 10 }, (_, index) => ({
        name: `S5.${index + 1}`,
        passed: index >= failedChecks,
      })),
    },
  },
  unverified: [
    'the run did not go through the leaderboard runner: its hardware, database version, engine revision and cleanup verdict are not recorded',
    'logical work counters are missing, negative or expect no work',
  ],
});

export const macroFixture: MacroFixture = {
  macroSuite: { suite: 'macro-1', scenarios: SCENARIOS },
  macroCampaigns: [8, 16].flatMap((cpus) =>
    SYSTEMS.map((_, systemIndex) => fixtureCampaign(cpus, systemIndex)),
  ),
  macroExcluded: [],
  macroArchive: [],
};

export const macroArchiveFixture = [
  archiveRun('dolt_mysql', 'Dolt', 'ops_agent', 550.25),
  archiveRun('dolt_mysql', 'Dolt', 'rl_env', 730.5),
  archiveRun('dolt', 'Doltgres', 'ops_agent', 310.25),
  archiveRun('neon', 'Neon', 'ops_agent', 108.125, 2),
];

const timedRuns = Array.from({ length: 10 }, (_, index) => ({
  status: 'OK',
  latency: 0.008 + index / 1000,
  storage_delta: 4096,
}));

const skewedRuns = Array.from({ length: 10 }, (_, index) => ({
  status: 'OK',
  latency: index < 9 ? 0.01 : 0.11,
}));

const batchRuns = Array.from({ length: 10 }, () => ({
  status: 'OK',
  latency: 0.12,
  storage_delta: -8192,
  per_delete: [0.05, 0.06, 0.07, 0.08, 0.09, 0.1, 0.11, 0.12],
}));

type FixtureVerbRecord = VerbRecord & {
  readonly storage_scope?: 'database' | 'server' | 'project' | null;
};

function verbRecord(
  cpus: number,
  system: string,
  source: string,
  patch: Partial<FixtureVerbRecord> = {},
): FixtureVerbRecord {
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
    setup_storage_bytes: 67_108_864,
    storage_scope: 'database',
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
          id: 'branch:age=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.5 },
          storage: { n: 10, p50: 16384 },
          reps: Array.from({ length: 10 }, () => ({
            status: 'OK',
            latency: 0.5,
            storage_delta: 16384,
          })),
        },
        {
          id: 'branch:live=1',
          verb: 'branch',
          status: 'ok',
          latency: { n: 10, p50: 0.016 },
          storage: { n: 10, p50: 8192 },
          reps: timedRuns,
        },
        // Leftover partial reps/latency on an unsupported point must never produce numeric timing or heat color.
        {
          id: 'merge:rows=100',
          verb: 'merge',
          status: 'unsupported',
          unsupported: 'merge is unsupported by this implementation',
          latency: { n: 2, p50: 0.004 },
          storage: { n: 2, p50: 4096 },
          reps: [
            { status: 'OK', latency: 0.004, storage_delta: 4096 },
            { status: 'OK', latency: 0.005, storage_delta: 4096 },
          ],
        },
        {
          id: 'rebase:commits=128',
          verb: 'rebase',
          status: 'timed_out',
          errors: ['Rebase exceeded its 120-second deadline.'],
        },
        // Nine fast runs and one slow run: the median stays at 10 ms and the mean is 20 ms.
        {
          id: 'commit:rows=1',
          verb: 'commit',
          status: 'ok',
          failed: 0,
          latency: { n: 10, p50: 0.01 },
          reps: skewedRuns,
        },
        // Eight branches deleted at once: one batch is one latency sample.
        {
          id: 'delete:parallel=8',
          verb: 'delete',
          status: 'ok',
          failed: 0,
          latency: { n: 10, p50: 0.12 },
          storage: { n: 10, p50: -8192 },
          reps: batchRuns,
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
  // A summary without individual latencies: a median, no mean, and no curve.
  verbRecord(8, 'Three-run DB', 'test-fixtures/three-run.json', {
    run_id: 'bb_00000005',
    reps: 3,
    setup_storage_bytes: 0,
    storage_scope: null,
    points: [
      {
        id: 'branch:live=1',
        verb: 'branch',
        status: 'ok',
        latency: { n: 3, p50: 9 },
      },
    ],
  }),
  verbRecord(8, 'Nine-run DB', 'test-fixtures/nine-run.json', {
    run_id: 'bb_00000006',
    reps: 9,
    setup_storage_bytes: 0,
    storage_scope: null,
    points: [
      {
        id: 'branch:live=1',
        verb: 'branch',
        status: 'ok',
        latency: { n: 9, p50: 0.012 },
        reps: timedRuns.slice(0, 9),
      },
    ],
  }),
] as const;

const dataPoint = (
  operation: string,
  clients: number,
  samples: readonly number[],
  patch: Partial<DataOpsPoint> = {},
): DataOpsPoint => {
  const ordered = [...samples].sort((a, b) => a - b),
    summed = samples.reduce((sum, sample) => sum + sample, 0),
    interval = summed / clients + 0.01;
  return {
    id: `${operation}:clients=${clients}`,
    operation,
    clients,
    range_size: operation.startsWith('range') ? 100 : null,
    intended: samples.length,
    successful: samples.length,
    failed: 0,
    interval_sec: interval,
    throughput_ops_per_sec: samples.length / interval,
    latency: {
      n: samples.length,
      mean: summed / samples.length,
      p50: ordered[Math.floor(ordered.length / 2)],
      p10: ordered[0],
      p90: ordered[ordered.length - 1],
      min: ordered[0],
      max: ordered[ordered.length - 1],
    },
    samples_sec: samples,
    summed_latency_sec: summed,
    storage: null,
    ...patch,
  };
};

const callSamples = (count: number) =>
  Array.from({ length: count }, (_, index) => 0.002 + (index % 50) / 100000);

/** Sample counts on both sides of the distribution cutoff, measured-zero and missing storage, and failed calls. */
export const dataOpsFixture: readonly DataOpsRecord[] = [
  {
    system: 'Dolt',
    machine: 'test-m7a-8',
    source: 'test-fixtures/dolt-dataops-8.json',
    version: '1.0',
    hosted: 'no',
    tags: ['branching'],
    environment: { cpu: 'AMD EPYC', cpus: 8, memory_bytes: 32 * 2 ** 30 },
    execution_profile: 'local_single_host',
    run_id: 'bb_d0000001',
    date: '2026-11-25',
    started: '2026-11-25T11:00:00+00:00',
    commit: '2'.repeat(40),
    engine_commit: '1'.repeat(40),
    workload: {
      dataset: 'db_setup/ch_benchmark_seed.sql',
      table: 'item',
      operations: ['point_read', 'range_read', 'point_update', 'range_update'],
      clients: [1, 4],
      range_size: 100,
      calls_per_client: 101,
      warmup_calls_per_client: 20,
    },
    points: [
      dataPoint('point_read', 1, callSamples(100), {
        storage: { scope: 'database', n: 100, p50: 0, min: 0, max: 0 },
      }),
      dataPoint('point_read', 4, callSamples(404)),
      dataPoint('range_read', 1, callSamples(101), {
        storage: { scope: 'database', n: 101, p50: 0, min: 0, max: 4096 },
      }),
      dataPoint('range_read', 4, callSamples(400), {
        intended: 404,
        failed: 4,
      }),
      dataPoint('point_update', 1, [...callSamples(100), 0.202], {
        storage: { scope: 'database', n: 101, p50: 4096, min: 0, max: 8192 },
      }),
      dataPoint('point_update', 4, callSamples(404)),
      dataPoint('range_update', 1, callSamples(101)),
      dataPoint('range_update', 4, callSamples(404)),
    ],
  },
  // Another workload in its own column, with 101 identical samples.
  {
    system: 'Doltgres',
    machine: 'test-m7a-8',
    source: 'test-fixtures/doltgres-dataops-8.json',
    version: '1.0',
    hosted: 'no',
    tags: ['branching'],
    environment: { cpu: 'AMD EPYC', cpus: 8, memory_bytes: 32 * 2 ** 30 },
    execution_profile: 'local_single_host',
    run_id: 'bb_d0000002',
    date: '2026-11-25',
    started: '2026-11-25T11:30:00+00:00',
    commit: '2'.repeat(40),
    engine_commit: '1'.repeat(40),
    workload: {
      dataset: 'db_setup/ch_benchmark_seed.sql',
      table: 'item',
      operations: ['point_read', 'range_read', 'range_update'],
      clients: [1, 4],
      range_size: 10,
      calls_per_client: 50,
      warmup_calls_per_client: 5,
    },
    points: [
      dataPoint(
        'point_read',
        1,
        Array.from({ length: 101 }, () => 0.003),
      ),
      dataPoint(
        'range_read',
        1,
        Array.from({ length: 50 }, () => 0.001),
        { range_size: 10 },
      ),
      {
        id: 'range_update:clients=4',
        operation: 'range_update',
        clients: 4,
        range_size: 10,
        intended: 200,
        successful: 0,
        failed: 200,
        interval_sec: null,
        throughput_ops_per_sec: null,
        latency: null,
        samples_sec: [],
        storage: null,
      },
    ],
  },
];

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
  await page.route('**/macro-data.js*', (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: declarations({
        ...macroFixture,
        macroCampaigns: [],
        macroExcluded: [],
        macroArchive: [],
      }),
    }),
  );
  await page.route('**/data.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: `${await response.text()}\nverbs.splice(0, verbs.length, ...${JSON.stringify(verbFixture)});\ndataOps.splice(0, dataOps.length, ...${JSON.stringify(dataOpsFixture)});`,
    });
  });
}

/** Supplies the data-operation records alone, for a page that otherwise shows the checkout's own data.js. */
export async function installDataOpsFixture(page: Page | BrowserContext) {
  await page.route('**/data.js*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      body: `${await response.text()}\ndataOps.splice(0, dataOps.length, ...${JSON.stringify(dataOpsFixture)});`,
    });
  });
}

export async function installBenchmarkFixtures(page: Page | BrowserContext) {
  await installVerbFixture(page);
  await installMacroFixture(page);
}

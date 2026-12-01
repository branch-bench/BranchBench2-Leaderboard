import {
  KNOWN_WORKFLOW_KEYS,
  type KnownWorkflowKey,
} from '../../domain/workflows';
import { BRANCH_DIAGRAMS, SUMMARY_DIAGRAMS } from './branch-diagrams';
import type { BranchSpec, WorkflowKey } from './types';

export type Scenarios = Readonly<Record<string, string>>;

export interface WorkflowDefinition {
  readonly name: string;
  /** The column head, broken into the lines a timetable prints. */
  readonly head: readonly string[];
  readonly caption: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly settings: readonly (readonly [string, string])[];
  readonly terms: readonly (readonly [string, string])[];
  readonly story: string;
  readonly ops: readonly string[];
  readonly alt: string;
  readonly summaryDiagram: BranchSpec | null;
  readonly diagram: BranchSpec | null;
}

export const DRIVER_TERMS: readonly (readonly [string, string])[] = [
  [
    'Agent workers',
    'A run first seeds the database, starts the scenario’s background data load, and then executes the scenario’s work using a thread pool of agent workers. Each worker has its own backend connection and random seed for reproducibility.',
  ],
  [
    'exec()',
    'A data operation exec(O, S) that executes an ordered list O of queries, transactions, data mutations, or schema changes against state references S (one branch for branch-local work, or multiple branches for cross-branch queries).',
  ],
  [
    'Data scale',
    'The data scale W (number of TPC-C warehouses; default W = 1) sets how large the database is. S2 and S3 use scenario-specific schemas without W.',
  ],
  [
    'Branch intensity',
    'The branch intensity multiplier (default 1) sets how many branch operations the scenario issues.',
  ],
  [
    'Data intensity',
    'The data intensity multiplier (default 1) sets how much SQL runs on each branch.',
  ],
  [
    'spine',
    'The main branch serving concurrent background production or analytical load.',
  ],
  [
    'Invariant checks',
    'Post-operation assertions checking that branch rows and schemas match expected state.',
  ],
  [
    'GC',
    'Garbage collection reclaiming unreferenced storage after branches are deleted.',
  ],
];

const WORKFLOWS: Readonly<Record<KnownWorkflowKey, WorkflowDefinition>> = {
  rl_env: {
    name: 'Agentic RL environment',
    head: ['Agentic RL', 'environment'],
    caption:
      'This scenario stresses bursty branch creation and deletion, and isolation across large numbers of related branches.',
    summary:
      'It generates T tasks, each in a separate branch, and initializes the branch with injected errors. The task’s branches are then deleted.',
    steps: [
      'It generates T tasks, each in a separate branch, and initializes the branch with injected errors.',
      'The agent in each branch executes tree-based exploration to generate G rollouts, each with a total of S steps from root t_i to the leaf.',
      'Each task then computes diffs between its G leaves and the initial state t_i, and performs a cross-branch query across all G leaves within its group to compute GRPO rewards.',
      'The task’s branches are then deleted.',
    ],
    settings: [
      ['Agent workers', '16'],
      ['Branch work', '16 tasks × 16 rollouts (one branch each)'],
      [
        'Data work',
        'Per rollout: 30 exec() steps; per step: 4 reads + 4 writes + 10% probability of schema change',
      ],
    ],
    terms: [
      ['T', 'tasks (one error-seeded branch each)'],
      ['t_i', 'initial root state of task i (t_1 … t_T)'],
      ['G', 'rollouts explored per task'],
      ['S', 'exec() steps from root t_i to each rollout leaf'],
      [
        'GRPO',
        'Group Relative Policy Optimization reward query across G leaves',
      ],
    ],
    ops: ['branch', 'commit', 'diff', 'delete'],
    alt: 'It generates T tasks, each in a separate branch, and initializes the branch with injected errors. The agent in each branch executes tree-based exploration to generate G rollouts of S steps from roots t_1 through t_T. Each task computes diffs between its G leaves and the initial state t_i, and deletes the task’s branches after scoring.',
    story:
      'The retailer trains an operations agent using Group Relative Policy Optimization (GRPO) to repair database errors (e.g., inconsistent inventory).',
    summaryDiagram: SUMMARY_DIAGRAMS.rl_env,
    diagram: BRANCH_DIAGRAMS.rl_env,
  },
  context_mgmt: {
    name: 'Agent context management',
    head: ['Agent context', 'management'],
    caption:
      'This scenario stresses history manipulation and branch retention with modest data volumes.',
    summary:
      'The agent commits each branch and compares them to tentatively select B, and fast-forwards (ff) into main. If later evaluations suggest it was a poor strategy, the agent reverts B and rebases the later interactions onto branch A.',
    steps: [
      'At the start of compaction, the agent forks N branches (e.g., A, B, and C) to try alternative strategies.',
      'The agent commits each branch and compares them to tentatively select B, and fast-forwards (ff) into main.',
      'If later evaluations suggest it was a poor strategy, the agent reverts B and rebases the later interactions onto branch A.',
    ],
    settings: [
      ['Agent workers', '3'],
      [
        'Branch work',
        '8 compaction cycles × 3 candidate branches; 1 × (merge, revert, rebase)',
      ],
      [
        'Data work',
        'Per cycle: 100 exec() on spine (1 write + 1 read each), 50% probability of index/view creation on a candidate branch',
      ],
    ],
    terms: [
      ['N', 'candidate branches forked per compaction cycle (A, B, and C)'],
      ['ff', 'fast-forward merge of the selected branch into main'],
    ],
    ops: ['branch', 'commit', 'merge', 'rebase', 'revert', 'delete'],
    alt: 'At the start of compaction, the agent forks N branches (A, B, and C) to try alternative strategies. The agent commits each branch, tentatively selects B, and fast-forwards (ff) into main. The agent reverts B and rebases the later interactions onto branch A, deleting C past the retention period.',
    story:
      'For long-running agents, they periodically run compaction when the context exceeds the finite context-window.',
    summaryDiagram: SUMMARY_DIAGRAMS.context_mgmt,
    diagram: BRANCH_DIAGRAMS.context_mgmt,
  },
  multi_agent: {
    name: 'Multi-agent collaboration',
    head: ['Multi-agent', 'collaboration'],
    caption:
      'This scenario stresses frequent merge conflicts and history access for conflict resolution.',
    summary:
      'Agents merge into main individually. To reconcile conflicts, each agent reviews the conflicting histories and chooses a resolution strategy. Agent branches are deleted post-merge.',
    steps: [
      'Over R rounds, N agents branch from a common checkpoint and perform small batches of reads and writes, with row updates overlapping on K keys, and wait for all agents to merge with main.',
      'The main branch runs concurrent reads, creates commits, and updates at rate λ.',
      'Agents merge into main individually.',
      'To reconcile conflicts, each agent reviews the conflicting histories and chooses a resolution strategy.',
      'Agent branches are deleted post-merge.',
    ],
    settings: [
      ['Agent workers', '16'],
      ['Branch work', '4 rounds × 128 agent branches (1 merge each)'],
      [
        'Data work',
        'Per round: 1 exec() on each agent branch (5 writes + 3 reads, 30% of edits on shared keys), 200 spine exec() (1 write each)',
      ],
    ],
    terms: [
      ['N', 'concurrent agents per round'],
      ['R', 'collaboration rounds'],
      ['K', 'shared keys with overlapping row updates'],
      ['λ', 'concurrent update rate on main'],
    ],
    ops: ['branch', 'commit', 'merge', 'delete'],
    alt: 'Over R rounds, N agents branch from a common checkpoint and perform small batches of reads and writes overlapping on K keys while main updates at rate λ. Agents merge into main individually, resolve conflicts, and delete their branches after merge.',
    story:
      'Motivated by multi-agent systems like Beads and Gastown, N agents manage tasks, assignments, and other shared state.',
    summaryDiagram: SUMMARY_DIAGRAMS.multi_agent,
    diagram: BRANCH_DIAGRAMS.multi_agent,
  },
  dev_agent: {
    name: 'Agentic development',
    head: ['Agentic', 'development'],
    caption:
      'This scenario stresses long-lived branches, schema edits, and rebase under divergence.',
    summary:
      'Each branch makes many schema and data changes during development, periodically rebases to main, then enters a quieter review phase with occasional modifications. After review, code changes and schema migrations are deployed to production, and development branches are deleted.',
    steps: [
      'Agents create N feature branches, with M concurrent at a time.',
      'Each branch makes many schema and data changes during development, periodically rebases to main, then enters a quieter review phase with occasional modifications.',
      'The main branch is constantly under heavy production traffic, which may result in a rebase conflict for the dev branch.',
      'After review, code changes and schema migrations are deployed to production, and development branches are deleted.',
    ],
    settings: [
      ['Agent workers', '4'],
      ['Branch work', '24 dev branches (2 rebases each)'],
      [
        'Data work',
        'Per dev branch: 30 dev exec() (1 with 4 DDL, 29 with 5 writes and 1 read); 150 review steps, each with a 10% chance of an exec() (1 write + 1 read) or a 0.5 s sleep. Spine: one commit every 200 txns',
      ],
      ['Spine workers', '8'],
    ],
    terms: [
      ['N', 'total feature branches'],
      ['M', 'maximum concurrent feature branches'],
    ],
    ops: ['branch', 'commit', 'rebase', 'delete'],
    alt: 'Agents create N feature branches with M concurrent. Each branch makes many schema and data changes during development, periodically rebases to main under heavy production traffic, then enters a quieter review phase before development branches are deleted.',
    story:
      'The main branch is constantly under heavy production traffic, which may result in a rebase conflict for the dev branch.',
    summaryDiagram: SUMMARY_DIAGRAMS.dev_agent,
    diagram: BRANCH_DIAGRAMS.dev_agent,
  },
  ops_agent: {
    name: 'Operations agent',
    head: ['Operations', 'agent'],
    caption:
      'This scenario stresses historical access and point-in-time recovery under production load.',
    summary:
      'It creates B investigation branches from historical commits within the most recent W_h commits. Each branch runs diagnostic queries and calls diff() to compare its historical state with the current head. After finding a valid recovery point, the agent hard-resets main to that commit and deletes the branches.',
    steps: [
      'The workload generates a dense history of H main commits and places a corrupting deployment F commits before the head.',
      'An operations agent investigates when corruption began and identifies a recovery point.',
      'It creates B investigation branches from historical commits within the most recent W_h commits. Each branch runs diagnostic queries and calls diff() to compare its historical state with the current head.',
      'After finding a valid recovery point, the agent hard-resets main to that commit and deletes the branches.',
    ],
    settings: [
      ['Agent workers', '4'],
      [
        'Branch work',
        '8 investigation branches (1 diff + 1 commit on each); 1 reset',
      ],
      [
        'Data work',
        'Per branch: 1 exec() (10 reads and 10 writes). Spine: a commit every 20 TPC-C txns, 500 commits + 1 injected schema corruption 40 commits before HEAD per incident.',
      ],
      ['Spine workers', '8'],
    ],
    terms: [
      ['H', 'commits generated on main'],
      ['F', 'commits before head where corruption was injected'],
      ['B', 'investigation branches created'],
      ['W_h', 'recent commit window searched on main'],
    ],
    ops: ['branch', 'commit', 'diff', 'reset', 'delete'],
    alt: 'The workload generates a dense history of H main commits and places a corrupting deployment F commits before the head. It creates B investigation branches from historical commits within the most recent W_h commits, runs diff() against the current head, hard-resets main, and deletes the branches.',
    story:
      'An operations agent investigates when corruption began and identifies a recovery point.',
    summaryDiagram: SUMMARY_DIAGRAMS.ops_agent,
    diagram: BRANCH_DIAGRAMS.ops_agent,
  },
  data_agent: {
    name: 'Data agent',
    head: ['Data agent'],
    caption:
      'This scenario stresses storage amplification, rebase and merge into an evolving warehouse, and reclamation.',
    summary:
      'Completed batches are rebased onto the latest warehouse state, conflicts are resolved, and the batches are merged. Their branches are then deleted.',
    steps: [
      'Each batch branches from the latest commit on main, updates base and derived tables over S execution steps, periodically commits completed updates, and reads data for verification.',
      'Every ingestion pipeline may fail T validations, then resume after resetting to an earlier commit.',
      'Completed batches are rebased onto the latest warehouse state, conflicts are resolved, and the batches are merged.',
      'Their branches are then deleted.',
    ],
    settings: [
      ['Agent workers', '8'],
      ['Branch work', '32 batch branches (1 reset, 1 rebase, 1 merge each)'],
      [
        'Data work',
        'Per batch: 10 exec() steps (1500 writes + 500 reads each). Spine: CH-benCHmark load at analytical fraction 80%',
      ],
      ['Spine workers', '4'],
    ],
    terms: [
      ['B', 'ingestion batches'],
      ['M', 'order rows per batch'],
      ['C', 'maximum concurrent batch branches'],
      ['S', 'exec() steps per batch'],
      ['T', 'failed validations before reset and resume'],
    ],
    ops: ['branch', 'commit', 'merge', 'rebase', 'reset', 'delete'],
    alt: 'Data pipeline agents ingest B batches of M order rows with up to C concurrent batches over S execution steps. Pipelines may fail T validations, reset to an earlier commit, rebase onto main, resolve conflicts, merge, and delete their branches after merge.',
    story:
      'Data pipeline agents ingest B batches of M order rows each, with up to C concurrent batches, while analysts run heavy analytical queries on the main branch of the retailer’s warehouse.',
    summaryDiagram: SUMMARY_DIAGRAMS.data_agent,
    diagram: BRANCH_DIAGRAMS.data_agent,
  },
};

/** Canonical scenario titles. A published suite may add scenarios, which keep their published titles. */
export const SCENARIOS: Readonly<Record<KnownWorkflowKey, string>> = {
  rl_env: 'S1 Agentic RL environment',
  context_mgmt: 'S2 Agent context management',
  multi_agent: 'S3 Multi-agent collaboration',
  dev_agent: 'S4 Agentic development',
  ops_agent: 'S5 Operations agent',
  data_agent: 'S6 Data agent',
};

/** The published suite's workflows in their published order, or the six canonical workflows when the suite names none. */
export const workflowKeys = (scenarios: Scenarios): readonly WorkflowKey[] =>
  Object.keys(scenarios).length ? Object.keys(scenarios) : KNOWN_WORKFLOW_KEYS;

/** A known workflow's definition, or a bare one named after its published scenario. Nothing is invented for new scenarios. */
export const workflow = (
  key: WorkflowKey,
  scenarios: Scenarios = {},
): WorkflowDefinition =>
  Object.hasOwn(WORKFLOWS, key)
    ? WORKFLOWS[key as KnownWorkflowKey]
    : {
        name: scenarios[key] ?? key,
        head: [scenarios[key] ?? key],
        caption: '',
        summary: '',
        steps: [],
        settings: [],
        terms: [],
        story: '',
        ops: [],
        alt: '',
        summaryDiagram: null,
        diagram: null,
      };

/** The scenario title, such as "S1 Agentic RL environment". */
export const scenarioName = (key: WorkflowKey, scenarios: Scenarios) =>
  Object.hasOwn(SCENARIOS, key)
    ? SCENARIOS[key as KnownWorkflowKey]
    : (scenarios[key] ?? key);

/** The scenario number, such as "S1". */
export const scenarioId = (key: WorkflowKey, scenarios: Scenarios) =>
  scenarioName(key, scenarios).split(' ')[0];

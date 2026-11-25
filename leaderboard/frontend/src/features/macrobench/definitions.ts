import {
  KNOWN_WORKFLOW_KEYS,
  type KnownWorkflowKey,
} from '../../domain/workflows';
import type { BranchSpec, WorkflowKey } from './types';

export type Scenarios = Readonly<Record<string, string>>;

export interface WorkflowDefinition {
  readonly name: string;
  /** The column head, broken into the lines a timetable prints. */
  readonly head: readonly string[];
  readonly caption: string;
  readonly steps: readonly string[];
  readonly story: string;
  readonly ops: readonly string[];
  readonly alt: string;
  readonly diagram: BranchSpec | null;
}

const WORKFLOWS: Readonly<Record<KnownWorkflowKey, WorkflowDefinition>> = {
  rl_env: {
    name: 'Agentic RL environment',
    head: ['Agentic RL', 'environment'],
    caption:
      'Try several repair paths from a faulty task state, compare their results, then discard the branches.',
    steps: [
      'Branch from a seeded commit and commit the injected fault.',
      'Create repair branches A and B from the fault commit.',
      'Compare each repair tip with the fault commit.',
      'Delete the task and repair branches without merging.',
    ],
    ops: [
      'branch from a recorded commit',
      'commit checkpoints',
      'cross-branch read (data operation)',
      'diff',
      'delete',
    ],
    alt: 'main keeps only its seeded commits; a task branch leaves the current main commit and commits the injected fault; repair paths A and B each branch from that same task commit in turn, a representative example since later rollouts may fork recorded history of earlier rollouts, and commit checkpoints as configured; every repair tip is checked across branches and diffed against the task commit; the task and repair branches are deleted without merging.',
    story:
      'A task branch commits a fault. Repair branches A and B start from that commit, and each repair tip is compared with it before every temporary branch is deleted.',
    diagram: {
      main: 0,
      lanes: ['main', 'task', 'repair A', 'repair B'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 0, 0, 1],
        ['c', 0, 0.05],
        ['c', 0, 0.17],
        ['n', 0, 0, 'seeded state'],
        ['f', 0, 0.17, 1, 0.31],
        ['s', 1, 0.31, 0.9],
        ['c', 1, 0.31],
        ['e', 1, 0.9],
        ['f', 1, 0.31, 2, 0.45],
        ['s', 2, 0.45, 0.9],
        ['c', 2, 0.45],
        ['c', 2, 0.57],
        ['c', 2, 0.69],
        ['e', 2, 0.9],
        ['f', 1, 0.31, 3, 0.45],
        ['s', 3, 0.45, 0.9],
        ['c', 3, 0.62],
        ['c', 3, 0.74],
        ['e', 3, 0.9],
        ['n', 3, 1, 'temporary refs released; main unchanged', 'be'],
      ],
    },
  },
  context_mgmt: {
    name: 'Agent context management',
    head: ['Agent context', 'management'],
    caption:
      'Compare context-compaction strategies, adopt one, and later replace a rejected choice with a retained alternative.',
    steps: [
      'Commit interactions and a checkpoint on main.',
      'Branch selected and retained compaction candidates from the checkpoint.',
      'Fast-forward main to the selected candidate, then commit later work.',
      'Revert the selected compaction and rebase main onto the retained candidate.',
    ],
    ops: [
      'branch',
      'commit',
      'fast-forward merge',
      'revert',
      'rebase',
      'delete',
    ],
    alt: 'main commits the interactions and a checkpoint; a selected candidate and a retained alternative each branch from that checkpoint in turn and commit one compaction; main fast-forwards to the selected candidate, so its ref moves without a merge commit, and later work commits follow; that compaction is later reverted on main by a new commit; main is then rebased onto the retained alternative, drawn as its later work replayed after the retained compaction although a backend may keep, replay or drop the reverted pair differently, and the adopt call that follows adds no merge commit in the Git-style path drawn here, although another backend may integrate it differently; the candidate branches are deleted after their retention window.',
    story:
      'Main fast-forwards to the selected candidate, later reverts that compaction, and rebases onto the retained alternative.',
    diagram: {
      main: 1,
      lanes: ['retained', 'main', 'selected'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 1, 0, 0.26],
        ['c', 1, 0.05],
        ['c', 1, 0.15],
        ['c', 1, 0.25],
        ['f', 1, 0.25, 0, 0.37],
        ['s', 0, 0.37, 0.72],
        ['c', 0, 0.37],
        ['n', 0, 0.37, 'compaction A'],
        ['f', 1, 0.25, 2, 0.43],
        ['s', 2, 0.43, 0.5],
        ['c', 2, 0.43],
        ['n', 2, 0.43, 'compaction B', 'b'],
        ['f', 2, 0.5, 1, 0.58],
        ['s', 1, 0.58, 1],
        ['c', 1, 0.62],
        ['c', 1, 0.7, 'hollow'],
        ['f', 0, 0.72, 1, 0.82],
        ['c', 1, 0.86],
        ['c', 1, 0.94],
      ],
    },
  },
  multi_agent: {
    name: 'Multi-agent collaboration',
    head: ['Multi-agent', 'collaboration'],
    caption:
      'Agents revise the same plan independently and integrate their changes one at a time under a fixed conflict policy.',
    steps: [
      'Branch agents A and B from the same checkpoint on main.',
      "Commit each agent's revisions independently.",
      'Merge the agent branches into main one at a time under the fixed conflict policy.',
      'Delete both agent branches.',
    ],
    ops: ['branch', 'commit', 'merge under a fixed conflict policy', 'delete'],
    alt: 'agents A and B branch from the same shared checkpoint on main and commit their revisions independently while main keeps receiving updates that are not committed one by one; the agent branches merge into main one at a time under the fixed conflict policy, A then B being a representative order for a configurable number of agents, and how many merge commits that leaves depends on the backend; the agent branches are deleted after integration.',
    story:
      'Agents A and B branch from a shared checkpoint, commit independently, and merge into main one at a time.',
    diagram: {
      main: 1,
      lanes: ['agent A', 'main', 'agent B'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 1, 0, 1],
        ['c', 1, 0.05],
        ['c', 1, 0.17],
        ['c', 1, 0.42],
        ['c', 1, 0.56],
        ['f', 1, 0.17, 0, 0.3],
        ['s', 0, 0.3, 0.66],
        ['c', 0, 0.34],
        ['c', 0, 0.48],
        ['c', 0, 0.62],
        ['n', 0, 0.34, 'revise and commit'],
        ['f', 0, 0.66, 1, 0.76],
        ['c', 1, 0.76],
        ['f', 1, 0.17, 2, 0.3],
        ['s', 2, 0.3, 0.8],
        ['c', 2, 0.36],
        ['c', 2, 0.52],
        ['c', 2, 0.68],
        ['n', 2, 0.36, 'revise and commit', 'b'],
        ['f', 2, 0.8, 1, 0.9],
        ['c', 1, 0.9],
      ],
    },
  },
  dev_agent: {
    name: 'Agentic development',
    head: ['Agentic', 'development'],
    caption:
      'Build and backfill a feature while production changes, refresh the branch by rebasing, then review and discard it.',
    steps: [
      'Branch the feature from production and commit its schema and backfill.',
      'Continue committing production changes while the feature develops.',
      'Rebase the feature commits onto the latest production commit.',
      'Review and delete the feature branch without merging it.',
    ],
    ops: [
      'branch',
      'commit',
      'rebase with conflicts',
      'delete without merging',
    ],
    alt: 'production keeps committing writes and scheduled schema migrations; a feature branch leaves a production commit and commits its schema and backfill; at the end of development, and optionally midway, it is rebased onto the moving production branch, so its commits are replayed after the newest production commit and the branch no longer points at the earlier ones; a quiet review follows, with optional edits committed; the feature branch is deleted without merging.',
    story:
      'The feature branch commits its schema and backfill, is rebased onto the newer production base, and is deleted without merging.',
    diagram: {
      main: 2,
      lanes: ['feature', 'rebased', 'production'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 2, 0, 1],
        ['c', 2, 0.05],
        ['c', 2, 0.16],
        ['c', 2, 0.34],
        ['c', 2, 0.62],
        ['c', 2, 0.8],
        ['c', 2, 0.92],
        ['n', 2, 0.34, 'migration', 'bm'],
        ['n', 2, 0.64, 'newer base', 'bm'],
        ['f', 2, 0.16, 0, 0.3, 'ghost'],
        ['s', 0, 0.3, 0.56, 'ghost'],
        ['c', 0, 0.34, 'ghost'],
        ['c', 0, 0.48, 'ghost'],
        ['n', 0, 0.3, 'schema and backfill'],
        ['f', 2, 0.62, 1, 0.72],
        ['s', 1, 0.72, 0.94],
        ['c', 1, 0.76],
        ['c', 1, 0.84],
        ['e', 1, 0.94],
      ],
    },
  },
  ops_agent: {
    name: 'Operations agent',
    head: ['Operations', 'agent'],
    caption:
      'Investigate earlier production checkpoints and attempt recovery by resetting to a selected checkpoint.',
    steps: [
      'Commit production checkpoints until a deployment corrupts the head.',
      'Branch investigations from earlier checkpoints.',
      'Compare each investigation with the corrupted head and select a checkpoint.',
      'Reset production to the selected checkpoint and delete the investigation branches.',
    ],
    ops: ['commit', 'branch at a historical commit', 'diff', 'reset', 'delete'],
    alt: 'production commits checkpoints under load. A bad deployment lands some commits before the head and leaves the head corrupted. Investigation branches open at earlier checkpoints, each runs the consistency checks, diffs against the corrupted head and commits its findings; production is reset to the selected investigated checkpoint, so its ref moves back along its own history to that original checkpoint, not to a findings commit, without a new commit; the investigation branches are deleted.',
    story:
      'A bad deployment corrupts the head. Investigation branches open at earlier checkpoints, and production resets to the selected one without a new commit.',
    diagram: {
      main: 0,
      lanes: ['production', 'investigation A', 'investigation B'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 0, 0, 0.62],
        ['s', 0, 0.62, 0.92, 'ghost'],
        ['c', 0, 0.05],
        ['c', 0, 0.14],
        ['c', 0, 0.24],
        ['c', 0, 0.4],
        ['c', 0, 0.52],
        ['c', 0, 0.62, 'bad'],
        ['n', 0, 0, 'checkpoints under load'],
        ['n', 0, 0.62, 'corrupted head'],
        ['f', 0, 0.14, 1, 0.7],
        ['s', 1, 0.7, 0.92],
        ['c', 1, 0.72],
        ['c', 1, 0.84],
        ['e', 1, 0.92],
        ['f', 0, 0.24, 2, 0.74],
        ['s', 2, 0.74, 0.92],
        ['c', 2, 0.76],
        ['c', 2, 0.86],
        ['e', 2, 0.92],
        ['n', 2, 1, 'investigation refs released', 'be'],
      ],
    },
  },
  data_agent: {
    name: 'Data agent',
    head: ['Data agent'],
    caption:
      'Validate an ingestion batch in isolation, retry from a checkpoint when needed, then rebase and merge it into the warehouse.',
    steps: [
      'Branch the batch from the warehouse and commit each ingestion and validation step.',
      'Retry a failed step from an earlier checkpoint.',
      'Rebase the completed batch onto the current warehouse branch.',
      'Merge the batch into the warehouse and delete the batch branch.',
    ],
    ops: [
      'branch',
      'commit',
      'reset, or branch from the checkpoint',
      'rebase',
      'merge',
      'delete',
    ],
    alt: 'a batch branch leaves the warehouse branch and ingests, validates and commits step by step while the warehouse keeps taking analytical load; a step may optionally be retried by reset to an earlier commit, or by a new branch from that historical commit where reset is unsupported, and the batch is redone from there; with the analytical load paused, the batch is rebased onto the warehouse, so its commits are replayed after the newest warehouse commit, and merged into it, which moves the warehouse ref to the batch tip by fast-forward unless the backend needs a three-way merge; batches integrate one at a time and the batch branch is deleted.',
    story:
      'The batch ingests and validates, retries one step from a checkpoint, is rebased onto the warehouse, and merges into it.',
    diagram: {
      main: 3,
      lanes: ['abandoned', 'batch', 'rebased', 'warehouse'],
      // prettier-ignore -- one row of marks per lane keeps the timeline readable
      cmd: [
        ['s', 3, 0, 1],
        ['c', 3, 0.05],
        ['c', 3, 0.14],
        ['c', 3, 0.44],
        ['c', 3, 0.62],
        ['c', 3, 0.9],
        ['n', 3, 0.14, 'base', 'b'],
        ['n', 3, 0.44, 'other batch', 'b'],
        ['f', 3, 0.14, 1, 0.24],
        ['s', 1, 0.24, 0.66],
        ['c', 1, 0.28],
        ['c', 1, 0.38],
        ['c', 1, 0.54],
        ['c', 1, 0.62],
        ['e', 1, 0.66],
        ['f', 1, 0.38, 0, 0.46, 'ghost'],
        ['s', 0, 0.46, 0.5, 'ghost'],
        ['c', 0, 0.48, 'ghost'],
        ['n', 0, 0.46, 'abandoned step'],
        ['f', 3, 0.62, 2, 0.7],
        ['s', 2, 0.7, 0.8],
        ['c', 2, 0.72],
        ['c', 2, 0.8],
        ['f', 2, 0.8, 3, 0.9],
      ],
    },
  },
};

/** The paper's scenario titles. A published suite may add scenarios, which keep their published titles. */
export const SCENARIOS: Readonly<Record<KnownWorkflowKey, string>> = {
  rl_env: 'S1 Agentic RL environment',
  context_mgmt: 'S2 Agent context management',
  multi_agent: 'S3 Multi-agent collaboration',
  dev_agent: 'S4 Agentic development',
  ops_agent: 'S5 Operations agent',
  data_agent: 'S6 Data agent',
};

/** The published suite's workflows in their published order, or the paper's six when the suite names none. */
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
        steps: [],
        story: '',
        ops: [],
        alt: '',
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

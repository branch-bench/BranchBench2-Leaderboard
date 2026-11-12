import { L, C, D, R, T, run, type SceneSpec } from '../../components/scene';
import type { KnownWorkflowKey } from '../../domain/workflows';
import type { WorkflowKey } from './types';

export const WORKFLOWS = {
  rl_env: {
    name: 'Agentic RL environment',
    caption:
      'Try several repair paths from a faulty task state, compare their results, then discard the branches.',
    ops: [
      'branch from a recorded commit',
      'commit checkpoints',
      'cross-branch read (data operation)',
      'diff',
      'delete',
    ],
    alt: 'main keeps only its seeded commits; a task branch leaves the current main commit and commits the injected fault; repair paths A and B each branch from that same task commit in turn, a representative example since later rollouts may fork recorded history of earlier rollouts, and commit checkpoints as configured; every repair tip is checked across branches and diffed against the task commit; the task and repair branches are deleted without merging.',
  },
  context_mgmt: {
    name: 'Agent context management',
    caption:
      'Compare context-compaction strategies, adopt one, and later replace a rejected choice with a retained alternative.',
    ops: [
      'branch',
      'commit',
      'fast-forward merge',
      'revert',
      'rebase',
      'delete',
    ],
    alt: 'main commits the interactions and a checkpoint; a selected candidate and a retained alternative each branch from that checkpoint in turn and commit one compaction; main fast-forwards to the selected candidate, so its ref moves without a merge commit, and later work commits follow; that compaction is later reverted on main by a new commit; main is then rebased onto the retained alternative, drawn as its later work replayed after the retained compaction although a backend may keep, replay or drop the reverted pair differently, and the adopt call that follows adds no merge commit in the Git-style path drawn here, although another backend may integrate it differently; the candidate branches are deleted after their retention window.',
  },
  multi_agent: {
    name: 'Multi-agent collaboration',
    caption:
      'Agents revise the same plan independently and integrate their changes one at a time under a fixed conflict policy.',
    ops: ['branch', 'commit', 'merge under a fixed conflict policy', 'delete'],
    alt: 'agents A and B branch from the same shared checkpoint on main and commit their revisions independently while main keeps receiving updates that are not committed one by one; the agent branches merge into main one at a time under the fixed conflict policy, A then B being a representative order for a configurable number of agents, and how many merge commits that leaves depends on the backend; the agent branches are deleted after integration.',
  },
  dev_agent: {
    name: 'Agentic development',
    caption:
      'Build and backfill a feature while production changes, refresh the branch by rebasing, then review and discard it.',
    ops: [
      'branch',
      'commit',
      'rebase with conflicts',
      'delete without merging',
    ],
    alt: 'production keeps committing writes and scheduled schema migrations; a feature branch leaves a production commit and commits its schema and backfill; at the end of development, and optionally midway, it is rebased onto the moving production branch, so its commits are replayed after the newest production commit and the branch no longer points at the earlier ones; a quiet review follows, with optional edits committed; the feature branch is deleted without merging.',
  },
  ops_agent: {
    name: 'Operations agent',
    caption:
      'Investigate earlier production checkpoints and attempt recovery by resetting to a selected checkpoint.',
    ops: ['commit', 'branch at a historical commit', 'diff', 'reset', 'delete'],
    alt: 'production commits checkpoints under load. A bad deployment lands some commits before the head and leaves the head corrupted. Investigation branches open at earlier checkpoints, each runs the consistency checks, diffs against the corrupted head and commits its findings; production is reset to the selected investigated checkpoint, so its ref moves back along its own history to that original checkpoint, not to a findings commit, without a new commit; the investigation branches are deleted.',
  },
  data_agent: {
    name: 'Data agent',
    caption:
      'Validate an ingestion batch in isolation, retry from a checkpoint when needed, then rebase and merge it into the warehouse.',
    ops: [
      'branch',
      'commit',
      'reset, or branch from the checkpoint',
      'rebase',
      'merge',
      'delete',
    ],
    alt: 'a batch branch leaves the warehouse branch and ingests, validates and commits step by step while the warehouse keeps taking analytical load; a step may optionally be retried by reset to an earlier commit, or by a new branch from that historical commit where reset is unsupported, and the batch is redone from there; with the analytical load paused, the batch is rebased onto the warehouse, so its commits are replayed after the newest warehouse commit, and merged into it, which moves the warehouse ref to the batch tip by fast-forward unless the backend needs a three-way merge; batches integrate one at a time and the batch branch is deleted.',
  },
};

export const SCENES: Readonly<Partial<Record<WorkflowKey, SceneSpec>>> = {
  rl_env: {
    lanes: [
      ['main', 'main', 'database', 'main'],
      ['task', 'task', 'temporary', 'a'],
      ['ra', 'repair A', 'temporary', 'b'],
      ['rb', 'repair B', 'temporary', 'c'],
    ],
    items: [
      L('main', 0.04, 0.1, 0, 0.15),
      ...run('main', [
        [0.1, 0.15],
        [0.22, 0.45],
      ]),
      T('main', 0.13, 0.5, 'seeded state', false),
      R('main', 'main', [[0.45, 0.22]]),
      C('main', 0.22, 'task', 0.34, 0.7, 1.1),
      D('task', 0.34, 1.1),
      T('task', 0.34, 1.15, 'inject fault, commit', true),
      R('task', 'task', [[1.1, 0.34]], 3.9, true),
      C('task', 0.34, 'ra', 0.46, 1.3, 1.7),
      ...run('ra', [
        [0.46, 1.7],
        [0.57, 2.0],
        [0.68, 2.3],
      ]),
      R(
        'repair A',
        'ra',
        [
          [1.7, 0.46],
          [2.0, 0.57],
          [2.3, 0.68],
        ],
        4.0,
        true,
      ),
      T('ra', 0.57, 2.1, 'repair checkpoints', true),
      C('task', 0.34, 'rb', 0.46, 2.35, 2.65),
      ...run('rb', [
        [0.46, 2.65],
        [0.57, 2.9],
      ]),
      R(
        'repair B',
        'rb',
        [
          [2.65, 0.46],
          [2.9, 0.57],
        ],
        4.0,
        true,
      ),
      T(
        'rb',
        0.96,
        3.1,
        'compare each repair tip with the task commit',
        true,
        'right',
      ),
      T(
        'main',
        0.96,
        3.9,
        'temporary refs released; main unchanged',
        true,
        'right',
      ),
    ],
  },
  context_mgmt: {
    lanes: [
      ['ra', 'retained', 'candidate A', 'a'],
      ['main', 'main', 'database', 'main'],
      ['rb', 'selected', 'candidate B', 'b'],
    ],
    items: [
      L('main', 0.04, 0.1, 0, 0.15),
      ...run('main', [
        [0.1, 0.15],
        [0.18, 0.3],
        [0.28, 0.5],
      ]),
      R('main', 'main', [
        [0.5, 0.28],
        [1.6, 0.28],
        [2.0, 0.42, 'rb'],
        [2.5, 0.52, 'rb'],
        [2.8, 0.62, 'rb'],
        [3.1, 0.72, 'rb'],
        [3.3, 0.72, 'rb'],
        [3.8, 0.66, 'ra'],
      ]),
      C('main', 0.28, 'ra', 0.42, 0.7, 1.1),
      D('ra', 0.42, 1.1),
      T('ra', 0.42, 1.15, 'compaction A', true),
      R('candidate A', 'ra', [[1.1, 0.42]], 4.1, true),
      C('main', 0.28, 'rb', 0.42, 1.1, 1.5),
      D('rb', 0.42, 1.5),
      R('candidate B', 'rb', [[1.5, 0.42]], 4.1, true),
      ...run(
        'rb',
        [
          [0.42, 2.0, false],
          [0.52, 2.5],
          [0.62, 2.8],
          [0.72, 3.1],
        ],
        3.7,
      ),
      T('rb', 0.5, 3.15, 'later work, then a revert commit', false, 'left'),
      ...run('ra', [
        [0.42, 3.3, false],
        [0.54, 3.55],
        [0.66, 3.8],
      ]),
      T('ra', 0.5, 3.6, 'later work replayed after A', false, 'left'),
      T(
        'main',
        0.96,
        4.0,
        'candidate refs released after their retention window',
        false,
        'right',
      ),
    ],
  },
  multi_agent: {
    lanes: [
      ['a', 'agent A', 'temporary', 'a'],
      ['main', 'main', 'database', 'main'],
      ['b', 'agent B', 'temporary', 'b'],
    ],
    items: [
      L('main', 0.04, 0.12, 0, 0.15),
      ...run('main', [
        [0.12, 0.15],
        [0.28, 0.4],
      ]),
      T('main', 0.26, 0.45, 'shared checkpoint', false, 'right'),
      R('main', 'main', [
        [0.4, 0.28],
        [1.8, 0.28],
        [2.2, 0.62],
        [2.9, 0.62],
        [3.3, 0.82],
      ]),
      C('main', 0.28, 'a', 0.42, 0.6, 1.0),
      ...run('a', [
        [0.42, 1.0],
        [0.52, 1.3],
      ]),
      R(
        'agent A',
        'a',
        [
          [1.0, 0.42],
          [1.3, 0.52],
        ],
        3.9,
      ),
      T('a', 0.47, 1.35, 'revise and commit', false),
      C('main', 0.28, 'b', 0.42, 0.6, 1.0),
      ...run('b', [
        [0.42, 1.0],
        [0.5, 1.3],
      ]),
      R(
        'agent B',
        'b',
        [
          [1.0, 0.42],
          [1.3, 0.5],
        ],
        3.9,
        true,
      ),
      T('b', 0.46, 1.35, 'revise and commit', true),
      C('a', 0.52, 'main', 0.62, 1.8, 2.2),
      ...run('main', [
        [0.28, 0.4, false],
        [0.62, 2.2],
      ]),
      T('main', 0.62, 2.25, 'integrate A, then B', false),
      C('b', 0.5, 'main', 0.82, 2.9, 3.3),
      ...run('main', [
        [0.62, 2.2, false],
        [0.82, 3.3],
      ]),
      T(
        'b',
        0.96,
        3.6,
        'serial integration under a fixed policy',
        false,
        'right',
      ),
    ],
  },
  dev_agent: {
    lanes: [
      ['f', 'feature', 'before rebase', 'a'],
      ['f2', 'feature', 'rebased', 'a'],
      ['prod', 'production', 'database', 'main'],
    ],
    items: [
      L('prod', 0.04, 0.12, 0, 0.15),
      ...run('prod', [
        [0.12, 0.15],
        [0.25, 0.4],
      ]),
      T('prod', 0.25, 0.45, 'base', false),
      R('production', 'prod', [
        [0.4, 0.25],
        [1.1, 0.25],
        [1.4, 0.4],
        [1.7, 0.5],
        [2.0, 0.62],
        [3.0, 0.62],
        [3.3, 0.76],
      ]),
      C('prod', 0.25, 'f', 0.36, 0.5, 0.9, 2.9),
      ...run(
        'f',
        [
          [0.36, 0.9],
          [0.46, 1.2],
          [0.56, 1.5],
        ],
        2.9,
      ),
      T('f', 0.46, 1.3, 'schema and backfill', true),
      R(
        'feature',
        'f',
        [
          [0.9, 0.36],
          [1.2, 0.46],
          [1.5, 0.56],
          [2.6, 0.56],
          [3.3, 0.88, 'f2'],
          [3.7, 0.95, 'f2'],
        ],
        4.1,
      ),
      ...run('prod', [
        [0.25, 0.4, false],
        [0.4, 1.4],
        [0.5, 1.7],
        [0.62, 2.0],
      ]),
      T('prod', 0.4, 1.45, 'migration', false),
      T('prod', 0.62, 2.05, 'newer base', false),
      C('prod', 0.62, 'f2', 0.7, 2.4, 2.8),
      ...run('f2', [
        [0.7, 2.8],
        [0.79, 3.05],
        [0.88, 3.3],
        [0.95, 3.7],
      ]),
      T('f2', 0.79, 3.1, 'replayed after the newer base', false),
      ...run('prod', [
        [0.62, 2.0, false],
        [0.76, 3.3],
      ]),
      T(
        'f',
        0.96,
        4.0,
        'feature ref released; never merged into production',
        false,
        'right',
      ),
    ],
  },
  ops_agent: {
    lanes: [
      ['prod', 'production', 'database', 'main'],
      ['ia', 'investigation A', 'temporary', 'a'],
      ['ib', 'investigation B', 'temporary', 'b'],
    ],
    items: [
      L('prod', 0.04, 0.12, 0, 0.2),
      ...run('prod', [
        [0.12, 0.2],
        [0.22, 0.45],
        [0.32, 0.7],
      ]),
      T('prod', 0.22, 0.5, 'checkpoints under load', false),
      ...run(
        'prod',
        [
          [0.32, 0.7, false],
          [0.44, 0.95],
          [0.56, 1.2],
          [0.7, 1.45],
        ],
        3.0,
      ),
      T('prod', 0.63, 1.5, 'bad deployment, corrupted head', false),
      R('production', 'prod', [
        [0.7, 0.32],
        [0.95, 0.44],
        [1.2, 0.56],
        [1.45, 0.7],
        [2.7, 0.7],
        [3.3, 0.32],
      ]),
      C('prod', 0.32, 'ia', 0.44, 1.6, 2.0),
      D('ia', 0.44, 2.0),
      R('investigation A', 'ia', [[2.0, 0.44]], 3.9, true),
      C('prod', 0.44, 'ib', 0.56, 2.0, 2.4),
      D('ib', 0.56, 2.4),
      R('investigation B', 'ib', [[2.4, 0.56]], 3.9, true),
      T('ib', 0.62, 2.45, 'check, diff, commit findings', true, 'left'),
      T(
        'prod',
        0.96,
        3.4,
        'reset: the ref moves back, no new commit',
        true,
        'right',
      ),
      T('ia', 0.96, 4.0, 'investigation refs released', true, 'right'),
    ],
  },
  data_agent: {
    lanes: [
      ['bx', 'batch', 'abandoned step', 'c'],
      ['bt', 'batch', 'before rebase', 'a'],
      ['bt2', 'batch', 'rebased', 'a'],
      ['wh', 'warehouse', 'database', 'main'],
    ],
    items: [
      L('wh', 0.04, 0.12, 0, 0.15),
      ...run('wh', [
        [0.12, 0.15],
        [0.25, 0.4],
      ]),
      T('wh', 0.18, 0.45, 'base', false),
      C('wh', 0.25, 'bt', 0.36, 0.5, 0.9, 3.1),
      ...run(
        'bt',
        [
          [0.36, 0.9],
          [0.44, 1.2],
        ],
        3.1,
      ),
      T('bt', 0.4, 1.3, 'ingest and validate', false),
      C('bt', 0.44, 'bx', 0.52, 1.2, 1.5, 2.1),
      D('bx', 0.52, 1.5, 2.1),
      T(
        'bx',
        0.56,
        2.15,
        'optional retry: the ref rewinds, the step is redone',
        true,
        'left',
      ),
      R(
        'batch',
        'bt',
        [
          [0.9, 0.36],
          [1.2, 0.44],
          [1.5, 0.52, 'bx'],
          [1.8, 0.52, 'bx'],
          [2.1, 0.44, 'bt'],
          [2.3, 0.44],
          [2.6, 0.6],
          [3.0, 0.6],
          [3.5, 0.84, 'bt2'],
        ],
        4.1,
        true,
      ),
      ...run(
        'bt',
        [
          [0.44, 2.1, false],
          [0.6, 2.6],
        ],
        3.1,
      ),
      ...run('wh', [
        [0.25, 0.4, false],
        [0.4, 1.6],
        [0.55, 2.2],
      ]),
      T('wh', 0.4, 1.65, 'other batch', false),
      R('warehouse', 'wh', [
        [0.4, 0.25],
        [1.3, 0.25],
        [1.6, 0.4],
        [2.2, 0.55],
        [3.6, 0.55],
        [4.0, 0.84, 'bt2'],
      ]),
      T(
        'wh',
        0.96,
        2.5,
        'analytics paused; rebase, then fast-forward merge',
        false,
        'right',
      ),
      C('wh', 0.55, 'bt2', 0.64, 2.7, 3.1),
      ...run('bt2', [
        [0.64, 3.1],
        [0.74, 3.3],
        [0.84, 3.5],
      ]),
    ],
  },
};

export const workflow = (
  key: WorkflowKey,
  scenarios: Readonly<Record<string, string>> = {},
) =>
  Object.hasOwn(WORKFLOWS, key)
    ? WORKFLOWS[key as KnownWorkflowKey]
    : { name: scenarios[key] ?? key, caption: '', ops: [], alt: '' };
export const DIAGRAM_HEIGHTS: Readonly<Record<string, number>> = {
  rl_env: 360,
  context_mgmt: 400,
  multi_agent: 352,
  dev_agent: 352,
  ops_agent: 376,
  data_agent: 400,
};

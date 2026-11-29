/** BranchBench2 branch operations. Conditions vary the experiment, not the operation. */
export const BRANCH_OPERATIONS = [
  'branch',
  'commit',
  'reset',
  'diff',
  'merge',
  'rebase',
  'revert',
  'delete',
] as const;
export type BranchOperation = (typeof BRANCH_OPERATIONS)[number];
export const isBranchOperation = (value?: string): value is BranchOperation =>
  BRANCH_OPERATIONS.some((operation) => operation === value);

/** Concise plain-English subtitle displayed directly under each operation tab heading. */
export const OPERATION_DESCRIPTIONS: Readonly<Record<BranchOperation, string>> =
  {
    branch:
      'Creates a new branch from a target state and completes once it can serve a query.',
    commit:
      'Persists uncommitted writes on a branch as an immutable commit snapshot.',
    reset:
      'Moves a branch head back to an earlier commit, discarding later writes on that branch.',
    diff: 'Compares two states directly and returns schema and row-level differences.',
    merge:
      'Performs a three-way merge of two diverged branches against their common ancestor.',
    rebase:
      'Moves a branch onto an updated base commit by replaying or applying its changes.',
    revert:
      'Applies a new inverse commit to undo an earlier commit while preserving history.',
    delete:
      'Removes a branch reference and reclaims unreferenced storage per retention rules.',
  };

/** Two-to-three-word plain-English gloss shown inside each Overview operation strip card. */
export const OPERATION_GLOSSES: Readonly<Record<BranchOperation, string>> = {
  branch: 'Forks a new state',
  commit: 'Saves snapshot',
  reset: 'Rewinds head',
  diff: 'Compares states',
  merge: '3-way combines',
  rebase: 'Replays onto base',
  revert: 'Undoes a commit',
  delete: 'Removes branch',
};

/** Default headline sweep for each of the eight branch operations on Overview. */
export const OVERVIEW_DEFAULT_KEYS: Readonly<Record<BranchOperation, string>> =
  {
    branch: 'branch:live',
    commit: 'commit:rows',
    reset: 'reset:distance',
    diff: 'diff:rows',
    merge: 'merge:scale',
    rebase: 'rebase:commits',
    revert: 'revert:rows',
    delete: 'delete:commits',
  };

/** Storage scopes accepted in microbenchmark verbs and dataops evidence. */
export const STORAGE_SCOPES = ['database', 'server', 'project'] as const;
export type StorageScope = (typeof STORAGE_SCOPES)[number];
const STORAGE_SCOPE_SET: ReadonlySet<string> = new Set(STORAGE_SCOPES);
export const isStorageScope = (value: unknown): value is StorageScope =>
  typeof value === 'string' && STORAGE_SCOPE_SET.has(value);

export type ConditionFamily = 'scale' | 'rows' | 'commits' | 'branches';

export interface PaperAxisMeta {
  readonly key: string;
  readonly verb: BranchOperation;
  readonly name: string;
  /** Short condition label used in axis descriptions and accessible labels. */
  readonly conditionLabel: string;
  /** Clean title shown in plot headers and focused sweep table column headers (without repeating the operation). */
  readonly titleLabel: string;
  /** Compact one-line summary shown inside condition radio selector cards. */
  readonly shortDescription: string;
  /** Plain-English explanation of what this sweep varies and holds constant. */
  readonly description: string;
  /** Coarse condition family used to preserve context when switching between operation tabs. */
  readonly family: ConditionFamily;
  readonly kind: 'single-client' | 'concurrent';
  /** Canonical engine sweep values for fallback when an axis is absent from a partial grid. */
  readonly defaultValues: readonly number[];
  readonly defaultLabel: string;
}

const SCALES = [1, 2, 4, 8] as const;
const ROWS = [1, 10, 100, 1_000, 10_000] as const;
const POW2 = [1, 2, 4, 8, 16, 32, 64, 128] as const;
const POW2_WITH_ZERO = [0, ...POW2] as const;
const WRITTEN = [0, 100, 1_000, 10_000, 100_000] as const;
const CONFLICTS = [0, 0.1, 0.25, 0.5, 1] as const;
export const PARALLEL_DELETE_KS = [1, 2, 4, 8, 16, 32] as const;

/**
 * Ends the description of a data size sweep. Such a sweep holds its row counts at a default that a record can
 * replace, so the description names the default and never states it as what every column ran.
 */
const RECORDED_SETTINGS = 'The evidence shows the recorded settings.';

/**
 * The 20 single-client operation–condition sweeps in benchmark order.
 */
export const PAPER_SINGLE_CLIENT_AXES: readonly PaperAxisMeta[] = [
  {
    key: 'branch:scale',
    verb: 'branch',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Scales DB across warehouses W (1 live branch).',
    description:
      'Creates a branch from head as database size grows across CH-benCHmark warehouses W (1 live branch).',
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'branch:age',
    verb: 'branch',
    name: 'age',
    conditionLabel: 'behind head',
    titleLabel: 'Behind head',
    shortDescription: 'Forks 0 to 128 commits behind head (W\u00a0=\u00a01).',
    description:
      'Creates a branch from a commit 0 to 128 commits behind head, where 0 is head (W\u00a0=\u00a01).',
    family: 'commits',
    kind: 'single-client',
    defaultValues: POW2_WITH_ZERO,
    defaultLabel: 'source commit age (commits behind head)',
  },
  {
    key: 'branch:live',
    verb: 'branch',
    name: 'live',
    conditionLabel: 'live branches',
    titleLabel: 'Live branches',
    shortDescription: '1 to 128 existing branches on the DB (W\u00a0=\u00a01).',
    description:
      'Creates a branch while 1 to 128 live branches already exist on the database (W\u00a0=\u00a01).',
    family: 'branches',
    kind: 'single-client',
    defaultValues: POW2,
    defaultLabel: 'live branches',
  },
  {
    key: 'commit:rows',
    verb: 'commit',
    name: 'rows',
    conditionLabel: 'rows changed',
    titleLabel: 'Rows changed',
    shortDescription:
      '1 to 10,000 updated rows in one commit (W\u00a0=\u00a01).',
    description:
      'Commits 1 to 10,000 uncommitted row updates on a branch in one snapshot (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows changed',
  },
  {
    key: 'commit:scale',
    verb: 'commit',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Commits row updates as warehouse scale W grows.',
    description: `Commits uncommitted row updates as database size grows across CH-benCHmark warehouses W. The default is 100 rows. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'diff:rows',
    verb: 'diff',
    name: 'rows',
    conditionLabel: 'rows changed',
    titleLabel: 'Rows changed',
    shortDescription:
      '1 to 10,000 changed rows between states (W\u00a0=\u00a01).',
    description:
      'Computes the row-level diff between two commits for 1 to 10,000 changed rows (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows changed',
  },
  {
    key: 'diff:scale',
    verb: 'diff',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Diffs changed rows as warehouse scale W grows.',
    description: `Computes the row-level diff of changed rows as CH-benCHmark warehouse scale W grows. The default is 100 rows. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'merge:rows',
    verb: 'merge',
    name: 'rows',
    conditionLabel: 'rows changed per side',
    titleLabel: 'Rows changed per side',
    shortDescription: '1 to 10,000 disjoint rows per side (W\u00a0=\u00a01).',
    description:
      'Merges two diverged branches with 1 to 10,000 disjoint changed rows per side (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows changed per side',
  },
  {
    key: 'merge:scale',
    verb: 'merge',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Disjoint rows per side as warehouse scale W grows.',
    description: `Merges two diverged branches with disjoint changed rows as warehouse scale W grows. The default is 100 rows per side. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'merge:conflict',
    verb: 'merge',
    name: 'conflict',
    conditionLabel: 'share of conflicting rows',
    titleLabel: 'Share of conflicting rows',
    shortDescription: '0% to 100% conflict share (1,000 rows/side).',
    description:
      'Merges two branches (1,000 rows per side) as the share of conflicting rows rises from 0% to 100% (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: CONFLICTS,
    defaultLabel: 'share of conflicting rows',
  },
  {
    key: 'rebase:rows',
    verb: 'rebase',
    name: 'rows',
    conditionLabel: 'rows changed',
    titleLabel: 'Rows changed',
    shortDescription: '1 to 10,000 rows on 1-commit branch (W\u00a0=\u00a01).',
    description:
      'Replays a 1-commit branch onto an updated base (100 upstream rows) for 1 to 10,000 branch rows (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows changed on the branch',
  },
  {
    key: 'rebase:commits',
    verb: 'rebase',
    name: 'commits',
    conditionLabel: 'commits',
    titleLabel: 'Commits',
    shortDescription: '1,000 rows across 1 to 128 commits (W\u00a0=\u00a01).',
    description:
      'Replays 1,000 changed rows across 1 to 128 branch commits onto an updated base (W\u00a0=\u00a01).',
    family: 'commits',
    kind: 'single-client',
    defaultValues: POW2,
    defaultLabel: 'commits on the branch',
  },
  {
    key: 'rebase:scale',
    verb: 'rebase',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Replays a branch as warehouse scale W grows.',
    description: `Replays the changed rows of a branch onto an updated base as warehouse scale W grows. The default is 1 commit of 100 rows. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'reset:distance',
    verb: 'reset',
    name: 'distance',
    conditionLabel: 'rows past target',
    titleLabel: 'Rows past target',
    shortDescription:
      '1 to 10,000 rows written after target (W\u00a0=\u00a01).',
    description:
      'Rewinds a branch head back past 1 to 10,000 rows written after the target commit (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows written past the target',
  },
  {
    key: 'reset:scale',
    verb: 'reset',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Rewinds written rows as warehouse scale W grows.',
    description: `Rewinds a branch head past written rows as CH-benCHmark warehouse scale W grows. The default is 100 rows. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'revert:rows',
    verb: 'revert',
    name: 'rows',
    conditionLabel: 'rows reverted',
    titleLabel: 'Rows reverted',
    shortDescription: 'Undoes 1 to 10,000 rows in commit (W\u00a0=\u00a01).',
    description:
      'Applies an inverse commit to undo an earlier commit changing 1 to 10,000 rows (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: ROWS,
    defaultLabel: 'rows in the reverted commit',
  },
  {
    key: 'revert:scale',
    verb: 'revert',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Undoes a commit as warehouse scale W grows.',
    description: `Applies an inverse commit to undo an earlier commit as CH-benCHmark warehouse scale W grows. The default is a 100-row commit. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'delete:scale',
    verb: 'delete',
    name: 'scale',
    conditionLabel: 'warehouses',
    titleLabel: 'Warehouses',
    shortDescription: 'Deletes a written branch as scale W grows.',
    description: `Deletes a branch that holds commits and written rows as CH-benCHmark warehouse scale W grows. The default is 1 commit and 100 rows. ${RECORDED_SETTINGS}`,
    family: 'scale',
    kind: 'single-client',
    defaultValues: SCALES,
    defaultLabel: 'data size (warehouses)',
  },
  {
    key: 'delete:commits',
    verb: 'delete',
    name: 'commits',
    conditionLabel: 'commits',
    titleLabel: 'Commits',
    shortDescription: '0 to 128 commits before delete (W\u00a0=\u00a01).',
    description:
      'Deletes a branch after writing 0 to 128 commits on it before removal (W\u00a0=\u00a01).',
    family: 'commits',
    kind: 'single-client',
    defaultValues: POW2_WITH_ZERO,
    defaultLabel: 'commits on the branch',
  },
  {
    key: 'delete:written',
    verb: 'delete',
    name: 'written',
    conditionLabel: 'rows written',
    titleLabel: 'Rows written',
    shortDescription:
      '0 to 100,000 rows written before delete (W\u00a0=\u00a01).',
    description:
      'Deletes a branch after writing 0 to 100,000 rows on it before removal (W\u00a0=\u00a01).',
    family: 'rows',
    kind: 'single-client',
    defaultValues: WRITTEN,
    defaultLabel: 'rows written on the branch',
  },
] as const;

/** Concurrent branch deletion axis. */
export const CONCURRENT_DELETE_AXIS: PaperAxisMeta = {
  key: 'delete:parallel',
  verb: 'delete',
  name: 'parallel',
  conditionLabel: 'branches deleted at once',
  titleLabel: 'Branches deleted at once',
  shortDescription: 'Deletes k = 1 to 32 branches at once (batch time).',
  description:
    'Deletes 1 to 32 branches at once (one client per branch, 1 commit and 100 rows each at W\u00a0=\u00a01), timing whole-batch completion.',
  family: 'branches',
  kind: 'concurrent',
  defaultValues: PARALLEL_DELETE_KS,
  defaultLabel: 'branches deleted at once',
};

/** Exact 21 branch axes: 20 single-client pairs plus concurrent `delete:parallel`. */
export const PAPER_BRANCH_AXES: readonly PaperAxisMeta[] = [
  ...PAPER_SINGLE_CLIENT_AXES,
  CONCURRENT_DELETE_AXIS,
];

/** The 6 headline sweeps shown on the Microbenchmark Overview tab. */
export const FIGURE_3_HIGHLIGHTED_KEYS = [
  'branch:live',
  'branch:age',
  'commit:rows',
  'merge:scale',
  'rebase:commits',
  'delete:commits',
] as const;

const PAPER_AXIS_BY_KEY: ReadonlyMap<string, PaperAxisMeta> = new Map(
  PAPER_BRANCH_AXES.map((axis) => [axis.key, axis]),
);

const SINGLE_CLIENT_AXIS_BY_KEY: ReadonlyMap<string, PaperAxisMeta> = new Map(
  PAPER_SINGLE_CLIENT_AXES.map((axis) => [axis.key, axis]),
);

export const axisKey = (axis: {
  readonly verb: string;
  readonly name: string;
}) => `${axis.verb}:${axis.name}`;

export const isPaperBranchAxis = (axis: {
  readonly verb: string;
  readonly name: string;
}): boolean => PAPER_AXIS_BY_KEY.has(axisKey(axis));

export const isSingleClientPaperAxis = (axis: {
  readonly verb: string;
  readonly name: string;
}): boolean => SINGLE_CLIENT_AXIS_BY_KEY.has(axisKey(axis));

export const paperAxisMeta = (axis: {
  readonly verb: string;
  readonly name: string;
}): PaperAxisMeta | undefined => PAPER_AXIS_BY_KEY.get(axisKey(axis));

export const paperAxisMetaByKey = (key: string): PaperAxisMeta | undefined =>
  PAPER_AXIS_BY_KEY.get(key);

/** Canonical axes belonging to one branch operation, ordered for display. */
export const operationAxesMeta = (
  operation: BranchOperation,
): readonly PaperAxisMeta[] =>
  PAPER_BRANCH_AXES.filter((axis) => axis.verb === operation);

const HIGHLIGHTED_KEY_SET: ReadonlySet<string> = new Set(
  FIGURE_3_HIGHLIGHTED_KEYS,
);

/** Axes of one operation ordered for Overview radio cards: headline sweep first, then highlighted sweeps, then single-client sweeps, then concurrent. */
export const overviewOperationAxes = (
  operation: BranchOperation,
): readonly PaperAxisMeta[] => {
  const headline = OVERVIEW_DEFAULT_KEYS[operation];
  const rank = (axis: PaperAxisMeta) =>
    axis.key === headline
      ? 0
      : HIGHLIGHTED_KEY_SET.has(axis.key)
        ? 1
        : axis.kind === 'single-client'
          ? 2
          : 3;
  return [...operationAxesMeta(operation)].sort((a, b) => rank(a) - rank(b));
};

/** Choose the best matching condition when switching to a new operation tab. */
export function matchOperationCondition(
  nextOperation: BranchOperation,
  previousAxisKey: string | null,
): string {
  const candidates = operationAxesMeta(nextOperation);
  if (!candidates.length) return '';
  if (!previousAxisKey) return candidates[0]!.name;
  const previousMeta = paperAxisMetaByKey(previousAxisKey);
  if (!previousMeta) return candidates[0]!.name;
  const sameName = candidates.find((axis) => axis.name === previousMeta.name);
  if (sameName) return sameName.name;
  const sameFamily = candidates.find(
    (axis) => axis.family === previousMeta.family,
  );
  return sameFamily?.name ?? candidates[0]!.name;
}

/** Axis-specific notes shown beneath the sweep heatmap. */
export const AXIS_NOTES: Readonly<Record<string, string>> = {
  'delete:parallel':
    'Each timed run deletes this many branches at once, one client per branch. The time is the whole batch’s wall-clock time, not one call’s latency.',
};

export const axisNote = (axis: {
  readonly verb: string;
  readonly name: string;
}) => AXIS_NOTES[axisKey(axis)];

/** Whether an axis times a concurrent batch instead of one call from one client. */
export const isBatchAxis = (axis: {
  readonly verb: string;
  readonly name: string;
}) => axis.verb === 'delete' && axis.name === 'parallel';

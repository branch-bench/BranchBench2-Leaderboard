import { group, groups } from 'd3-array';
import { z } from 'zod/mini';
import { macroComparisonKey } from '../../domain/host';
import { ranksBy } from '../../domain/rank';
import { STATUS_LABELS, type StatusKind } from '../../domain/status';
import { KNOWN_WORKFLOW_KEYS } from '../../domain/workflows';
import type {
  Attempt,
  MacroGroup,
  MacroRecord,
  StackSummary,
  StorageScope,
  TimetableRow,
  WorkerTimeEvidence,
  WorkflowKey,
} from './types';

export const STATUS_RULES = {
  verified:
    'The scenario completed, reported no unsupported operation, and passed every evaluated invariant check (Table 5 ✓). Only this state receives a time.',
  incomplete:
    'Work was skipped or did not finish. A scenario that reports an unsupported operation is labeled Unsupported, as in the paper.',
  failed:
    'Setup, a worker, an operation, or an invariant check failed, so the attempt did not meet Table 5 correctness.',
  timed_out:
    'The deadline ended the attempt; its partial elapsed time stays in the details only.',
} as const;
export const VERBS = [
  'branch',
  'commit',
  'reset',
  'diff',
  'merge',
  'rebase',
  'revert',
  'delete',
] as const;
export type PaperVerb = (typeof VERBS)[number];
export const STATEMENT_ROWS = {
  CONNECT: 'Connect',
  READ: 'Read',
  INSERT: 'Insert',
  UPDATE: 'Update',
  DELETE_ROWS: 'Delete rows',
  DDL: 'DDL',
  API_RETRY_WAIT: 'Retry wait',
} as const;
export const ENDINGS: Readonly<Record<string, string>> = {
  exited: '',
  killed: 'child killed by the parent at the deadline',
  interrupted: 'parent interrupted',
  launch_failed: 'child could not be started',
};

export const record = (value: unknown): Readonly<Record<string, unknown>> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
const counter = z.int().check(z.nonnegative());
const seconds = z.number().check(z.nonnegative());
export const duration = (value: unknown): value is number =>
  seconds.safeParse(value).success;
const statusOf = (campaign: MacroRecord, key: WorkflowKey) =>
  campaign.attempts[key].outcome.status;
export const completion = (
  campaign: MacroRecord,
  key: WorkflowKey,
): number | null => {
  const outcome = campaign.attempts[key].outcome;
  return outcome.status === 'verified' ? outcome.completion_sec : null;
};
export const coverageText = (
  campaign: MacroRecord,
  keys: readonly WorkflowKey[] = KNOWN_WORKFLOW_KEYS,
) =>
  `${keys.filter((key) => statusOf(campaign, key) === 'verified').length} of ${keys.length} scenarios correct`;
export const unsupportedOps = (evidence: Attempt['evidence']): string[] =>
  Array.isArray(evidence?.unsupported_ops)
    ? [
        ...new Set(
          evidence.unsupported_ops
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.split(':')[0])
            .filter((item): item is string => Boolean(item)),
        ),
      ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
const work = z.object({
  expected: counter.check(z.positive()),
  succeeded: counter,
  failed: counter,
  skipped: counter,
});
const checkResult = z.object({
  name: z.string(),
  passed: z.nullable(z.boolean()),
  detail: z.catch(z.optional(z.string()), undefined),
});
const checkList = z.object({ results: z.array(checkResult) });
const OUTCOMES = { passed: true, failed: false, not_applicable: null } as const;
const checks = z
  .object({
    enabled: z.boolean(),
    checked: counter,
    passed: counter,
    failed: counter,
    not_applicable: counter,
    results: z.array(checkResult),
  })
  .check(
    z.refine((c) => {
      // Up to 400 results are recorded: below that they must match the counts, above it they are a sample within them.
      const total = c.checked + c.not_applicable;
      return (
        c.checked === c.passed + c.failed &&
        c.results.length === Math.min(total, 400) &&
        (Object.keys(OUTCOMES) as (keyof typeof OUTCOMES)[]).every((key) => {
          const tally = c.results.filter(
            (result) => result.passed === OUTCOMES[key],
          ).length;
          return total <= 400 ? tally === c[key] : tally <= c[key];
        })
      );
    }),
  );
const opStatusCounts = z.record(
  z.string(),
  z.object({
    ok: counter,
    failed: counter,
    unsupported: counter,
    ok_seconds: seconds,
  }),
);
const workerTime = z.object({
  branch_sec: seconds,
  data_sec: seconds,
  total_sec: seconds,
  spine_sec: z.optional(seconds),
});

export const workCounts = (evidence: Attempt['evidence']) =>
  work.safeParse(evidence?.work).data ?? null;
/** The listed check results, even when the counts beside them disagree. */
export const checkResults = (invariants: unknown) =>
  checkList.safeParse(invariants).data?.results ?? null;
export const checkCounts = (evidence: Attempt['evidence']) =>
  checks.safeParse(evidence?.invariants).data ?? null;

export function workSummary(attempt: Attempt): StackSummary {
  const work = workCounts(attempt.evidence);
  if (!work)
    return {
      value: 'Not recorded',
      absent: true,
      sub: !attempt.evidence ? 'no evidence' : 'work counters malformed',
    };
  const completed = work.succeeded + work.failed + work.skipped,
    unfinished = Math.max(0, work.expected - completed),
    beyond = Math.max(0, completed - work.expected);
  const notes = [
    work.failed ? `${work.failed} failed` : '',
    work.skipped ? `${work.skipped} skipped` : '',
    unfinished ? `${unfinished} not finished` : '',
    beyond ? `${beyond} more than expected` : '',
  ].filter(Boolean);
  return {
    value: `${work.succeeded} / ${work.expected}`,
    sub: notes.length ? notes.join(', ') : 'work units',
    parts: [
      ['ok', work.succeeded, 'succeeded'],
      ['bad', work.failed, 'failed'],
      ['warn', work.skipped, 'skipped'],
      ['none', unfinished, 'not finished'],
    ],
    total: Math.max(work.expected, completed),
  };
}

export function checkSummary(attempt: Attempt): StackSummary {
  const checks = checkCounts(attempt.evidence);
  if (!checks)
    return {
      value: 'Not recorded',
      absent: true,
      sub: !attempt.evidence ? 'no evidence' : 'check counters malformed',
    };
  if (!checks.enabled)
    return { value: 'Disabled', absent: true, sub: 'checks turned off' };
  const notes = [
    checks.failed ? `${checks.failed} failed` : '',
    checks.not_applicable ? `${checks.not_applicable} N/A` : '',
  ].filter(Boolean);
  if (!checks.checked)
    return { value: 'None applicable', absent: true, sub: notes.join(', ') };
  return {
    value: `${checks.passed} / ${checks.checked}`,
    sub: notes.length ? notes.join(', ') : 'checks passed',
    parts: [
      ['ok', checks.passed, 'passed'],
      ['bad', checks.failed, 'failed'],
      ['none', checks.not_applicable, 'not applicable'],
    ],
    total: checks.checked + checks.not_applicable,
  };
}

export const opCounts = (attempt: Attempt) =>
  opStatusCounts.safeParse(attempt.evidence?.op_status_counts).data ?? null;

/** The successful calls of the paper's eight branch operations that the attempt measured, and their summed latency. */
export function branchOperations(attempt: Attempt) {
  const counts = opCounts(attempt);
  if (!counts) return null;
  const measured = VERBS.map((verb) => counts[verb.toUpperCase()]).filter(
    (count) => count !== undefined,
  );
  return {
    calls: measured.reduce((sum, count) => sum + count.ok, 0),
    seconds: measured.reduce((sum, count) => sum + count.ok_seconds, 0),
  };
}

/** The successful calls of the eight branch operations in evidence that holds counts without their summed latency. */
export function branchCallCount(evidence: Attempt['evidence']) {
  const counts = record(evidence?.op_status_counts);
  const calls = VERBS.map((verb) => record(counts[verb.toUpperCase()]).ok);
  return calls.some((ok) => typeof ok === 'number')
    ? calls.reduce<number>(
        (sum, ok) => sum + (typeof ok === 'number' ? ok : 0),
        0,
      )
    : null;
}

/** Time spent waiting before a retried call. Worker time leaves it out. */
export const retryWaitSeconds = (attempt: Attempt) =>
  opCounts(attempt)?.API_RETRY_WAIT?.ok_seconds ?? null;

export const PAPER_OUTCOMES = {
  met: 'Correct',
  invariant_failed: 'Failed',
  unsupported: 'Unsupported',
  timed_out: 'Timed out',
  incomplete: 'Incomplete',
  missing: 'Missing',
} as const;
export type PaperOutcome = keyof typeof PAPER_OUTCOMES;

/** Table 5 verdict text: ✓ for correct, ✗ alongside unsuccessful states, neither for unattempted Missing cells. */
export function paperOutcomeText(outcome: PaperOutcome): string {
  if (outcome === 'met') return `✓ ${PAPER_OUTCOMES[outcome]}`;
  if (outcome === 'missing') return PAPER_OUTCOMES[outcome];
  return `✗ ${PAPER_OUTCOMES[outcome]}`;
}

/**
 * The paper's correctness outcome (Table 5): a run is correct (✓) if it completes (status === 'completed'),
 * reports no unsupported operation, evaluates at least one invariant check (checked > 0), and passes every
 * evaluated check (failed === 0, including runs where some invariants are recorded as not_applicable).
 */
export const paperOutcome = (attempt: Attempt): PaperOutcome =>
  evidenceOutcome(attempt.evidence);

/** The paper's correctness outcome of engine evidence, whoever ran the engine. */
export function evidenceOutcome(evidence: Attempt['evidence']): PaperOutcome {
  if (!evidence) return 'missing';
  const checks = checkCounts(evidence),
    status = typeof evidence.status === 'string' ? evidence.status : '';
  if (checks?.failed) return 'invariant_failed';
  if (
    unsupportedOps(evidence).length ||
    status.startsWith('unsupported:') ||
    evidence.workflow_supported === false
  )
    return 'unsupported';
  if (evidence.timed_out === true) return 'timed_out';
  return status === 'completed' &&
    checks?.enabled &&
    checks.checked > 0 &&
    checks.failed === 0
    ? 'met'
    : 'incomplete';
}

/** Archive previews can use only the recorded engine outcome, not runner verification. */
export function timetableSeconds(row: TimetableRow, key: WorkflowKey) {
  if ('attempts' in row) return completion(row, key);
  const run = row.runs.get(key);
  return run && evidenceOutcome(run.evidence) === 'met'
    ? run.elapsed_sec
    : null;
}

export const statusKind = (attempt: Attempt): StatusKind => {
  const status = attempt.outcome.status;
  if (status === 'incomplete' && unsupportedOps(attempt.evidence).length)
    return 'unsupported';
  // A rejection by the leaderboard's own checks is not a database failure.
  return status === 'failed' && paperOutcome(attempt) === 'met'
    ? 'unranked'
    : status;
};
export const outcomeLabel = (attempt: Attempt) =>
  STATUS_LABELS[statusKind(attempt)];

/** The outcome shown when the heatmap and its chart have no time for a cell. */
export function timetableStatus(
  row: TimetableRow,
  key: WorkflowKey,
): { kind: StatusKind; label: string; reason?: string } | null {
  if ('attempts' in row) {
    const attempt = row.attempts[key];
    return {
      kind: statusKind(attempt),
      label: outcomeLabel(attempt),
      reason: attempt.outcome.reasons[0],
    };
  }
  const run = row.runs.get(key);
  if (!run) return null;
  const outcome = evidenceOutcome(run.evidence),
    kind =
      outcome === 'invariant_failed'
        ? 'failed'
        : outcome === 'unsupported'
          ? 'unsupported'
          : outcome === 'timed_out'
            ? 'timed_out'
            : 'incomplete';
  return { kind, label: PAPER_OUTCOMES[outcome] };
}

export const evidenceWorkerTime = (evidence: Attempt['evidence']) =>
  workerTime.safeParse(evidence?.worker_time).data ?? null;

export const analysisWorkerTime = (campaign: MacroRecord, key: WorkflowKey) =>
  evidenceWorkerTime(campaign.attempts[key].evidence);

/** Matches plot_macro_cost.py SPINE_IN_DATA: S5 production spine traffic counts in S5 data ops. */
export const SPINE_IN_DATA: ReadonlySet<WorkflowKey> = new Set(['ops_agent']);

/** Scenario data-operation worker-seconds: includes spine traffic in S5 (ops_agent) only. */
export const scenarioDataWorkerSec = (
  worker: Pick<WorkerTimeEvidence, 'data_sec' | 'spine_sec'>,
  scenario: WorkflowKey,
): number =>
  worker.data_sec + (scenario === 'ops_agent' ? (worker.spine_sec ?? 0) : 0);

/** Recorded engine commit hash on a Macrobenchmark campaign, if present. */
export const macroEngineCommit = (row: MacroRecord): string | null => {
  const commit = row.engine_commit ?? row.engine?.commit;
  return typeof commit === 'string' && commit.trim() ? commit.trim() : null;
};

export type Table4Code = 'N' | 'S' | '—' | '?';
export interface Table4VerbEntry {
  readonly verb: PaperVerb;
  readonly code: Table4Code;
  readonly label: 'Native' | 'Simulated' | 'Unsupported' | 'Not declared';
  readonly raw: string | null;
  readonly note: string | null;
}

/** Table 4 per-operation support filtered strictly to the paper's 8 branch operations (excluding internal log). */
export function table4VerbSupport(
  evidence: Attempt['evidence'],
): readonly Table4VerbEntry[] | null {
  const impl = record(evidence?.implementation),
    verbs = record(impl.verbs),
    notes = record(impl.notes);
  if (!VERBS.some((verb) => typeof verbs[verb] === 'string')) return null;
  return VERBS.map((verb): Table4VerbEntry => {
    const raw = typeof verbs[verb] === 'string' ? verbs[verb] : null,
      lower = raw?.toLowerCase() ?? '',
      note =
        typeof notes[verb] === 'string' && notes[verb].trim()
          ? notes[verb].trim()
          : null;
    if (lower.startsWith('native'))
      return { verb, code: 'N', label: 'Native', raw, note };
    if (lower.startsWith('simulated'))
      return { verb, code: 'S', label: 'Simulated', raw, note };
    if (lower === 'unsupported')
      return { verb, code: '—', label: 'Unsupported', raw, note };
    return { verb, code: '?', label: 'Not declared', raw, note };
  });
}

const STORAGE_SCOPES = new Set<StorageScope>(['database', 'server', 'project']);
const finiteNonNeg = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;

export interface MacroStorageSummary {
  readonly measured: boolean;
  readonly scope: StorageScope | null;
  readonly afterSetup: number | null;
  readonly beforeDelete: number | null;
  readonly afterWorkflow: number | null;
  readonly afterGc: number | null;
  readonly gcStatus: string | null;
}

/**
 * Section 4.3 Macro storage checkpoints. Storage is measured only when after_setup > 0;
 * after_gc is reported only when storage.gc.status === 'OK'; after_cleanup is never reported
 * as branch-deletion storage.
 */
export function macroStorageEvidence(
  evidence: Attempt['evidence'],
): MacroStorageSummary {
  const storage = record(evidence?.storage),
    points =
      storage.points && typeof storage.points === 'object'
        ? record(storage.points)
        : storage,
    afterSetup = finiteNonNeg(points.after_setup),
    measured = afterSetup !== null && afterSetup > 0;
  if (!measured) {
    return {
      measured: false,
      scope: null,
      afterSetup: null,
      beforeDelete: null,
      afterWorkflow: null,
      afterGc: null,
      gcStatus: null,
    };
  }
  const rawScope = storage.scope,
    scope =
      typeof rawScope === 'string' &&
      STORAGE_SCOPES.has(rawScope as StorageScope)
        ? (rawScope as StorageScope)
        : null,
    gc = record(storage.gc),
    gcStatus = typeof gc.status === 'string' ? gc.status : null,
    afterGc = gcStatus === 'OK' ? finiteNonNeg(points.after_gc) : null;
  return {
    measured: true,
    scope,
    afterSetup,
    beforeDelete: finiteNonNeg(points.before_delete),
    afterWorkflow: finiteNonNeg(points.after_workflow),
    afterGc,
    gcStatus,
  };
}

export const campaignSlots = (
  campaigns: readonly MacroRecord[],
  hostKey: (campaign: MacroRecord) => string,
): ReadonlyMap<string, readonly MacroRecord[]> =>
  group(
    campaigns,
    (campaign) =>
      `${campaign.folder}/${campaign.machine}/${hostKey(campaign)}/${macroComparisonKey(campaign)}`,
  );

/** Campaigns per comparison group, the largest group first. */
export const groupsOf = (
  campaigns: readonly MacroRecord[],
): readonly MacroGroup[] =>
  groups(campaigns, (campaign) => campaign.group)
    .map(([group, rows]) => ({ group, rows }))
    .sort(
      (a, b) => b.rows.length - a.rows.length || a.group.localeCompare(b.group),
    );

/** One workflow's shown times, fastest first, with competition ranks. */
export function groupStats<Row extends TimetableRow>(
  rows: readonly Row[],
  key: WorkflowKey,
) {
  const timed = rows
    .flatMap((campaign) => {
      const time = timetableSeconds(campaign, key);
      return time === null ? [] : [{ campaign, time }];
    })
    .sort((a, b) => a.time - b.time);
  return {
    timed,
    fastest: timed[0]?.time ?? null,
    rank: ranksBy(
      timed,
      (entry) => entry.time,
      (entry) => entry.campaign,
    ),
  };
}

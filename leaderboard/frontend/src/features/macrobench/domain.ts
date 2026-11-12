import { macroComparisonKey } from '../../domain/host';
import type {
  Attempt,
  CheckCounts,
  CheckResult,
  MacroGroup,
  MacroRecord,
  OperationCounts,
  StackSummary,
  WorkCounts,
  WorkerTime,
  WorkflowKey,
} from './types';

export const WORKFLOW_KEYS = [
  'rl_env',
  'context_mgmt',
  'multi_agent',
  'dev_agent',
  'ops_agent',
  'data_agent',
] as const;
export const SCENARIOS: Readonly<Record<WorkflowKey, string>> = {
  rl_env: 'S1 Agentic RL environment',
  context_mgmt: 'S2 Agent context management',
  multi_agent: 'S3 Multi-agent collaboration',
  dev_agent: 'S4 Agentic development',
  ops_agent: 'S5 Operations agent',
  data_agent: 'S6 Data agent',
};
export const STATUS = {
  verified: { label: 'Correct', glyph: ['M4.7 8.3l2.2 2.2 4.4-4.6'] },
  incomplete: { label: 'Incomplete', glyph: [], half: true },
  failed: { label: 'Failed', glyph: ['M5.6 5.6l4.8 4.8m0-4.8l-4.8 4.8'] },
  timed_out: { label: 'Timed out', glyph: ['M8 5.2V8l1.9 1.3'], ring: true },
  not_applicable: { label: 'Not applicable', glyph: ['M5.2 8h5.6'] },
} as const;
export const STATUS_RULES = {
  verified:
    'Every planned work unit succeeded, every applicable check passed, nothing was skipped or unsupported. Only this state has a time.',
  incomplete:
    'Work was skipped or degraded. A workflow that reports an unsupported operation is labeled Unsupported, as in the paper.',
  failed: 'Setup, a worker, an operation or a correctness check failed.',
  timed_out:
    'The deadline ended the attempt; its partial time is in the details only.',
} as const;
export const VERBS = [
  'branch',
  'commit',
  'diff',
  'merge',
  'rebase',
  'revert',
  'reset',
  'delete',
] as const;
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
export const counter = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
export const duration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
export const statusOf = (campaign: MacroRecord, key: WorkflowKey) =>
  campaign.attempts[key].outcome.status;
export const completion = (
  campaign: MacroRecord,
  key: WorkflowKey,
): number | null =>
  campaign.attempts[key].outcome.status === 'verified' &&
  typeof campaign.attempts[key].outcome.completion_sec === 'number'
    ? (campaign.attempts[key].outcome.completion_sec ?? null)
    : null;
export const coverageText = (
  campaign: MacroRecord,
  keys: readonly WorkflowKey[] = WORKFLOW_KEYS,
) =>
  `${keys.filter((key) => statusOf(campaign, key) === 'verified').length} of ${keys.length} workflows correct`;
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
export const outcomeLabel = (attempt: Attempt) =>
  attempt.outcome.status === 'incomplete' &&
  unsupportedOps(attempt.evidence).length
    ? 'Unsupported'
    : STATUS[attempt.outcome.status].label;

export function workCounts(evidence: Attempt['evidence']): WorkCounts | null {
  const work = record(evidence?.work);
  const { expected, succeeded, failed, skipped } = work;
  return counter(expected) &&
    counter(succeeded) &&
    counter(failed) &&
    counter(skipped) &&
    expected > 0 &&
    succeeded + failed + skipped <= expected
    ? { expected, succeeded, failed, skipped }
    : null;
}

export function checkResults(
  invariants: unknown,
): readonly CheckResult[] | null {
  const results = record(invariants).results;
  if (!Array.isArray(results)) return null;
  const checked: CheckResult[] = [];
  for (const value of results) {
    const result = record(value);
    if (
      typeof result.name !== 'string' ||
      !(
        result.passed === true ||
        result.passed === false ||
        result.passed === null
      )
    )
      return null;
    checked.push({
      name: result.name,
      passed: result.passed,
      ...(typeof result.detail === 'string' ? { detail: result.detail } : {}),
    });
  }
  return checked;
}

export function checkCounts(evidence: Attempt['evidence']): CheckCounts | null {
  const invariants = record(evidence?.invariants),
    results = checkResults(invariants);
  const { enabled, checked, passed, failed, not_applicable } = invariants;
  if (
    !results ||
    typeof enabled !== 'boolean' ||
    !counter(checked) ||
    !counter(passed) ||
    !counter(failed) ||
    !counter(not_applicable) ||
    checked !== passed + failed
  )
    return null;
  const total = checked + not_applicable;
  const tally = { passed: 0, failed: 0, not_applicable: 0 };
  for (const result of results)
    tally[
      result.passed === true
        ? 'passed'
        : result.passed === false
          ? 'failed'
          : 'not_applicable'
    ] += 1;
  const valid =
    results.length === Math.min(total, 400) &&
    (['passed', 'failed', 'not_applicable'] as const).every((key) =>
      total <= 400
        ? tally[key] === invariants[key]
        : tally[key] <= Number(invariants[key]),
    );
  return valid
    ? { enabled, checked, passed, failed, not_applicable, results }
    : null;
}

export function workSummary(attempt: Attempt): StackSummary {
  const work = workCounts(attempt.evidence);
  if (!work)
    return {
      value: 'Not recorded',
      absent: true,
      sub: !attempt.evidence ? 'no evidence' : 'work counters malformed',
    };
  const unfinished =
    work.expected - work.succeeded - work.failed - work.skipped;
  const notes = [
    work.failed ? `${work.failed} failed` : '',
    work.skipped ? `${work.skipped} skipped` : '',
    unfinished ? `${unfinished} not finished` : '',
  ].filter(Boolean);
  return {
    value: `${work.succeeded} / ${work.expected}`,
    sub: notes.length ? notes.join(' · ') : 'work units',
    parts: [
      ['ok', work.succeeded, 'succeeded'],
      ['bad', work.failed, 'failed'],
      ['warn', work.skipped, 'skipped'],
      ['none', unfinished, 'not finished'],
    ],
    total: work.expected,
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
    return { value: 'None applicable', absent: true, sub: notes.join(' · ') };
  return {
    value: `${checks.passed} / ${checks.checked}`,
    sub: notes.length ? notes.join(' · ') : 'checks passed',
    parts: [
      ['ok', checks.passed, 'passed'],
      ['bad', checks.failed, 'failed'],
      ['none', checks.not_applicable, 'not applicable'],
    ],
    total: checks.checked + checks.not_applicable,
  };
}

export function opCounts(
  attempt: Attempt,
): Readonly<Record<string, OperationCounts>> | null {
  if (
    !attempt.evidence?.op_status_counts ||
    typeof attempt.evidence.op_status_counts !== 'object'
  )
    return null;
  const counts: Record<string, OperationCounts> = {};
  for (const [key, value] of Object.entries(
    attempt.evidence.op_status_counts,
  )) {
    const count = record(value),
      { ok, failed, unsupported, ok_seconds } = count;
    if (
      !counter(ok) ||
      !counter(failed) ||
      !counter(unsupported) ||
      !duration(ok_seconds)
    )
      return null;
    counts[key] = { ok, failed, unsupported, ok_seconds };
  }
  return counts;
}

export function analysisWorkerTime(
  campaign: MacroRecord,
  key: WorkflowKey,
): WorkerTime | null {
  const { branch_sec, data_sec, total_sec } = record(
    campaign.attempts[key].evidence?.worker_time,
  );
  return duration(branch_sec) && duration(data_sec) && duration(total_sec)
    ? { branch_sec, data_sec, total_sec }
    : null;
}

export function analysisValues(
  campaign: MacroRecord,
  key: WorkflowKey,
  workerBased: boolean,
) {
  const completed = statusOf(campaign, key) === 'verified';
  const counts = completed ? opCounts(campaign.attempts[key]) : null;
  const worker = completed ? analysisWorkerTime(campaign, key) : null;
  return {
    branch: workerBased
      ? (worker?.branch_sec ?? null)
      : counts && Object.keys(counts).length
        ? VERBS.reduce(
            (sum, verb) => sum + (counts[verb.toUpperCase()]?.ok_seconds ?? 0),
            0,
          )
        : null,
    data: workerBased
      ? (worker?.data_sec ?? null)
      : (counts?.EXEC?.ok_seconds ?? null),
    elapsed: completion(campaign, key),
    missing: completed ? 'Not recorded' : outcomeLabel(campaign.attempts[key]),
  };
}

export function campaignSlots(
  campaigns: readonly MacroRecord[],
  hostKey: (campaign: MacroRecord) => string,
): ReadonlyMap<string, readonly MacroRecord[]> {
  const slots = new Map<string, MacroRecord[]>();
  for (const campaign of campaigns) {
    const key = `${campaign.folder}/${campaign.machine}/${hostKey(campaign)}/${macroComparisonKey(campaign)}`;
    const slot = slots.get(key) ?? [];
    slot.push(campaign);
    slots.set(key, slot);
  }
  return slots;
}

export function groupsOf(
  campaigns: readonly MacroRecord[],
): readonly MacroGroup[] {
  const groups = new Map<string, MacroRecord[]>();
  for (const campaign of campaigns) {
    const rows = groups.get(campaign.group) ?? [];
    rows.push(campaign);
    groups.set(campaign.group, rows);
  }
  return [...groups]
    .map(([group, rows]) => ({ group, rows }))
    .sort(
      (a, b) => b.rows.length - a.rows.length || a.group.localeCompare(b.group),
    );
}

export function groupStats(group: MacroGroup, key: WorkflowKey) {
  const timed = group.rows
    .flatMap((campaign) => {
      const time = completion(campaign, key);
      return time === null ? [] : [{ c: campaign, t: time }];
    })
    .sort((a, b) => a.t - b.t);
  const rank = new Map<MacroRecord, number>();
  timed.forEach((value, index) =>
    rank.set(
      value.c,
      index && timed[index - 1]?.t === value.t
        ? rank.get(timed[index - 1]!.c)!
        : index + 1,
    ),
  );
  return { timed, fastest: timed[0]?.t ?? null, rank };
}

import type { ReactNode } from 'react';
import { MetaGrid } from '../../components/meta';
import { DetailTable } from '../../components/detail-table';
import { StatusChip } from '../../components/status';
import { fixed, fmt, formatBytes, seconds } from '../../domain/format';
import { STATUS_LABELS } from '../../domain/status';
import {
  attemptSeconds,
  branchOperations,
  checkCounts,
  checkResults,
  checkSummary,
  duration,
  ENDINGS,
  macroStorageEvidence,
  paperOutcome,
  paperOutcomeText,
  record,
  retryWaitSeconds,
  STATEMENT_ROWS,
  statusKind,
  table4VerbSupport,
  unsupportedOps,
  VERBS,
  workCounts,
  workSummary,
} from './domain';
import type { Attempt, StackSummary } from './types';

const scalar = (value: unknown): string =>
  value === undefined || value === null
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
const timeOf = (value: unknown) =>
  duration(value) ? seconds(value) : 'Not recorded';
const workerTimeOf = (value: unknown) =>
  duration(value) ? `${fixed(value)} worker-sec` : 'Not recorded';
const tallyOf = (value: unknown) =>
  value && typeof value === 'object'
    ? Object.entries(value)
        .map(([key, count]) => `${key} ×${scalar(count)}`)
        .join(', ') || 'none'
    : 'malformed, not a tally';
const observed = (value: unknown) => {
  const count = record(value);
  return (
    [
      count.ok ? `${scalar(count.ok)} ok` : '',
      count.failed ? `${scalar(count.failed)} failed` : '',
      count.unsupported ? `${scalar(count.unsupported)} unsupported` : '',
    ]
      .filter(Boolean)
      .join(', ') || 'not exercised'
  );
};

export function Meta({
  items,
}: {
  items: readonly (readonly [string, unknown])[];
}) {
  return (
    <MetaGrid
      items={items
        .filter(
          ([, value]) => value !== null && value !== undefined && value !== '',
        )
        .map(([label, value]): [string, ReactNode] => [label, scalar(value)])}
    />
  );
}

export function Disclosure({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <details className="inline-more">
      <summary>{title}</summary>
      {children}
    </details>
  );
}

function StackBar({ summary, what }: { summary: StackSummary; what: string }) {
  return (
    <div className="stack">
      <p className="stack-line">
        <strong className={summary.absent ? 'cell-absent' : 'metric-value'}>
          {summary.value}
        </strong>
        <span className="row-meta">{summary.sub}</span>
      </p>
      {summary.parts && (
        <div
          className="stack-bar"
          role="img"
          aria-label={`${what}: ${summary.parts
            .filter(([, count]) => count)
            .map(([, count, word]) => `${count} ${word}`)
            .join(', ')} of ${summary.total}`}
        >
          {summary.parts
            .filter(([, count]) => count)
            .map(([kind, count]) => (
              <span
                key={kind}
                className={`stack-seg seg-${kind}`}
                style={{ flexGrow: count }}
              />
            ))}
        </div>
      )}
    </div>
  );
}

function CheckEvidence({ attempt }: { attempt: Attempt }) {
  const evidence = attempt.evidence ?? {},
    invariants = record(evidence.invariants),
    results = checkResults(invariants);
  if (!evidence.invariants || typeof evidence.invariants !== 'object')
    return (
      <p className="fine">
        {evidence.invariants === undefined || evidence.invariants === null
          ? 'No correctness-check evidence.'
          : 'Correctness-check evidence is not a record; shown in the raw summary only.'}
      </p>
    );
  return (
    <>
      {!checkCounts(evidence) && (
        <p className="notice">
          {results
            ? 'Check counts are malformed or disagree with the listed results; shown as recorded.'
            : 'Check results are not a list of records; the counts are shown as recorded.'}
        </p>
      )}
      <Disclosure
        title={`Every check (${results ? results.length : 'unlisted'})`}
      >
        <Meta
          items={[
            [
              'Enabled',
              invariants.enabled === true
                ? 'yes'
                : invariants.enabled === false
                  ? 'no'
                  : scalar(invariants.enabled),
            ],
            ['Passed', invariants.passed],
            ['Failed', invariants.failed],
            ['Not applicable', invariants.not_applicable],
          ]}
        />
        {results && results.length > 0 && (
          <DetailTable
            label="Correctness checks"
            className="check-table"
            head={['Check', 'Result', 'Detail']}
          >
            {results.map((result, index) => (
              <tr key={`${result.name}-${index}`}>
                <th scope="row">{result.name}</th>
                <td>
                  <StatusChip
                    kind={
                      result.passed === true
                        ? 'verified'
                        : result.passed === false
                          ? 'failed'
                          : 'not_applicable'
                    }
                    word={
                      result.passed === true
                        ? 'passed'
                        : result.passed === false
                          ? 'failed'
                          : 'not applicable'
                    }
                  />
                </td>
                <td>{result.detail ?? ''}</td>
              </tr>
            ))}
          </DetailTable>
        )}
      </Disclosure>
    </>
  );
}

function OperationEvidence({ attempt }: { attempt: Attempt }) {
  const evidence = attempt.evidence ?? {},
    counts = record(evidence.op_status_counts),
    table4 = table4VerbSupport(evidence),
    capabilities = record(evidence.capabilities),
    exec = record(counts.EXEC);
  const worker = record(evidence.worker_time),
    storage = macroStorageEvidence(evidence);
  const unsupported = unsupportedOps(evidence);
  return (
    <>
      {!unsupported.length && (
        <p className="fine">
          {VERBS.filter((verb) => record(counts[verb.toUpperCase()]).ok).length}{' '}
          of {VERBS.length} branch operations exercised successfully.
        </p>
      )}
      <Disclosure title="Operations, SQL breakdown and metrics">
        {table4 && (
          <p className="fine">
            Recorded adapter support: N = Native, S = Simulated as declared by
            the adapter. Engines whose native primitive differs from the
            benchmark’s operation semantics are marked with †.
          </p>
        )}
        <DetailTable
          label="Recorded adapter support (8 branch ops): declared implementation and observed outcomes"
          className="ops-table"
          head={[
            'Operation',
            'Recorded adapter support',
            'Observed',
            'OK time',
          ]}
        >
          {VERBS.map((verb) => {
            const count = record(counts[verb.toUpperCase()]),
              entry = table4?.find((item) => item.verb === verb),
              declared = entry
                ? entry.code === 'N' || entry.code === 'S'
                  ? entry.code
                  : entry.label
                : verb in capabilities
                  ? capabilities[verb]
                    ? 'Supported'
                    : 'Unsupported'
                  : 'Not declared';
            return (
              <tr key={verb}>
                <th scope="row">{verb}</th>
                <td>{entry?.note ? `${declared}, ${entry.note}` : declared}</td>
                <td>{observed(count)}</td>
                <td>{count.ok ? timeOf(count.ok_seconds) : '—'}</td>
              </tr>
            );
          })}
        </DetailTable>
        <p className="fine">
          Data operations (exec): {observed(exec)}
          {exec.ok ? `, ${timeOf(exec.ok_seconds)} of OK time` : ''}. The rows
          below are the SQL and connect breakdown inside those operations and
          are not added again.
        </p>
        {Object.keys(STATEMENT_ROWS).some((key) => counts[key]) && (
          <DetailTable
            label="SQL and connect breakdown inside EXEC"
            className="ops-table"
            head={['Inside EXEC', 'Observed', 'OK time']}
          >
            {Object.entries(STATEMENT_ROWS)
              .filter(([key]) => counts[key])
              .map(([key, label]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  <td>{observed(counts[key])}</td>
                  <td>
                    {record(counts[key]).ok
                      ? timeOf(record(counts[key]).ok_seconds)
                      : '—'}
                  </td>
                </tr>
              ))}
          </DetailTable>
        )}
        {(Array.isArray(evidence.unsupported_ops)
          ? evidence.unsupported_ops.length > 0
          : evidence.unsupported_ops != null) && (
          <p className="notice">
            Unsupported:{' '}
            {Array.isArray(evidence.unsupported_ops)
              ? evidence.unsupported_ops.map(String).join(', ')
              : `${JSON.stringify(evidence.unsupported_ops)} (not a list; kept as recorded)`}
          </p>
        )}
        {evidence.worker_time !== null &&
          typeof evidence.worker_time === 'object' && (
            <>
              <Meta
                items={[
                  [
                    'Branch operation worker time (includes connection switches)',
                    workerTimeOf(worker.branch_sec),
                  ],
                  [
                    'Data operation worker time (SQL statements)',
                    workerTimeOf(worker.data_sec),
                  ],
                  ['Total worker time', workerTimeOf(worker.total_sec)],
                  [
                    'Spine time',
                    duration(worker.spine_sec)
                      ? workerTimeOf(worker.spine_sec)
                      : null,
                  ],
                  [
                    'Retry waits (excluded from worker time)',
                    duration(retryWaitSeconds(attempt))
                      ? workerTimeOf(retryWaitSeconds(attempt))
                      : null,
                  ],
                ]}
              />
              <p className="fine">
                Worker-seconds sum branch and data operation latencies across
                concurrent workers (excluding retry waits and S3/S4/S6
                background spine traffic), so they can exceed wall-clock elapsed
                time. End-to-end breakdowns and scenario rankings add S5 spine
                traffic to S5 data ops.
              </p>
            </>
          )}
        <Meta
          items={
            storage.measured
              ? [
                  ['Storage scope', storage.scope ?? 'Not recorded'],
                  [
                    'Storage after setup',
                    formatBytes(storage.afterSetup) ?? 'Not measured',
                  ],
                  [
                    'Storage before branch deletion',
                    formatBytes(storage.beforeDelete) ?? 'Not measured',
                  ],
                  [
                    evidence.status === 'completed'
                      ? 'Storage after branch deletion'
                      : 'Storage at run exit',
                    formatBytes(storage.afterWorkflow) ?? 'Not measured',
                  ],
                  [
                    'Storage after GC',
                    storage.afterGc !== null
                      ? (formatBytes(storage.afterGc) ?? 'Not measured')
                      : storage.gcStatus
                        ? `Not measured (GC ${storage.gcStatus})`
                        : 'Not measured',
                  ],
                ]
              : [['Storage', 'Not measured']]
          }
        />
        {Array.isArray(evidence.stalls) &&
          evidence.stalls
            .filter((stall) => stall && typeof stall === 'object')
            .map((stall, index) => {
              const item = record(stall),
                elapsed = item.elapsed_sec ?? item.duration_sec;
              return (
                <p className="notice" key={index}>
                  Stall: {scalar(item.op) || 'op'} took{' '}
                  {typeof elapsed === 'number'
                    ? seconds(elapsed)
                    : scalar(elapsed)}
                  {typeof evidence.op_stall_sec === 'number'
                    ? ` (threshold ${seconds(evidence.op_stall_sec)})`
                    : ''}
                </p>
              );
            })}
        {Array.isArray(evidence.backend_observations)
          ? evidence.backend_observations
              .filter(
                (observation): observation is string =>
                  typeof observation === 'string',
              )
              .map((observation, index) => (
                <p key={index} className="fine">
                  Observation: {observation}
                </p>
              ))
          : Object.entries(record(evidence.backend_observations)).map(
              ([key, value]) => (
                <p key={key} className="fine">
                  Observation ({key}): {scalar(value)}
                </p>
              ),
            )}
        {evidence.metrics !== null && typeof evidence.metrics === 'object' && (
          <Meta
            items={Object.entries(record(evidence.metrics))
              .filter(([, value]) => typeof value !== 'object')
              .map(([key, value]) => [
                key,
                typeof value === 'number' ? Number(value.toFixed(4)) : value,
              ])}
          />
        )}
      </Disclosure>
    </>
  );
}

export function AttemptBody({ attempt }: { attempt: Attempt }) {
  const evidence = attempt.evidence ?? {},
    child = attempt.child,
    work = record(evidence.work),
    failed = record(evidence.failed_verbs),
    errors = Array.isArray(evidence.worker_errors)
      ? evidence.worker_errors
      : null;
  const unsupported = unsupportedOps(evidence),
    status = attempt.outcome.status,
    timed = attemptSeconds(attempt),
    kind = statusKind(attempt),
    checks = checkCounts(attempt.evidence),
    completedWithFailedChecks =
      evidence.status === 'completed' && (checks?.failed ?? 0) > 0,
    branch = branchOperations(attempt);
  const facts: readonly (readonly [string, ReactNode, string])[] = [
    [
      'Status',
      timed !== null ? (
        <StatusChip kind="verified" />
      ) : (
        <span className={`status-chip status-${kind}`}>
          <span className="outcome-mark outcome-fail" aria-hidden="true">
            ✗
          </span>
          <span className="status-word">{STATUS_LABELS[kind]}</span>
        </span>
      ),
      timed !== null ? 'Correct (✓)' : '',
    ],
    [
      'Correctness',
      paperOutcomeText(paperOutcome(attempt)),
      'Correctness criteria: completed with no unsupported operations and zero failed invariant checks',
    ],
    [
      'Runner audit',
      status === 'verified' ? 'Passed' : 'Flagged',
      status === 'verified'
        ? 'Work counts, operation accounting, and evidence checks passed'
        : (attempt.outcome.reasons[0] ?? 'Flagged by runner audit'),
    ],
    [
      'Wall-clock elapsed time',
      timed !== null ? timeOf(timed) : '—',
      timed !== null
        ? 'Wall-clock elapsed time. Includes stopping background traffic.'
        : typeof attempt.outcome.elapsed_sec !== 'number'
          ? 'No elapsed time recorded'
          : completedWithFailedChecks
            ? `Completed in ${seconds(attempt.outcome.elapsed_sec)} (unranked, failed checks)`
            : `Partial elapsed ${seconds(attempt.outcome.elapsed_sec)}, not a full run`,
    ],
    ...(unsupported.length
      ? [
          [
            'Unsupported operations',
            unsupported.join(', '),
            'Recorded by this scenario attempt',
          ] as const,
        ]
      : []),
  ];
  return (
    <div className="why-body">
      <dl className="outcome">
        {facts.map(([term, value, note]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>
              {typeof value === 'string' ? (
                <span className="outcome-value">{value}</span>
              ) : (
                value
              )}
              <span className="row-meta">{note}</span>
            </dd>
          </div>
        ))}
      </dl>
      {attempt.outcome.reasons.length > 1 && (
        <ul className="attempt-reasons">
          {attempt.outcome.reasons.slice(1).map((reason, index) => (
            <li key={index}>{reason}</li>
          ))}
        </ul>
      )}
      <div className="stacks">
        <div>
          <h4>Branch operations measured</h4>
          <StackBar
            summary={
              branch
                ? {
                    value: fmt(branch.calls),
                    sub: `successful calls · OK call time (8 branch operations): ${fixed(branch.seconds)} s`,
                  }
                : {
                    value: 'Not recorded',
                    absent: true,
                    sub: 'no operation counts',
                  }
            }
            what="Branch operations measured"
          />
        </div>
        <div>
          <h4>Logical work</h4>
          <StackBar summary={workSummary(attempt)} what="Logical work" />
        </div>
        <div>
          <h4>Invariant checks</h4>
          <StackBar summary={checkSummary(attempt)} what="Invariant checks" />
        </div>
      </div>
      {evidence.work != null && !workCounts(evidence) && (
        <p className="notice">
          Work counters are malformed; shown as recorded.
        </p>
      )}
      <Disclosure title="Execution diagnostics">
        <Meta
          items={[
            ...(workCounts(evidence)
              ? []
              : ([
                  ['Expected units', work.expected],
                  ['Succeeded', work.succeeded],
                  ['Failed', work.failed],
                  ['Skipped', work.skipped],
                ] as const)),
            ['Worker errors', errors ? errors.length : 'malformed, not a list'],
            ['Unexplained failed operations', tallyOf(failed.unexpected)],
            ['Expected or recovered failures', tallyOf(failed.expected)],
            ['Child status', evidence.status],
            [
              'Elapsed',
              typeof attempt.outcome.elapsed_sec === 'number'
                ? seconds(attempt.outcome.elapsed_sec)
                : null,
            ],
          ]}
        />
      </Disclosure>
      {errors?.map((error, index) => (
        <p className="notice" key={index}>
          {error && typeof error === 'object'
            ? `Worker ${scalar(record(error).worker)}, item ${scalar(record(error).item)}: ${scalar(record(error).error)}`
            : `Worker error entry is not a record: ${JSON.stringify(error)}`}
        </p>
      ))}
      <CheckEvidence attempt={attempt} />
      <OperationEvidence attempt={attempt} />
      <Disclosure title="Attempt record">
        <Meta
          items={[
            ['Attempt', attempt.attempt_id],
            ['Date', attempt.date],
            ['Workload identity SHA-256', attempt.config_sha256],
            ['Base config SHA-256', attempt.base_config_sha256],
            [
              'Child ended',
              child
                ? `${child.ended}${child.exit_code === null ? '' : ` (exit code ${child.exit_code})`}`
                : 'no record',
            ],
            [
              'Runtime cap',
              child
                ? `${child.deadline_sec}s${ENDINGS[child.ended] ? `, ${ENDINGS[child.ended]}` : ''}`
                : null,
            ],
            ['Launch error', child?.error],
            ['Seed', evidence.seed],
          ]}
        />
        {child?.log_tail && (
          <>
            <p className="fine">Last lines of the child log</p>
            <pre
              className="log-tail"
              tabIndex={0}
              aria-label="Last lines of the child log"
            >
              {child.log_tail}
            </pre>
          </>
        )}
        <a
          className="text-link"
          href={attempt.source}
          target="_blank"
          rel="noopener"
        >
          Raw attempt JSON{' '}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      </Disclosure>
    </div>
  );
}

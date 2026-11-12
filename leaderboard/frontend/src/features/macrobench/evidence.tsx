import { useState, type ReactNode } from 'react';
import { useApp } from '../../app/context';
import { MetaGrid, ScrollRegion } from '../../components/ui';
import type { MatrixColumn } from '../../components/matrix';
import { gib, ordinal, PROFILE_LABELS, seconds } from '../../domain/format';
import {
  checkCounts,
  checkResults,
  checkSummary,
  coverageText,
  duration,
  ENDINGS,
  groupStats,
  outcomeLabel,
  record,
  STATEMENT_ROWS,
  STATUS,
  unsupportedOps,
  VERBS,
  workCounts,
  workSummary,
} from './domain';
import { workflow } from './definitions';
import {
  getMacroSelection,
  getWorkflowKeys,
  scenarioName,
  selectedWorkflowKey,
} from './model';
import type { Attempt, MacroRecord, StackSummary, Status } from './types';

const scalar = (value: unknown): string =>
  value === undefined || value === null
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
const timeOf = (value: unknown) =>
  duration(value) ? seconds(value) : 'Not recorded';
const bytes = (value: unknown, digits: number) =>
  typeof value === 'number' ? gib(value, digits) : null;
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
      .join(' · ') || 'not exercised'
  );
};

function Meta({ items }: { items: readonly (readonly [string, unknown])[] }) {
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

export function StatusIcon({ status }: { status: Status }) {
  const info = STATUS[status];
  return (
    <svg
      className="status-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="8" r="8" className="status-disc" />
      {'half' in info && (
        <>
          <circle cx="8" cy="8" r="4.2" className="status-glyph" />
          <path d="M8 3.8a4.2 4.2 0 0 0 0 8.4z" className="status-fill" />
        </>
      )}
      {'ring' in info && (
        <circle cx="8" cy="8" r="4.6" className="status-glyph" />
      )}
      {info.glyph.map((path) => (
        <path key={path} d={path} className="status-glyph" />
      ))}
    </svg>
  );
}

export function StatusChip({
  status,
  word = STATUS[status].label,
}: {
  status: Status;
  word?: string;
}) {
  return (
    <span className={`status-chip status-${status}`}>
      <StatusIcon status={status} />
      <span className="status-word">{word}</span>
    </span>
  );
}

function Disclosure({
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
          <ScrollRegion label="Correctness checks">
            <table
              className="detail-table check-table"
              aria-label="Correctness checks"
            >
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Result</th>
                  <th scope="col">Detail</th>
                </tr>
              </thead>
              <tbody>
                {results.map((result, index) => (
                  <tr key={`${result.name}-${index}`}>
                    <th scope="row">{result.name}</th>
                    <td>
                      <StatusChip
                        status={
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
              </tbody>
            </table>
          </ScrollRegion>
        )}
      </Disclosure>
    </>
  );
}

function OperationEvidence({ attempt }: { attempt: Attempt }) {
  const evidence = attempt.evidence ?? {},
    counts = record(evidence.op_status_counts),
    implementation = record(record(evidence.implementation).verbs),
    capabilities = record(evidence.capabilities),
    notes = record(record(evidence.implementation).notes),
    exec = record(counts.EXEC);
  const worker = record(evidence.worker_time),
    storage = record(evidence.storage),
    points =
      storage.points && typeof storage.points === 'object'
        ? record(storage.points)
        : storage;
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
        <ScrollRegion label="Branch operations: declared implementation and observed outcomes">
          <table
            className="detail-table ops-table"
            aria-label="Branch operations: declared implementation and observed outcomes"
          >
            <thead>
              <tr>
                <th scope="col">Operation</th>
                <th scope="col">Declared</th>
                <th scope="col">Observed</th>
                <th scope="col">OK time</th>
              </tr>
            </thead>
            <tbody>
              {VERBS.map((verb) => {
                const count = record(counts[verb.toUpperCase()]),
                  declared =
                    implementation[verb] ||
                    (verb in capabilities
                      ? capabilities[verb]
                        ? 'supported'
                        : 'unsupported'
                      : 'not declared');
                return (
                  <tr key={verb}>
                    <th scope="row">{verb}</th>
                    <td>
                      {notes[verb]
                        ? `${scalar(declared)} · ${scalar(notes[verb])}`
                        : scalar(declared)}
                    </td>
                    <td>{observed(count)}</td>
                    <td>{count.ok ? timeOf(count.ok_seconds) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollRegion>
        <p className="fine">
          Data operations (exec): {observed(exec)}
          {exec.ok ? `, ${timeOf(exec.ok_seconds)} of OK time` : ''}. The rows
          below are the SQL and connect breakdown inside those operations and
          are not added again.
        </p>
        {Object.keys(STATEMENT_ROWS).some((key) => counts[key]) && (
          <ScrollRegion label="SQL and connect breakdown inside EXEC">
            <table
              className="detail-table ops-table"
              aria-label="SQL and connect breakdown inside EXEC"
            >
              <thead>
                <tr>
                  <th scope="col">Inside EXEC</th>
                  <th scope="col">Observed</th>
                  <th scope="col">OK time</th>
                </tr>
              </thead>
              <tbody>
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
              </tbody>
            </table>
          </ScrollRegion>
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
            <Meta
              items={[
                [
                  'Branch operation worker time (includes connection switches)',
                  timeOf(worker.branch_sec),
                ],
                [
                  'Data operation worker time (SQL statements)',
                  timeOf(worker.data_sec),
                ],
                ['Total worker time', timeOf(worker.total_sec)],
                [
                  'Spine time (not in worker time)',
                  duration(worker.spine_sec) ? seconds(worker.spine_sec) : null,
                ],
              ]}
            />
          )}
        {evidence.storage !== null && typeof evidence.storage === 'object' && (
          <Meta
            items={[
              [
                'Storage scope',
                typeof storage.scope === 'string' ? storage.scope : null,
              ],
              ['Storage after setup', bytes(points.after_setup, 2)],
              ['Storage after workflow', bytes(points.after_workflow, 2)],
              ['Storage after GC', bytes(points.after_gc, 2)],
              ['GC status', record(storage.gc).status],
              ['Storage before cleanup', bytes(points.before_cleanup, 2)],
              ['Storage after cleanup', bytes(points.after_cleanup, 2)],
              ['Retained delta', bytes(evidence.storage_delta_bytes, 2)],
            ]}
          />
        )}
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
    status = attempt.outcome.status;
  const facts: readonly (readonly [string, ReactNode, string])[] = [
    [
      'Status',
      <StatusChip status={status} word={outcomeLabel(attempt)} />,
      status === 'verified' ? 'All required work verified' : '',
    ],
    [
      'Completion time',
      status === 'verified' ? timeOf(attempt.outcome.completion_sec) : '—',
      status === 'verified'
        ? 'Wall-clock elapsed time. Includes stopping background traffic. Excludes setup and cleanup.'
        : typeof attempt.outcome.elapsed_sec !== 'number'
          ? 'No elapsed time recorded'
          : `Partial elapsed ${seconds(attempt.outcome.elapsed_sec)}, not a completion time`,
    ],
    [
      'Setup time',
      timeOf(attempt.outcome.setup_sec),
      'Schema and seed data, before the clock starts',
    ],
    ...(unsupported.length
      ? [
          [
            'Unsupported operations',
            unsupported.join(', '),
            'Recorded by this workflow attempt',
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
          <h4>Work units</h4>
          <StackBar summary={workSummary(attempt)} what="Work units" />
        </div>
        <div>
          <h4>Correctness checks</h4>
          <StackBar summary={checkSummary(attempt)} what="Correctness checks" />
        </div>
      </div>
      {evidence.work != null && !workCounts(evidence) && (
        <p className="notice">
          Work counters are malformed or disagree with each other; shown as
          recorded.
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
                ? `${child.deadline_sec}s${ENDINGS[child.ended] ? ` · ${ENDINGS[child.ended]}` : ''}`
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

function CampaignDetails({
  campaign: initial,
  opener,
  selection,
}: {
  campaign: MacroRecord;
  opener: HTMLElement;
  selection?: MatrixColumn<MacroRecord> | null;
}) {
  const app = useApp(),
    [campaign, setCampaign] = useState(initial);
  const { slots, group } = getMacroSelection(app.bootstrap, app.state),
    keys = getWorkflowKeys(app.bootstrap);
  const comparison = group.rows.includes(campaign)
    ? group
    : { ...group, rows: [campaign] };
  const selected = selectedWorkflowKey(keys, selection?.id, app.state.rank);
  const stats = groupStats(comparison, selected),
    rank = stats.rank.get(campaign),
    time =
      campaign.attempts[selected].outcome.status === 'verified'
        ? campaign.attempts[selected].outcome.completion_sec
        : null;
  const attempt = campaign.attempts[selected];
  const others =
    [...slots.values()].find((slot) => slot.includes(campaign)) ?? [];
  const provenance: readonly (readonly [string, unknown])[] = [
    ['Run ID', campaign.campaign_id],
    ['Comparison group', campaign.group],
    ['Git commit', campaign.commit],
    ['Source SHA-256', campaign.source_sha256],
    ['Dependency lock SHA-256', campaign.lock_sha256],
    ['Python', campaign.python],
    ['Platform', campaign.platform],
    ['CPU', campaign.environment?.cpu ?? 'unknown'],
    ['Logical CPUs', campaign.environment?.cpus ?? 'unknown'],
    ['Memory', gib(campaign.environment?.memory_bytes, 1) ?? 'unknown'],
    ['Started', campaign.started],
    ['Finished', campaign.finished],
    ...(campaign.native_only ? ([['Mode', 'Native-only']] as const) : []),
    ...(campaign.execution_profile
      ? ([
          ['Execution profile', PROFILE_LABELS[campaign.execution_profile]],
        ] as const)
      : []),
  ];
  return (
    <>
      {selection && !keys.includes(selection.id.replace(/^setup-/, '')) && (
        <section className="selected-result">
          <h3>{selection.label}</h3>
          <Meta
            items={[
              [selection.label, selection.value(campaign) ?? 'Not recorded'],
            ]}
          />
        </section>
      )}
      <section className="selected-result">
        <h3>{scenarioName(selected, app.bootstrap)}</h3>
        <p className="section-note">
          {workflow(selected, app.bootstrap.macroSuite.scenarios).caption}
        </p>
        <p className={rank ? 'verdict' : 'verdict verdict-unranked'}>
          {rank && time !== null
            ? `${ordinal(rank)} of ${stats.timed.length} by ${workflow(selected, app.bootstrap.macroSuite.scenarios).name}: ${seconds(time)}${stats.timed.length === 1 ? ', the only completed time in this comparison' : time === stats.fastest ? ', the fastest' : stats.fastest !== null && stats.fastest > 0 ? `, ×${(time / stats.fastest).toFixed(2)} the fastest` : ''}.`
            : `Not ranked by ${workflow(selected, app.bootstrap.macroSuite.scenarios).name}: ${outcomeLabel(attempt)}${attempt.outcome.reasons[0] ? `, ${attempt.outcome.reasons[0]}` : ''}.`}
        </p>
        <AttemptBody attempt={attempt} />
      </section>
      <Disclosure title={`Other workflows (${keys.length - 1})`}>
        <div className="why-list">
          {keys
            .filter((key) => key !== selected)
            .map((key) => {
              const entry = campaign.attempts[key],
                detailStats = groupStats(comparison, key),
                value =
                  entry.outcome.status === 'verified'
                    ? entry.outcome.completion_sec
                    : null;
              return (
                <details className="why-item" key={key}>
                  <summary className="why-row">
                    <span className="why-name">
                      <strong>
                        {workflow(key, app.bootstrap.macroSuite.scenarios).name}
                      </strong>
                      <span className="row-meta">
                        {scenarioName(key, app.bootstrap).split(' ')[0]}
                      </span>
                    </span>
                    <span className="why-value">
                      {value !== null ? (
                        <>
                          <span className="metric-value">{seconds(value)}</span>
                          <span className="row-meta">
                            {detailStats.timed.length >= 2
                              ? `${ordinal(detailStats.rank.get(campaign) ?? 0)} of ${detailStats.timed.length}`
                              : 'the only completed time'}
                          </span>
                        </>
                      ) : (
                        <>
                          <StatusChip
                            status={entry.outcome.status}
                            word={outcomeLabel(entry)}
                          />
                          <span className="row-meta">
                            {entry.outcome.reasons[0] ?? ''}
                          </span>
                        </>
                      )}
                    </span>
                  </summary>
                  <AttemptBody attempt={entry} />
                </details>
              );
            })}
        </div>
      </Disclosure>
      {others.length > 1 && (
        <>
          <div className="dialog-section">
            <h3>Other runs on this machine</h3>
            <p className="section-note">
              Choose which run the leaderboard shows for this system.
            </p>
          </div>
          <div className="campaign-choices">
            {others.map((other) => (
              <button
                key={other.campaign_id}
                type="button"
                className={`selector${other === campaign ? ' selector-active' : ''}`}
                id={`campaign-${other.campaign_id}`}
                aria-pressed={other === campaign}
                onClick={() => {
                  const chosen = new Set(app.state.campaign);
                  others.forEach((item) => chosen.delete(item.campaign_id));
                  if (other !== others[0]) chosen.add(other.campaign_id);
                  app.update({ campaign: chosen });
                  setCampaign(other);
                  app.openDetails({
                    title: other.system,
                    subtitle: [
                      `v${other.version}`,
                      other.machine,
                      other.started.slice(0, 10),
                    ],
                    source: other.source,
                    opener,
                    content: (
                      <CampaignDetails
                        campaign={other}
                        opener={opener}
                        selection={selection}
                      />
                    ),
                  });
                }}
              >
                {other.started.slice(0, 16).replace('T', ' ')} ·{' '}
                {coverageText(other, keys)}
              </button>
            ))}
          </div>
        </>
      )}
      <Disclosure title="Host configuration & provenance">
        <Meta items={provenance} />
      </Disclosure>
      {campaign.tags.length > 0 && (
        <ul className="pill-list">
          {campaign.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
    </>
  );
}

export function openMacroDetails(
  app: ReturnType<typeof useApp>,
  campaign: MacroRecord,
  opener: HTMLElement,
  selection?: MatrixColumn<MacroRecord> | null,
) {
  app.openDetails({
    title: campaign.system,
    subtitle: [
      `v${campaign.version}`,
      campaign.machine,
      campaign.started.slice(0, 10),
    ],
    source: campaign.source,
    opener,
    content: (
      <CampaignDetails
        key={campaign.campaign_id}
        campaign={campaign}
        opener={opener}
        selection={selection}
      />
    ),
  });
}

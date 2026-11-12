import { useLayoutEffect, useRef } from 'react';
import { useApp } from '../../app/context';
import {
  BenchmarkMatrix,
  MatrixToolbar,
  metadataColumns,
  type MatrixColumn,
} from '../../components/matrix';
import {
  BestMark,
  FilterChips,
  HeatKey,
  ScrollRegion,
  Select,
} from '../../components/ui';
import {
  fmt,
  plural,
  PROFILE_LABELS,
  seconds,
  slug,
  uniq,
} from '../../domain/format';
import { heatStyle } from '../../domain/heat';
import { hostKey } from '../../domain/host';
import {
  analysisValues,
  analysisWorkerTime,
  completion,
  groupStats,
  opCounts,
  outcomeLabel,
  STATUS_RULES,
  VERBS,
} from './domain';
import { SCENES, workflow } from './definitions';
import { openMacroDetails, StatusChip, StatusIcon } from './evidence';
import { getMacroGroups, getMacroSelection, getWorkflowKeys } from './model';
import { useWorkflowPreview } from './workflows';
import type {
  MacroGroup,
  MacroRecord,
  OutcomeStatus,
  VerbRecord,
  WorkflowKey,
} from './types';

export { getMacroGroups, getMacroSelection } from './model';
export { openMacroDetails } from './evidence';
export { WorkflowExplorer } from './workflows';

function searched(rows: readonly MacroRecord[], search: string) {
  const words = search.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((campaign) => {
    const text = [
      campaign.system,
      campaign.machine,
      campaign.version,
      campaign.execution_profile,
      ...campaign.tags,
    ]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export function VerbTable({
  campaigns,
  workflowKey,
}: {
  campaigns: readonly MacroRecord[];
  workflowKey: WorkflowKey;
}) {
  const counts = campaigns.map(
    (campaign) => opCounts(campaign.attempts[workflowKey]) ?? {},
  );
  const rows = VERBS.map((verb) => ({
    verb,
    cells: counts.map(
      (count) =>
        count[verb.toUpperCase()] ?? {
          ok: 0,
          failed: 0,
          unsupported: 0,
          ok_seconds: 0,
        },
    ),
  })).filter((row) =>
    row.cells.some((count) => count.ok + count.failed + count.unsupported),
  );
  return (
    <ScrollRegion
      label="Branch operations: mean time per successful call, per system"
      hint="Scroll sideways to compare systems."
    >
      <table
        className="heatmap"
        aria-label="Branch operations: mean time per successful call, per system"
      >
        <thead>
          <tr>
            <th scope="col">Operation</th>
            {campaigns.map((campaign) => (
              <th
                key={campaign.campaign_id}
                scope="col"
                title={`${campaign.machine} · ${campaign.started.slice(0, 10)}`}
              >
                <span className="system-identity">
                  <span className="system-icon" aria-hidden="true">
                    {campaign.system.slice(0, 1)}
                  </span>
                  <span className="system-name">{campaign.system}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ verb, cells }) => {
            const means = cells.map((count) =>
                count.ok ? count.ok_seconds / count.ok : null,
              ),
              fastest = Math.min(
                ...means.filter((value): value is number => value !== null),
              );
            return (
              <tr key={verb}>
                <th scope="row" className="row-label">
                  {verb[0]?.toUpperCase()}
                  {verb.slice(1)}
                </th>
                {cells.map((count, index) => {
                  const mean = means[index] ?? null,
                    calls = count.ok + count.failed + count.unsupported,
                    heat = heatStyle(means, mean),
                    best = heat.level !== undefined && mean === fastest;
                  return (
                    <td
                      key={campaigns[index]?.campaign_id}
                      className={`${heat.level ? 'heat ' : ''}${mean !== null ? (best ? 'cell-best' : '') : calls ? 'cell-missing' : 'cell-absent'}`}
                      data-heat={heat.level}
                      style={heat.style}
                      title={
                        calls
                          ? `${fmt(count.ok)} of ${plural(calls, 'call')} succeeded${count.ok ? `, ${seconds(count.ok_seconds)} in all` : ''}`
                          : 'Not called in this workflow'
                      }
                    >
                      {best && <BestMark text="Fastest in this row" />}
                      <span className="metric-value">
                        {mean !== null
                          ? `${(mean * 1000).toFixed(1)} ms`
                          : !calls
                            ? 'Not called'
                            : count.failed
                              ? 'Failed'
                              : 'Unsupported'}
                      </span>
                      {(count.failed > 0 || count.unsupported > 0) && (
                        <span className="wf-note">
                          {[
                            count.failed ? `${fmt(count.failed)} failed` : '',
                            count.unsupported
                              ? `${fmt(count.unsupported)} unsupported`
                              : '',
                          ]
                            .filter(Boolean)
                            .join(', ')}{' '}
                          of {plural(calls, 'call')}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
          {!rows.length && (
            <tr className="empty-row">
              <td colSpan={campaigns.length + 1}>
                <span className="empty-cell">
                  No branch operations recorded.
                </span>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function AnalysisBar({
  value,
  maximum,
}: {
  value: number | null;
  maximum: number;
}) {
  const ref = useRef<HTMLSpanElement>(null),
    previous = useRef<number | null>(null),
    scale = value !== null && maximum > 0 ? value / maximum : 0;
  useLayoutEffect(() => {
    const bar = ref.current,
      before = previous.current;
    previous.current = scale;
    if (
      !bar ||
      before === null ||
      before === scale ||
      value === null ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const animation = bar.animate(
      [{ transform: `scaleX(${before})` }, { transform: `scaleX(${scale})` }],
      { duration: 420, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    return () => animation.cancel();
  }, [scale, value]);
  return (
    <span className="analysis-bar-track" aria-hidden="true">
      <span
        ref={ref}
        className="analysis-bar"
        style={{ transform: `scaleX(${scale})` }}
      />
    </span>
  );
}

function MacroAnalysis({ groups }: { groups: readonly MacroGroup[] }) {
  const app = useApp(),
    keys = getWorkflowKeys(app.bootstrap),
    key = keys.includes(app.state.analysisWorkflow)
      ? app.state.analysisWorkflow
      : (keys[0] ?? 'rl_env');
  const available = groups
      .map((group) => ({
        ...group,
        rows: searched(group.rows, app.state.matrix.macro.search),
      }))
      .filter((group) => group.rows.length),
    selected = available[0];
  const campaigns = selected
      ? [...selected.rows].sort((a, b) => a.system.localeCompare(b.system))
      : [],
    all = available.flatMap((group) => group.rows);
  const workerBased = all.some(
    (campaign) =>
      campaign.attempts[key].outcome.status === 'verified' &&
      analysisWorkerTime(campaign, key),
  );
  const metrics = [
    {
      key: 'branch',
      title: workerBased
        ? 'Branch operation worker time'
        : 'Branch operation call time',
      unit: workerBased ? 'Worker-seconds' : 'Call-seconds',
      note: workerBased ? 'Agent branch operations' : 'Successful branch calls',
    },
    {
      key: 'data',
      title: workerBased
        ? 'Data operation worker time'
        : 'Data operation call time',
      unit: workerBased ? 'Worker-seconds' : 'Call-seconds',
      note: workerBased
        ? 'Agent data operations'
        : 'Successful data operations (exec)',
    },
    {
      key: 'elapsed',
      title: 'Wall-clock elapsed time',
      unit: 'Wall-clock seconds',
      note: 'Correct workflow duration',
    },
  ] as const;
  const allValues = all.map((campaign) =>
      analysisValues(campaign, key, workerBased),
    ),
    samples = campaigns.map((campaign) => ({
      campaign,
      values: analysisValues(campaign, key, workerBased),
    }));
  const context = selected
    ? [
        uniq(
          campaigns.map(
            (campaign) => campaign.environment?.cpu ?? 'CPU model not recorded',
          ),
        ).join(', '),
        uniq(
          campaigns.map(
            (campaign) =>
              PROFILE_LABELS[
                campaign.execution_profile ?? 'local_single_host'
              ] ??
              campaign.execution_profile ??
              '',
          ),
        ).join(', '),
        selected.nativeOnly ? 'Native-only mode' : null,
        `revision ${uniq(campaigns.map((campaign) => campaign.commit.slice(0, 7))).join(', ')}`,
        plural(campaigns.length, 'system'),
        workflow(key, app.bootstrap.macroSuite.scenarios).name,
      ]
        .filter(Boolean)
        .join(' · ')
    : 'No matching runs. Clear the search or reset the leaderboard filters.';
  return (
    <section className="workflow-analysis" aria-labelledby="analysis-title">
      <header className="analysis-heading">
        <div>
          <h2 id="analysis-title">Workflow performance</h2>
          <p>Explore where each system spends its time.</p>
        </div>
      </header>
      <div className="analysis-controls">
        <Select
          id="analysis-workflow"
          label="Workflow"
          value={key}
          onChange={(value) => {
            if (keys.includes(value)) app.update({ analysisWorkflow: value });
          }}
          options={keys.map((value) => ({
            value,
            label: workflow(value, app.bootstrap.macroSuite.scenarios).name,
            group: ['context_mgmt', 'multi_agent', 'dev_agent'].includes(value)
              ? 'Branch-intensive'
              : 'Data-intensive',
          }))}
        />
      </div>
      <p
        className="analysis-context"
        id="analysis-context"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {context}
      </p>
      <p className="analysis-note">
        These charts use the host configuration and workload selected above.
      </p>
      <div className="workflow-charts" id="analysis-charts">
        {metrics.map((metric) => {
          const maximum = Math.max(
            0,
            ...allValues.map((values) => values[metric.key] ?? 0),
          );
          return (
            <figure
              key={metric.key}
              className={`workflow-chart workflow-chart-${metric.key}`}
              aria-labelledby={`analysis-${metric.key}-title`}
            >
              <h3 id={`analysis-${metric.key}-title`}>{metric.title}</h3>
              <p className="analysis-chart-note">{metric.note}</p>
              <div className="analysis-axis" aria-hidden="true">
                <span>System</span>
                <span className="analysis-range">
                  <span>0</span>
                  <span>{seconds(maximum)}</span>
                </span>
                <span className="analysis-unit">{metric.unit}</span>
              </div>
              <div className="analysis-rows">
                {samples.map(({ campaign, values }) => {
                  const value = values[metric.key],
                    text = value === null ? values.missing : seconds(value);
                  return (
                    <button
                      key={campaign.campaign_id}
                      type="button"
                      id={slug(
                        'analysis',
                        metric.key,
                        campaign.campaign_id,
                        campaign.system,
                        key,
                      )}
                      className="analysis-row"
                      data-system={campaign.system}
                      data-value={value ?? ''}
                      data-source={campaign.source}
                      aria-label={`${campaign.system}: ${metric.title}, ${value === null ? text : `${value} ${metric.unit.toLowerCase()}`}. ${workflow(key, app.bootstrap.macroSuite.scenarios).name}. Open result evidence.`}
                      aria-haspopup="dialog"
                      onClick={(event) =>
                        openMacroDetails(app, campaign, event.currentTarget, {
                          id: key,
                          label: workflow(
                            key,
                            app.bootstrap.macroSuite.scenarios,
                          ).name,
                          value: (record) => completion(record, key),
                        })
                      }
                    >
                      <span className="analysis-system">{campaign.system}</span>
                      <AnalysisBar value={value} maximum={maximum} />
                      <span
                        className={
                          value === null
                            ? 'analysis-value analysis-missing'
                            : 'analysis-value'
                        }
                      >
                        {text}
                      </span>
                    </button>
                  );
                })}
                {!samples.length && (
                  <p className="analysis-empty">
                    No systems match. Clear the search or reset the leaderboard
                    filters.
                  </p>
                )}
              </div>
            </figure>
          );
        })}
      </div>
      <p className="analysis-note" id="analysis-timing-note">
        {workerBased
          ? 'Worker time sums branch and data operations across agent workers, excluding background spine work. It can exceed wall-clock elapsed time. Connection switches made inside data operations are counted as branch time.'
          : 'These records do not separate foreground worker time. Successful call totals include background work. Elapsed time is wall-clock duration. Nested SQL is not counted twice.'}
      </p>
      <p className="analysis-note">
        Each chart uses the selected leaderboard records. Select a bar to
        inspect its evidence.
      </p>
      <div id="analysis-operations">
        {campaigns.length > 0 && (
          <>
            <div className="panel-head">
              <h3>Branch operation detail</h3>
              <HeatKey
                label="Deeper shading is closer to the fastest time within each row"
                dimension="row"
              />
            </div>
            <p className="analysis-note">
              Mean time per successful call in the selected workflow, including
              partial runs. Failures and unsupported calls stay visible.
            </p>
            <VerbTable campaigns={campaigns} workflowKey={key} />
          </>
        )}
      </div>
    </section>
  );
}

function VerbsScaling({ records }: { records: readonly VerbRecord[] }) {
  const ordered = [...records].sort(
      (a, b) => a.system.localeCompare(b.system) || a.scale - b.scale,
    ),
    pointIds = uniq(
      ordered.flatMap((record) =>
        (record.points ?? [])
          .map((point) => point.id)
          .filter((id) => id && id !== 'control'),
      ),
    );
  return (
    <section className="breakdown-group">
      <div className="breakdown">
        <figure className="panel heatmap-panel">
          <div className="panel-head">
            <h3>Branch-operation microbenchmark (verb scaling)</h3>
          </div>
          <p className="panel-note">
            Median (p50) latency of each branch operation as one condition
            varies, per system and scale factor W. It follows the paper’s
            microbenchmark design (§4.2, §5.3).
          </p>
          <ScrollRegion label="Branch-operation microbenchmark: median (p50) latency per grid point">
            <table
              className="heatmap"
              aria-label="Branch-operation microbenchmark: median (p50) latency per grid point"
            >
              <thead>
                <tr>
                  <th scope="col">Grid point</th>
                  {ordered.map((record) => (
                    <th
                      scope="col"
                      key={`${record.source}-${record.scale}`}
                      title={`${record.machine} · ${record.date}`}
                    >
                      {record.system}
                      {record.native_only ? ' (Native-only)' : ''} · W=
                      {record.scale}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pointIds.map((id) => (
                  <tr key={id}>
                    <th scope="row" className="row-label">
                      {id}
                    </th>
                    {ordered.map((record) => {
                      const point = record.points?.find(
                          (value) => value.id === id,
                        ),
                        value = point?.latency?.p50;
                      return (
                        <td key={`${record.source}-${record.scale}`}>
                          {point?.status === 'ok' && typeof value === 'number'
                            ? `${(value * 1000).toFixed(1)} ms`
                            : point?.status === 'unsupported'
                              ? 'Unsupported'
                              : '—'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
        </figure>
      </div>
    </section>
  );
}

export function MacrobenchView() {
  const app = useApp(),
    { bootstrap, state, update } = app,
    selection = getMacroSelection(bootstrap, state),
    keys = getWorkflowKeys(bootstrap),
    group = selection.group,
    preview = useWorkflowPreview();
  const rank =
      keys.find((value) => value === state.rank) ?? keys[0] ?? 'rl_env',
    stats = groupStats(group, rank),
    groups = getMacroGroups(bootstrap, state);
  const columns: MatrixColumn<MacroRecord>[] = [
    ...keys.map((key) => ({
      id: key,
      label: workflow(key, app.bootstrap.macroSuite.scenarios).name,
      group: 'Workflow completion · seconds',
      numeric: true,
      timing: true,
      default: true,
      value: (campaign: MacroRecord) => completion(campaign, key),
      render: (campaign: MacroRecord) => {
        const time = completion(campaign, key);
        return (
          <span
            className={`wf-value status-${campaign.attempts[key].outcome.status}`}
          >
            {time !== null ? (
              <span className="metric-value">{seconds(time)}</span>
            ) : (
              <>
                <StatusIcon status={campaign.attempts[key].outcome.status} />
                <span className="wf-status">
                  {outcomeLabel(campaign.attempts[key])}
                </span>
              </>
            )}
          </span>
        );
      },
      onSort: (descending: boolean) =>
        update({ rank: key, rankDesc: descending }),
      sorted: rank === key,
      descending: state.rankDesc,
      headerExtra: SCENES[key] ? preview.button(key) : undefined,
      headerProps: SCENES[key] ? preview.headers(key) : undefined,
    })),
    ...keys.map((key) => ({
      id: `setup-${key}`,
      label: workflow(key, app.bootstrap.macroSuite.scenarios).name,
      group: 'Setup · seconds · not in completion time',
      numeric: true,
      timing: true,
      value: (campaign: MacroRecord) => {
        const value = campaign.attempts[key].outcome.setup_sec;
        return typeof value === 'number' && Number.isFinite(value)
          ? value
          : null;
      },
    })),
    ...metadataColumns<MacroRecord>(),
  ];
  const timed = state.rankDesc ? [...stats.timed].reverse() : stats.timed,
    rows = [
      ...timed.map((value) => value.c),
      ...group.rows
        .filter((campaign) => !stats.rank.has(campaign))
        .sort(
          (a, b) =>
            a.system.localeCompare(b.system) ||
            a.machine.localeCompare(b.machine),
        ),
    ];
  const latest = selection.selected
      .map((campaign) => campaign.started.slice(0, 10))
      .sort()
      .at(-1),
    filtered = [
      state.macroHosted,
      state.macroSystem,
      state.macroMachine,
      state.macroTag,
    ].some((map) => Object.values(map).some((value) => !value));
  const verbs = bootstrap.verbs
    .filter((record) => hostKey(record, bootstrap.phase) === state.host)
    .filter(
      (record) =>
        !selection.selected.length ||
        Boolean(record.native_only) === group.nativeOnly,
    );
  return (
    <>
      <article className="board-card" aria-label="Benchmark rankings">
        <MatrixToolbar columns={columns} />
        <div
          id="macro-view"
          className="suite-view"
          role="tabpanel"
          aria-labelledby="tab-macro"
        >
          <FilterChips macro />
          <div id="macro-groups">
            <section className="board-group">
              <div className="group-heading">
                <h2>Agent workflows</h2>
                <span className="group-count">
                  {plural(
                    searched(group.rows, state.matrix.macro.search).length,
                    'system',
                  )}{' '}
                  · ranked by{' '}
                  {workflow(rank, app.bootstrap.macroSuite.scenarios).name} ·
                  lower is better
                </span>
                {keys.some(
                  (key) => groupStats(group, key).timed.length >= 2,
                ) && (
                  <HeatKey
                    label="Deeper shading is closer to the fastest completion time in each column"
                    dimension="column"
                  />
                )}
              </div>
              <BenchmarkMatrix
                id={group.group || 'macro'}
                label={`Agent workflows: completion time per system and workflow, ranked by ${workflow(rank, app.bootstrap.macroSuite.scenarios).name}`}
                rows={rows}
                columns={columns}
                actionLabel="Correct"
                actionContent={(campaign) => {
                  const verified = keys.filter(
                    (key) =>
                      campaign.attempts[key].outcome.status === 'verified',
                  ).length;
                  return (
                    <span className="done-summary">
                      <span className="done-count">
                        {verified} / {keys.length}
                      </span>
                      <span
                        className="status-strip"
                        role="img"
                        aria-label={`${verified} of ${keys.length} workflows correct`}
                      >
                        {keys.map((key) => (
                          <span
                            key={key}
                            className={`strip-seg status-${campaign.attempts[key].outcome.status}`}
                            title={`${workflow(key, bootstrap.macroSuite.scenarios).name}: ${outcomeLabel(campaign.attempts[key])}`}
                          />
                        ))}
                      </span>
                    </span>
                  );
                }}
                onInspect={(campaign, column, opener) =>
                  openMacroDetails(app, campaign, opener, column)
                }
                rankOf={(campaign) => stats.rank.get(campaign)}
                metaOf={(campaign) => [
                  `v${campaign.version}`,
                  campaign.started.slice(0, 10),
                  ...(campaign.native_only ? ['Native-only'] : []),
                ]}
              />
              {!group.rows.length && (
                <p className="empty-cell">
                  {selection.onHost.length
                    ? 'No matches. Adjust or reset the filters.'
                    : 'No Macrobench results for this host configuration. Select another host configuration.'}
                </p>
              )}
            </section>
          </div>
        </div>
        <footer className="matrix-footer">
          <p className="filter-meta" id="macro-meta">
            <span id="macro-shown" aria-live="polite">
              {plural(group.rows.length, 'system')}
              {filtered ? ' · filtered' : ''}
            </span>{' '}
            ·{' '}
            <span id="macro-updated">
              {latest
                ? `Last run ${latest}`
                : 'No runs for this host configuration'}
            </span>
          </p>
          <a className="matrix-method-link" id="nav-method" href="#macro-guide">
            Methodology
          </a>
        </footer>
      </article>
      <div className="suite-more" id="macro-more">
        <div id="macro-breakdowns">
          <MacroAnalysis groups={groups} />
          <div id="macro-verb-scaling">
            {verbs.length > 0 && <VerbsScaling records={verbs} />}
          </div>
        </div>
      </div>
      {preview.popup}
    </>
  );
}

export function MacroMethodology() {
  const { bootstrap } = useApp(),
    excluded = [
      ...bootstrap.macroExcluded.map((entry) => ({
        label: `${entry.system} / ${entry.source?.split('/').at(-1)}`,
        source: entry.source,
        reason: entry.reason,
      })),
      ...bootstrap.verbsExcluded.map((entry) => ({
        label: `verbs / ${entry.source}`,
        source: entry.source,
        reason: entry.reason,
      })),
    ];
  return (
    <div id="macro-methodology">
      <details className="disclosure" id="macro-guide" open>
        <summary id="macro-guide-summary">
          How workflows are timed and judged
        </summary>
        <div className="disclosure-body">
          <dl className="rule-list">
            <div>
              <dt>Completion time</dt>
              <dd>
                Starts once the schema and seed data are in place. Stops when
                the last workflow step has finished and any background traffic
                has stopped. Setup and database cleanup are recorded separately.
              </dd>
            </div>
            <div>
              <dt>On the board</dt>
              <dd>
                A run starts only after validation: committed sources, all six
                workflows, a runnable system and a free port. A finished run is
                shown only if it also validates: sources unchanged, server
                stopped, every database cleaned up and every attempt's evidence
                readable. Excluded runs appear here with their reasons.
              </dd>
            </div>
            <div>
              <dt>Rank</dt>
              <dd>
                By one workflow's completion time at a time, among systems run
                with the same workload, operation mode (native-only or
                simulation enabled), benchmark revision, runtime and machine.
                Tied times share a rank. There is no overall score.
              </dd>
            </div>
            <div>
              <dt>Cell shading</dt>
              <dd>
                Deeper shading is closer to the fastest time in its column. The
                check marks the fastest.
              </dd>
            </div>
          </dl>
          <dl className="status-rules" id="status-rules">
            {Object.entries(STATUS_RULES).map(([status, rule]) => (
              <div key={status}>
                <dt>
                  <StatusChip status={status as OutcomeStatus} />
                </dt>
                <dd>{rule}</dd>
              </div>
            ))}
          </dl>
          <p className="fine">
            <a
              className="text-link"
              id="doc-macro"
              href="architecture.html#what-we-test"
            >
              Suites and cohorts
            </a>
          </p>
        </div>
      </details>
      <div id="macro-excluded">
        {excluded.length > 0 && (
          <details
            className="disclosure excluded-panel"
            id="macro-excluded-panel"
          >
            <summary>
              Runs not on the board
              <span className="count-badge">{excluded.length}</span>
            </summary>
            <div className="disclosure-body">
              <ul className="excluded-list">
                {excluded.map((entry, index) => (
                  <li key={index} className="excluded-item">
                    {bootstrap.phase !== 'prod' && entry.source ? (
                      <a href={entry.source}>{entry.label}</a>
                    ) : (
                      <span>{entry.label}</span>
                    )}
                    <span className="excluded-reason">{entry.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

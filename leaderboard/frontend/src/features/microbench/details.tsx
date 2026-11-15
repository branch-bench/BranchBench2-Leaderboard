import type { ReactNode } from 'react';
import { useApp } from '../../app/context';
import type { EvidenceView } from '../../app/evidence-dialog';
import { MetaGrid } from '../../components/meta';
import { DetailTable } from '../../components/detail-table';
import type { MicroEvidence } from '../../data/types';
import {
  displayName,
  fmt,
  gib,
  HOSTING,
  ordinal,
  plural,
  seconds,
} from '../../domain/format';
import { missingText, pick, ratioOf, SCORE_NAMES, scoreName } from './domain';
import { microColumns, microGroups } from './groups';
import {
  SCORE_KEYS,
  type MicroContext,
  type MicroRecord,
  type ScoreKey,
  type TryMode,
} from './types';

const tryLabel = (mode: TryMode) =>
  mode === 'first' ? 'first try' : 'best repeat';

/** Why the record ranks where it does: each workload against the fastest in its group. */
function WhyMicro({
  record,
  ctx,
  score,
  mode,
  records,
}: {
  readonly record: MicroRecord;
  readonly ctx: MicroContext;
  readonly score: ScoreKey;
  readonly mode: TryMode;
  readonly records: readonly MicroRecord[];
}) {
  const result = ctx.scores[score],
    hit = result.scored.find((item) => item.record === record),
    fastest = result.scored[0];
  return (
    <>
      <div className="dialog-section">
        <h3>Why this position</h3>
        <p className={hit ? 'verdict' : 'verdict verdict-unranked'}>
          {hit
            ? `${ordinal(ctx.ranks[score].get(record)!)} of ${result.scored.length} by ${scoreName(score, ctx)}, score ×${hit.score.toFixed(2)}${fastest.record !== record ? `; the leader, ${displayName(fastest.record, records)}, has ×${fastest.score.toFixed(2)}` : ''}. ×1 is the fastest time in every counted workload.`
            : `Not ranked by ${scoreName(score, ctx)}: ${missingText(result, record)}.`}
        </p>
      </div>
      <DetailTable
        label={`${record.system}: each workload against the fastest in its group`}
        className="why-table"
        head={['Workload', 'This system', 'Fastest', 'Ratio']}
      >
        {SCORE_KEYS.map((category) => (
          <CategoryRows
            key={category}
            category={category}
            record={record}
            ctx={ctx}
            score={
              ctx.scores[category].scored.find((item) => item.record === record)
                ?.score
            }
            rank={ctx.ranks[category].get(record)}
          />
        ))}
      </DetailTable>
      <p className="fine">
        {plural(ctx.measured.length, 'system')} in this group, {tryLabel(mode)}.
      </p>
    </>
  );
}

function CategoryRows({
  category,
  record,
  ctx,
  score,
  rank,
}: {
  readonly category: ScoreKey;
  readonly record: MicroRecord;
  readonly ctx: MicroContext;
  readonly score?: number;
  readonly rank?: number;
}) {
  return (
    <>
      <tr className="why-category">
        <th scope="row">{SCORE_NAMES[category]}</th>
        <td colSpan={3}>
          <span className="score-value">
            {score === undefined ? '—' : `×${score.toFixed(2)}`}
          </span>
          <span className="row-meta">
            {score === undefined
              ? missingText(ctx.scores[category], record)
              : `${ordinal(rank!)} of ${ctx.scores[category].scored.length}`}
          </span>
        </td>
      </tr>
      {ctx.views[category].map((row) => {
        const value = row.value(record),
          fast = ctx.best.get(row) ?? null,
          ratio = ratioOf(row, value, fast);
        return (
          <tr key={row.op}>
            <th scope="row" className="row-label">
              <span>{row.label}</span>
              <span className="row-meta">
                {ctx.counted[category].includes(row) ? '' : 'not in score'}
              </span>
            </th>
            <td>
              <span
                className={value === null ? 'cell-missing' : 'metric-value'}
              >
                {seconds(value)}
              </span>
            </td>
            <td>
              <span className="metric-value muted">
                {fast === null ? '—' : seconds(fast)}
              </span>
            </td>
            <td className="ratio-cell">
              <span className={ratio === null ? 'cell-absent' : 'ratio-value'}>
                {ratio === null ? '—' : `×${ratio.toFixed(2)}`}
              </span>
            </td>
          </tr>
        );
      })}
    </>
  );
}

/** The full record of one Microbench result: the opened column, the score calculation, every try, then the environment. */
function MicroDetails({ evidence }: { evidence: MicroEvidence }) {
  const { bootstrap, state } = useApp(),
    { micro } = state,
    { record } = evidence,
    suite = bootstrap.suite;
  const ctx = microGroups(bootstrap, state.host, micro).find((group) =>
    group.ctx.measured.includes(record),
  )?.ctx;
  if (!ctx) return null;
  const selection =
    evidence.column === null
      ? null
      : (microColumns(ctx).find((column) => column.id === evidence.column) ??
        null);
  const score = selection?.score ?? null,
    scoreHit = score
      ? ctx.scores[score].scored.find((hit) => hit.record === record)
      : undefined,
    selectionValue = selection?.value(record) ?? null;
  const environment: [string, ReactNode][] = [
    ['CPU', record.environment?.cpu ?? 'Not recorded'],
    ['Logical CPUs', record.environment?.cpus ?? 'Not recorded'],
    ['Memory', gib(record.environment?.memory_bytes, 1) ?? 'Not recorded'],
    ['Machine', record.machine],
    ['Database version', record.version],
    ['Suite', record.suite],
    ['Run ID', record.run_id],
    [
      'Configuration',
      record.tuned === 'yes'
        ? 'Tuned'
        : record.tuned === 'no'
          ? 'Default'
          : null,
    ],
    ['Load', seconds(record.load_time)],
    ['Provisioning', seconds(record.provision_time)],
    ['Region', record.region],
    ['Client location', record.client_location],
    [
      'Round-trip baseline',
      record.rtt_ms === undefined ? null : `${record.rtt_ms} ms`,
    ],
    ['Execution profile', record.execution_profile],
  ];
  const reproducibility: [string, ReactNode][] = [
    ['Git commit', record.commit],
    ['Seed', record.seed],
    ['Python', record.python],
    ['Suite SHA-256', record.suite_sha256],
    ['Dataset SHA-256', record.dataset_sha256],
    ['Dependency lock SHA-256', record.lock_sha256],
    ...Object.entries(record.service ?? {}),
  ];
  return (
    <>
      {selection && (
        <section className="selected-result">
          <h3>{selection.label}</h3>
          {selection.title && <p className="section-note">{selection.title}</p>}
          <MetaGrid
            items={
              score
                ? [
                    [
                      'Relative score',
                      scoreHit ? `×${scoreHit.score.toFixed(2)}` : 'Not scored',
                    ],
                    ['Rank', ctx.ranks[score].get(record) ?? 'Not ranked'],
                  ]
                : [
                    [
                      selection.timing ? 'Batch time' : selection.label,
                      selection.timing
                        ? seconds(
                            typeof selectionValue === 'number'
                              ? selectionValue
                              : null,
                          )
                        : (selectionValue ?? 'Not recorded'),
                    ],
                  ]
            }
          />
        </section>
      )}
      <details className="inline-more">
        <summary>Score calculation &amp; comparison</summary>
        <WhyMicro
          record={record}
          ctx={ctx}
          score={micro.sort}
          mode={micro.mode}
          records={bootstrap.data}
        />
      </details>
      <div className="dialog-section">
        <h3>Every try</h3>
        <p className="section-note">
          Batch totals in seconds. Best repeat is the faster of tries 2 and 3;
          both must succeed. The column marked used is the leaderboard&apos;s
          current selection.
        </p>
      </div>
      <DetailTable
        label={`${record.system} timings for all attempts`}
        className="run-timings"
        head={[
          'Workload',
          ...Array.from(
            { length: suite.tries },
            (_, index) => `Try ${index + 1}`,
          ),
          'Best repeat',
        ].map((label, index) =>
          index - 1 === (micro.mode === 'first' ? 0 : suite.tries)
            ? `${label}, used`
            : label,
        )}
      >
        {ctx.rows.slice(0, suite.rows.length).map((row, index) => (
          <tr key={row.op}>
            <th scope="row">
              <div className="workload-name">
                <span>{row.label}</span>
              </div>
              <span className="row-meta">×{fmt(row.batch!)}</span>
            </th>
            {[...record.result[index], pick(record.result[index], 'best')].map(
              (value, attempt) => (
                <td key={attempt}>
                  <span
                    className={value === null ? 'cell-missing' : 'metric-value'}
                  >
                    {seconds(value)}
                  </span>
                </td>
              ),
            )}
          </tr>
        ))}
      </DetailTable>
      <div className="dialog-section">
        <h3>Environment</h3>
      </div>
      <MetaGrid items={environment} />
      {record.tags.length > 0 && (
        <ul className="pill-list">
          {record.tags.map((tag) => (
            <li key={tag}>{tag}</li>
          ))}
        </ul>
      )}
      {reproducibility.some(
        ([, value]) => value !== undefined && value !== null && value !== '',
      ) && (
        <details className="inline-more">
          <summary>Reproducibility details</summary>
          <MetaGrid items={reproducibility} />
        </details>
      )}
    </>
  );
}

export const microEvidence = (evidence: MicroEvidence): EvidenceView => ({
  title: evidence.record.system,
  subtitle: [
    HOSTING[evidence.record.hosted],
    evidence.record.machine,
    evidence.record.date,
    evidence.record.version
      ? `v${evidence.record.version}`
      : 'version not recorded',
  ],
  source: evidence.record.source,
  body: <MicroDetails evidence={evidence} />,
});

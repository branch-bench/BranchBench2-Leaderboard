import type { ReactNode } from 'react';
import type { AppState } from '../../app/state';
import type { MatrixColumn } from '../../components/matrix';
import { MetaGrid, ScrollRegion } from '../../components/ui';
import { fmt, gib, HOSTING, plural, seconds } from '../../domain/format';
import {
  missingText,
  pick,
  ratioOf,
  SCORE_KEYS,
  SCORE_NAMES,
  scoreName,
} from './domain';
import type { MicroContext, MicroRecord, ScoreKey, Suite } from './types';

export interface MicroDetailOptions {
  readonly title: string;
  readonly subtitle?: string[];
  readonly source?: string;
  readonly content: ReactNode;
  readonly opener: HTMLElement | SVGElement;
}
export type OpenMicroDetails = (options: MicroDetailOptions) => void;
export const selectedScore = (value: string): ScoreKey =>
  value === 'data' || value === 'load' ? value : 'branch';
const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
const tryLabel = (mode: string) =>
  mode === 'first' ? 'first try' : 'best repeat';

function WhyMicro({
  record,
  ctx,
  state,
  allRecords,
}: {
  readonly record: MicroRecord;
  readonly ctx: MicroContext;
  readonly state: AppState;
  readonly allRecords: readonly MicroRecord[];
}) {
  const key = selectedScore(state.sort),
    result = ctx.scores[key],
    hit = result.scored.find((item) => item.e === record),
    fastest = result.scored[0];
  const nameOf = (item: MicroRecord) =>
    allRecords.filter((other) => other.system === item.system).length > 1
      ? `${item.system} (${item.machine})`
      : item.system;
  return (
    <>
      <div className="dialog-section">
        <h3>Why this position</h3>
        <p className={hit ? 'verdict' : 'verdict verdict-unranked'}>
          {hit
            ? `${ordinal(ctx.ranks[key].get(record)!)} of ${result.scored.length} by ${scoreName(key, ctx)}, score ×${hit.score.toFixed(2)}${fastest.e !== record ? `; the leader, ${nameOf(fastest.e)}, has ×${fastest.score.toFixed(2)}` : ''}. ×1 is the fastest time in every counted workload.`
            : `Not ranked by ${scoreName(key, ctx)}: ${missingText(result, record)}.`}
        </p>
      </div>
      <ScrollRegion
        label={`${record.system}: each workload against the fastest in its group`}
      >
        <table
          className="detail-table why-table"
          aria-label={`${record.system}: each workload against the fastest in its group`}
        >
          <thead>
            <tr>
              {['Workload', 'This system', 'Fastest', 'Ratio'].map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {SCORE_KEYS.map((category) => {
              const score = ctx.scores[category].scored.find(
                  (item) => item.e === record,
                ),
                rank = ctx.ranks[category].get(record);
              return (
                <CategoryRows
                  key={category}
                  category={category}
                  record={record}
                  ctx={ctx}
                  score={score?.score}
                  rank={rank}
                />
              );
            })}
          </tbody>
        </table>
      </ScrollRegion>
      <p className="fine">
        {plural(ctx.measured.length, 'system')} in this group ·{' '}
        {tryLabel(state.mode)}.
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
export function openMicroDetails(
  openDetails: OpenMicroDetails,
  state: AppState,
  suite: Suite,
  allRecords: readonly MicroRecord[],
  record: MicroRecord,
  ctx: MicroContext,
  opener: HTMLElement | SVGElement,
  selection: MatrixColumn<MicroRecord> | null = null,
): void {
  const score = selection?.id.startsWith('score-')
    ? selectedScore(selection.id.slice(6))
    : null;
  const scoreHit = score
    ? ctx.scores[score].scored.find((hit) => hit.e === record)
    : undefined;
  const selectionValue = selection?.value(record) ?? null;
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
  openDetails({
    title: record.system,
    subtitle: [
      HOSTING[record.hosted],
      record.machine,
      record.date,
      record.version ? `v${record.version}` : 'version not recorded',
    ],
    source: record.source,
    opener,
    content: (
      <>
        {selection && (
          <section className="selected-result">
            <h3>{selection.label}</h3>
            {selection.title && (
              <p className="section-note">{selection.title}</p>
            )}
            <MetaGrid
              items={
                score
                  ? [
                      [
                        'Relative score',
                        scoreHit
                          ? `×${scoreHit.score.toFixed(2)}`
                          : 'Not scored',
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
            state={state}
            allRecords={allRecords}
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
        <ScrollRegion label={`${record.system} timings for all attempts`}>
          <table
            className="detail-table run-timings"
            aria-label={`${record.system} timings for all attempts`}
          >
            <thead>
              <tr>
                {[
                  'Workload',
                  ...Array.from(
                    { length: suite.tries },
                    (_, index) => `Try ${index + 1}`,
                  ),
                  'Best repeat',
                ].map((label, index) => (
                  <th scope="col" key={label}>
                    {label}
                    {index - 1 === (state.mode === 'first' ? 0 : suite.tries)
                      ? ' · used'
                      : ''}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ctx.rows.slice(0, suite.rows.length).map((row, index) => (
                <tr key={row.op}>
                  <th scope="row">
                    <div className="workload-name">
                      <span>{row.label}</span>
                    </div>
                    <span className="row-meta">×{fmt(row.batch!)}</span>
                  </th>
                  {[
                    ...record.result[index],
                    pick(record.result[index], 'best'),
                  ].map((value, attempt) => (
                    <td key={attempt}>
                      <span
                        className={
                          value === null ? 'cell-missing' : 'metric-value'
                        }
                      >
                        {seconds(value)}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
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
    ),
  });
}

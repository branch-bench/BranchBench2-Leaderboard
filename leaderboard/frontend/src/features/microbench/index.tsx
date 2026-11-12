import { useApp } from '../../app/context';
import type { AppState } from '../../app/state';
import type { Bootstrap } from '../../data/types';
import {
  BenchmarkMatrix,
  MatrixToolbar,
  metadataColumns,
  matrixMatches,
  matrixSortNote,
  type MatrixColumn,
} from '../../components/matrix';
import { BestMark, Chip, FilterChips, HeatKey } from '../../components/ui';
import { hostKey } from '../../domain/host';
import { matchesFilters } from '../../domain/filter';
import { plural, PROFILE_LABELS, seconds, uniq } from '../../domain/format';
import { MicroBreakdown } from './charts';
import { openMicroDetails, selectedScore } from './details';
import {
  measurementRows,
  microContext,
  missingText,
  SCORE_KEYS,
  SCORE_NAMES,
  scoreName,
} from './domain';
import type { MicroContext, MicroRecord } from './types';
export { OperationExplorer } from './operations';
export { MicroMethodology } from './methodology';
export { openMicroDetails } from './details';
export type { MicroRecord, Suite } from './types';

export interface MicroGroup {
  readonly title: string;
  readonly ctx: MicroContext;
  readonly named: boolean;
  readonly suffix: string;
}
export function getMicroGroups(
  bootstrap: Bootstrap,
  state: AppState,
): MicroGroup[] {
  const shown = bootstrap.data.filter(
    (record) =>
      hostKey(record, bootstrap.phase) === state.host &&
      matchesFilters(record, {
        hosted: state.hosted,
        systems: state.system,
        machines: state.machine,
        tags: state.tag,
      }),
  );
  const profiles = uniq(shown.map((record) => record.execution_profile));
  return profiles.map((profile) => ({
    title:
      profiles.length > 1 ? (PROFILE_LABELS[profile] ?? profile) : 'Operations',
    ctx: microContext(
      bootstrap.suite,
      state.mode,
      state.ticked,
      shown.filter((record) => record.execution_profile === profile),
    ),
    named: profiles.length > 1,
    suffix: profile === 'local_single_host' ? 'no' : `no-${profile}`,
  }));
}
function columnsFor(
  ctx: MicroContext,
  state: AppState,
  update: ReturnType<typeof useApp>['update'],
): MatrixColumn<MicroRecord>[] {
  return [
    ...SCORE_KEYS.map((key): MatrixColumn<MicroRecord> => ({
      id: `score-${key}`,
      label: scoreName(key, ctx),
      group: 'Relative scores · lower is better',
      numeric: true,
      default: true,
      value: (record) =>
        ctx.scores[key].scored.find((hit) => hit.e === record)?.score ?? null,
      title: 'Relative score. Hiding a column does not change this score.',
      onSort: (descending) => update({ sort: key, sortDesc: descending }),
      sorted: state.sort === key,
      descending: state.sortDesc,
      render: (record) => {
        const hit = ctx.scores[key].scored.find((item) => item.e === record);
        if (!hit)
          return (
            <span
              className="cell-absent"
              title={`No ${SCORE_NAMES[key]} score: ${missingText(ctx.scores[key], record)}`}
            >
              —
            </span>
          );
        const single =
          ctx.scores[key].usable.length === 1
            ? ctx.scores[key].usable[0].value(record)
            : null;
        return (
          <span
            className="score-line"
            title={`Unrounded ${SCORE_NAMES[key]} score: ${hit.score}${single === null ? ' · composite of several workloads, no single elapsed time' : ''}`}
          >
            {ctx.scores[key].scored.length >= 2 &&
              hit.score === ctx.scores[key].scored[0].score && (
                <BestMark text="Fastest in this score" />
              )}
            <span className="score-value">×{hit.score.toFixed(2)}</span>
            <span className="score-time">
              {single === null ? 'composite' : seconds(single)}
            </span>
          </span>
        );
      },
    })),
    ...ctx.rows.map((row): MatrixColumn<MicroRecord> => ({
      id: row.op,
      label: row.label,
      title: row.title,
      group: ctx.views.branch.includes(row)
        ? 'Branching · seconds'
        : ctx.views.data.includes(row)
          ? 'Reads & writes · seconds'
          : 'Setup · seconds',
      numeric: true,
      timing: true,
      default: true,
      value: row.value,
      render: (record) =>
        row.value(record) === null ? (
          <span className="matrix-failure status-failed">
            <svg className="status-icon" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="8" className="status-disc" />
              <path
                d="M5.6 5.6l4.8 4.8m0-4.8l-4.8 4.8"
                className="status-glyph"
              />
            </svg>
            <span>Failed</span>
          </span>
        ) : (
          <span className="metric-value">{seconds(row.value(record))}</span>
        ),
    })),
    ...metadataColumns<MicroRecord>(),
  ];
}
function ScoreInputs() {
  const { bootstrap, state, update } = useApp(),
    rows = measurementRows(bootstrap.suite, state.mode).slice(
      3,
      bootstrap.suite.rows.length,
    );
  return (
    <Chip
      id="score-inputs"
      summary={
        <>
          <span className="chip-label">Score inputs</span>
          <span className="chip-value" id="score-input-count">
            {rows.filter((row) => state.ticked.has(row.op)).length} /{' '}
            {rows.length}
          </span>
        </>
      }
    >
      <div
        className="chip-menu"
        id="score-input-options"
        role="group"
        aria-label="Reads and writes score inputs"
      >
        <p className="score-input-note">
          Choose workloads for the reads &amp; writes score. At least one stays
          selected.
        </p>
        {rows.map((row, index) => (
          <label className="chip-option" key={row.op}>
            <input
              type="checkbox"
              id={`row-${index + 3}-no`}
              checked={state.ticked.has(row.op)}
              disabled={
                state.ticked.has(row.op) &&
                rows.filter((item) => state.ticked.has(item.op)).length === 1
              }
              aria-label={`Count ${row.label} in the reads & writes score`}
              onChange={(event) => {
                const ticked = new Set(state.ticked);
                if (event.currentTarget.checked) ticked.add(row.op);
                else ticked.delete(row.op);
                update({ ticked });
              }}
            />
            <span>{row.label}</span>
          </label>
        ))}
      </div>
    </Chip>
  );
}
export function MicrobenchView() {
  const { bootstrap, state, update, openDetails } = useApp(),
    groups = getMicroGroups(bootstrap, state),
    score = selectedScore(state.sort);
  const sample =
    groups[0]?.ctx ??
    microContext(bootstrap.suite, state.mode, state.ticked, []);
  const columns = columnsFor(sample, state, update),
    shown = groups.reduce(
      (total, group) => total + group.ctx.measured.length,
      0,
    );
  const filtered = [state.hosted, state.system, state.machine, state.tag].some(
    (map) => Object.values(map).some((value) => !value),
  );
  const nameOf = (record: MicroRecord) =>
    bootstrap.data.filter((item) => item.system === record.system).length > 1
      ? `${record.system} (${record.machine})`
      : record.system;
  const latest = bootstrap.data
    .map((record) => record.date)
    .sort()
    .at(-1);
  return (
    <>
      <article className="board-card" aria-label="Benchmark rankings">
        <MatrixToolbar columns={columns} />
        <div
          className="suite-view"
          id="micro-view"
          role="tabpanel"
          aria-labelledby="tab-micro"
        >
          <FilterChips>
            <ScoreInputs />
          </FilterChips>
          {!shown && (
            <div className="empty-state" id="empty-state">
              <div>
                <h2 className="empty-title" id="empty-title">
                  {bootstrap.data.length
                    ? 'No matches'
                    : 'No published results yet'}
                </h2>
                <p className="empty-description" id="empty-description">
                  {bootstrap.data.length
                    ? 'No Microbench results match this host configuration and filters. Select another host configuration or reset the filters.'
                    : `Microbench results appear here once they are published.${bootstrap.excluded.length ? ` See Methodology for ${plural(bootstrap.excluded.length, 'run')} without a result.` : ''}`}
                </p>
              </div>
            </div>
          )}
          <div id="groups">
            {groups.map((group) => {
              const groupColumns = columnsFor(group.ctx, state, update),
                result = group.ctx.scores[score],
                rank = group.ctx.ranks[score],
                ranked = result.scored.map((hit) => hit.e),
                order = [
                  ...(state.sortDesc ? [...ranked].reverse() : ranked),
                  ...group.ctx.measured.filter((record) => !rank.has(record)),
                ];
              const notes = SCORE_KEYS.flatMap((key) => [
                ...(group.ctx.scores[key].dropped.length
                  ? [
                      `${SCORE_NAMES[key]}: no measurements for ${group.ctx.scores[key].dropped.map((row) => row.label).join(', ')}.`,
                    ]
                  : []),
                ...group.ctx.scores[key].incomplete.map(
                  (hit) =>
                    `${nameOf(hit.e)} has no ${SCORE_NAMES[key]} score: missing ${hit.missing.map((row) => row.label).join(', ')}.`,
                ),
              ]);
              return (
                <section className="board-group" key={group.suffix}>
                  <div className="group-heading">
                    <h2>{group.title}</h2>
                    <span className="group-count">
                      {state.matrix.micro.search.trim()
                        ? `${group.ctx.measured.filter((record) => matrixMatches(record, state.matrix.micro.search)).length} of ${plural(group.ctx.measured.length, 'system')}`
                        : plural(group.ctx.measured.length, 'system')}{' '}
                      ·{' '}
                      {matrixSortNote(
                        state.matrix.micro,
                        groupColumns,
                        scoreName(score, group.ctx),
                      )}
                    </span>
                    {Object.values(group.ctx.scores).some(
                      (item) => item.scored.length >= 2,
                    ) && <HeatKey dimension="column" />}
                  </div>
                  <BenchmarkMatrix
                    id={`micro-${group.suffix}`}
                    label={`${group.title}: systems ranked by ${scoreName(score, group.ctx)} score, lower is better`}
                    rows={order}
                    columns={groupColumns}
                    rankOf={(record) => rank.get(record)}
                    nameOf={(record) => record.system}
                    metaOf={(record) => [record.machine, record.date]}
                    onInspect={(record, column, opener) =>
                      openMicroDetails(
                        openDetails,
                        state,
                        bootstrap.suite,
                        bootstrap.data,
                        record,
                        group.ctx,
                        opener,
                        column,
                      )
                    }
                  />
                  {notes.length > 0 && (
                    <ul className="table-notes">
                      {notes.map((note) => (
                        <li key={note}>{note}</li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </div>
        <footer className="matrix-footer">
          <p className="filter-meta" id="micro-meta">
            <span id="shown" aria-live="polite">
              {plural(shown, 'system')}
              {filtered ? ' · filtered' : ''}
            </span>{' '}
            ·{' '}
            <span id="updated">
              {latest ? `Last run ${latest}` : 'No published runs yet'}
            </span>
          </p>
          <a className="matrix-method-link" id="nav-method" href="#methodology">
            Methodology
          </a>
        </footer>
      </article>
      <div className="suite-more" id="micro-more">
        <div id="breakdowns">
          {groups.map((group) => (
            <MicroBreakdown
              key={group.suffix}
              {...group}
              suite={bootstrap.suite}
              mode={state.mode}
              onOpen={(record, opener) =>
                openMicroDetails(
                  openDetails,
                  state,
                  bootstrap.suite,
                  bootstrap.data,
                  record,
                  group.ctx,
                  opener,
                )
              }
            />
          ))}
        </div>
      </div>
    </>
  );
}

import { useApp } from '../../app/context';
import { Chip } from '../../components/chip';
import { Ramp } from '../../components/marks';
import { StatusChip } from '../../components/status';
import { isFiltered } from '../../domain/filter';
import { displayName, plural } from '../../domain/format';
import { hostKey } from '../../domain/host';
import { matchesSearch } from '../../domain/search';
import { MicroBreakdown } from './charts';
import { scoreColumnId } from './columns';
import { dataRows, measurementRows, scoreName, scoreNotes } from './domain';
import { microColumns, microGroups, type MicroGroup } from './groups';
import { BenchmarkMatrix, type MatrixColumn } from './matrix';
import { MatrixTools } from './toolbar';
import type { MicroRecord } from './types';

export { MicroMethodology } from './methodology';

/** The reads and writes workloads counted in that score. At least one stays selected. */
export function ScoreInputs() {
  const { bootstrap, state, dispatch } = useApp(),
    { ticked } = state.micro,
    rows = dataRows(
      measurementRows(bootstrap.suite, state.micro.mode)
        .slice(0, bootstrap.suite.rows.length)
        .map((row, index) => ({ row, index })),
    ),
    counted = rows.filter(({ row }) => ticked.has(row.op)).length;
  return (
    <Chip
      id="score-inputs"
      summary={
        <>
          <span className="chip-label">Score inputs</span>
          <span className="chip-value" id="score-input-count">
            {counted} / {rows.length}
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
        {rows.map(({ row, index }) => (
          <label className="chip-option" key={row.op}>
            <input
              type="checkbox"
              id={`row-${index}-no`}
              checked={ticked.has(row.op)}
              disabled={ticked.has(row.op) && counted === 1}
              aria-label={`Count ${row.label} in the reads & writes score`}
              onChange={(event) => {
                const next = new Set(ticked);
                if (event.currentTarget.checked) next.add(row.op);
                else next.delete(row.op);
                dispatch({ type: 'ticked', ticked: next });
              }}
            />
            <span>{row.label}</span>
          </label>
        ))}
      </div>
    </Chip>
  );
}

/** One comparison group: its heading, its matrix, the key, and the notes on what its scores leave out. */
function GroupMatrix({
  group,
  controls,
  onInspect,
}: {
  group: MicroGroup;
  /** Whether the heading holds the board's try selection and column chooser. Only the first group carries them. */
  controls: boolean;
  onInspect: (
    record: MicroRecord,
    column: MatrixColumn<MicroRecord> | null,
    opener: Element,
  ) => void;
}) {
  const { bootstrap, state, dispatch } = useApp(),
    { micro } = state,
    { ctx } = group,
    id = `micro-${group.suffix}`,
    columns = microColumns(ctx),
    rank = ctx.ranks[micro.sort],
    ranked = ctx.scores[micro.sort].scored.map((hit) => hit.record),
    order = [
      ...(micro.sortDesc ? [...ranked].reverse() : ranked),
      ...ctx.measured.filter((record) => !rank.has(record)),
    ],
    rankLabel = scoreName(micro.sort, ctx),
    metric = columns.find((column) => column.id === micro.metric),
    notes = scoreNotes(ctx, (record) => displayName(record, bootstrap.data)),
    shaded = Object.values(ctx.scores).some((item) => item.scored.length >= 2),
    failed = columns.some(
      (column) =>
        column.timing &&
        (micro.columns ? micro.columns.has(column.id) : column.default) &&
        ctx.measured.some((record) => column.value(record) === null),
    );
  return (
    <section className="board-group">
      <div className="t-head">
        <h2>{group.title}</h2>
        <p className="group-count">
          {micro.search.trim()
            ? `${ctx.measured.filter((record) => matchesSearch(record, micro.search)).length} of ${plural(ctx.measured.length, 'system')}`
            : plural(ctx.measured.length, 'system')}
          ,{' '}
          {metric
            ? `sorted by ${metric.label}, rank: ${rankLabel}`
            : `ranked by ${rankLabel}, lower is better`}
        </p>
        {controls && <MatrixTools columns={columns} />}
      </div>
      <BenchmarkMatrix
        id={id}
        label={`${group.title}: systems ranked by ${rankLabel} score, lower is better`}
        rows={order}
        columns={columns}
        view={{
          search: micro.search,
          columns: micro.columns,
          pin: micro.pin,
          sort: micro.metric
            ? { column: micro.metric, descending: micro.descending }
            : { column: scoreColumnId(micro.sort), descending: micro.sortDesc },
          page: micro.pages[id] ?? 0,
        }}
        rankOf={(record) => rank.get(record)}
        onInspect={onInspect}
        onSort={(column, descending) =>
          dispatch(
            column.score
              ? { type: 'scoreSort', sort: column.score, descending }
              : { type: 'metricSort', metric: column.id, descending },
          )
        }
        onPage={(page) => dispatch({ type: 'page', matrix: id, page })}
      />
      <div className="key" aria-label="Key">
        {shaded && (
          <p>
            <Ramp />
            Five steps per column, fastest darkest
          </p>
        )}
        <p>
          <span className="plate-chip" aria-hidden="true" />
          Sorted column. Pick a head to sort, again to reverse.
        </p>
        {shaded && (
          <p>
            <b className="ex">×1.00</b>Fastest in its column
          </p>
        )}
        <p>Scores relative to the fastest, which is ×1</p>
        <p>Times are batch totals in seconds</p>
        {failed && (
          <p className="st-key">
            <span className="na-chip" aria-hidden="true" />
            <span>No recorded time:</span>
            <StatusChip kind="failed" />
          </p>
        )}
      </div>
      {notes.length > 0 && (
        <ul className="table-notes">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The Microbench leaderboard: one matrix per comparison group with its key, the provenance line, then each group's measurements and charts. */
export function MicrobenchView() {
  const { bootstrap, state, openEvidence } = useApp(),
    { micro } = state,
    groups = microGroups(bootstrap, state.host, micro),
    measured = groups.flatMap((group) => group.ctx.measured),
    search = micro.search.trim(),
    latest = bootstrap.data
      .filter((record) => hostKey(record, bootstrap.phase) === state.host)
      .map((record) => record.date)
      .sort()
      .at(-1);
  const inspect = (
    record: MicroRecord,
    column: MatrixColumn<MicroRecord> | null,
    opener: Element,
  ) =>
    openEvidence({
      suite: 'micro',
      record,
      column: column?.id ?? null,
      opener: opener.id,
    });
  return (
    <div
      className="suite-view"
      id="micro-view"
      role="tabpanel"
      aria-labelledby="tab-micro"
    >
      {!measured.length && (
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
        {groups.map((group, index) => (
          <GroupMatrix
            key={group.suffix}
            group={group}
            controls={index === 0}
            onInspect={inspect}
          />
        ))}
      </div>
      <p className="prov" id="micro-meta">
        <span id="micro-shown" aria-live="polite">
          {search
            ? `${measured.filter((record) => matchesSearch(record, micro.search)).length} of `
            : ''}
          {plural(measured.length, 'system')}
          {isFiltered(micro.filters) ? ' after filters' : ''} on this host
          configuration{search ? ' match the search' : ''}.
        </span>{' '}
        <span id="micro-updated">
          {latest ? (
            <>
              Last run <span className="nowrap">{latest}.</span>
            </>
          ) : (
            'No runs for this host configuration.'
          )}
        </span>{' '}
        <a className="link" id="nav-method" href="#methodology">
          Methodology
        </a>
      </p>
      {groups.map((group) => (
        <MicroBreakdown
          key={group.suffix}
          {...group}
          suite={bootstrap.suite}
          mode={micro.mode}
          onOpen={(record, opener) => inspect(record, null, opener)}
        />
      ))}
    </div>
  );
}

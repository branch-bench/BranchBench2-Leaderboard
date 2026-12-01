import { useEffect, useMemo, useState } from 'react';
import { BoardControls } from '../../app/board-controls';
import { useCellEvidence } from '../../app/cell-evidence';
import { useApp } from '../../app/context';
import { routeHash } from '../../app/routes';
import { ExecutionModeControl } from '../../components/execution-mode';
import { Icon } from '../../components/icon';
import { Ramp } from '../../components/marks';
import { Select } from '../../components/select';
import { OutcomeChip } from '../../components/status';
import { clearFilters, isFiltered } from '../../domain/filter';
import { fixed, plural, presetLabel } from '../../domain/format';
import { matchesSearch } from '../../domain/search';
import { ArchiveEvidencePanel } from './archive';
import { archiveOptions, archiveRowId, archiveRows } from './archive-model';
import { timetableSeconds, timetableStatus } from './domain';
import { cellId, orderBy, statsFor } from './board';
import { Figure5Chart } from './figure5';
import { useCatalog, useMacroSelection } from './hooks';
import { PairedPanel } from './panel';
import { RankChart } from './rankchart';
import { useResult } from './result';
import { comparisonLabel, otherModeComparison } from './selection';
import { Timetable } from './timetable';
import type { ArchiveRun, TimetableRow, WorkflowKey } from './types';

export { MacroMethodology } from './methodology';
export { WorkflowExplorer } from './explorer';
export { WorkflowRanking } from './ranking';

const NO_TIME = ['failed', 'unsupported', 'timed_out'] as const;

/** The Macrobench leaderboard: the timetable with its paired panel, the key, and who leads where below. */
export function MacrobenchView() {
  const { state } = useApp();
  return <MacroBoard key={state.macro.archive.split('/')[0]} />;
}

function MacroBoard() {
  const { bootstrap, state, dispatch, navigate } = useApp(),
    { macro } = state,
    selection = useMacroSelection(),
    group = selection.group,
    { keys, workflow } = useCatalog(),
    rank = macro.rank,
    search = macro.search,
    archiveList = archiveOptions(bootstrap),
    preview = archiveList.find((option) => option.value === macro.archive),
    records: readonly TimetableRow[] = preview
      ? archiveRows(bootstrap.macroArchive, preview.value)
      : group.rows,
    stats = statsFor(group.rows, keys),
    tableStats = preview ? statsFor(records, keys) : stats,
    matching = records.filter((row) => matchesSearch(row, search)),
    campaigns = matching.filter((row) => 'attempts' in row),
    shown = new Set(matching),
    rows = orderBy(matching, tableStats[rank], macro.rankDesc),
    result = useResult({ rows: campaigns, stats, sourceId: cellId }),
    archive = useCellEvidence<ArchiveRun>('archive-evidence-title'),
    [hover, setHover] = useState<string | null>(null),
    [pin, setPin] = useState<string | null>(null);
  const archived = archive.selection;
  const leader = preview
    ? tableStats[rank].timed.find((entry) => shown.has(entry.campaign))
        ?.campaign
    : null;
  const leadingRun = leader && 'runs' in leader ? leader.runs.get(rank) : null;
  const archiveId = archived ? archiveRowId(archived) : null;
  const visibleArchive =
    archived && matching.some((row) => 'id' in row && row.id === archiveId)
      ? archived
      : null;
  const dismissArchive = archive.dismiss;
  useEffect(() => {
    if (archived && !visibleArchive) dismissArchive();
  }, [archived, visibleArchive, dismissArchive]);
  const sortBy = (key: WorkflowKey) => {
    result.dismiss();
    archive.dismiss();
    dispatch({
      type: 'rank',
      workflow: key,
      descending: key === rank ? !macro.rankDesc : false,
    });
  };
  const stepWorkflow = (direction: 1 | -1) => {
    const next = keys[keys.indexOf(rank) + direction];
    if (next) dispatch({ type: 'rank', workflow: next, descending: false });
  };
  const toRanking = () => navigate(routeHash(state, bootstrap, '#ranking'));
  const resetFilters = () =>
    dispatch({
      type: 'filters',
      suite: 'macro',
      filters: clearFilters(macro.filters),
    });
  const clearSearch = () => {
    dispatch({ type: 'search', suite: 'macro', search: '' });
    document.getElementById('matrix-search')?.focus();
  };
  const latest = selection.selected
      .map((campaign) => campaign.started.slice(0, 10))
      .sort()
      .at(-1),
    filtered = isFiltered(macro.filters),
    missing = NO_TIME.filter((kind) =>
      matching.some((row) =>
        keys.some(
          (key) =>
            timetableSeconds(row, key) === null &&
            timetableStatus(row, key)?.kind === kind,
        ),
      ),
    ),
    nativeOnly = preview
      ? preview.nativeOnly
      : selection.selected[0]?.native_only,
    otherArchive =
      preview && nativeOnly != null
        ? archiveList.find(
            (option) =>
              option.archive === preview.archive &&
              option.nativeOnly === !nativeOnly,
          )
        : undefined,
    showingArchive = Boolean(preview),
    otherComparison = useMemo(
      () => (showingArchive ? undefined : otherModeComparison(selection)),
      [showingArchive, selection],
    ),
    sample = tableStats[rank].fastest,
    slowest = tableStats[rank].timed.at(-1)?.time;
  const empty =
    !preview && !selection.onHost.length ? (
      'No macrobenchmark results for this host configuration. Select another host configuration.'
    ) : !preview && !records.length ? (
      <>
        No system matches these filters.{' '}
        <button type="button" className="link" onClick={resetFilters}>
          Reset the filters
        </button>
      </>
    ) : (
      <>
        No system matches “{search.trim()}”.{' '}
        <button type="button" className="link" onClick={clearSearch}>
          Clear the search
        </button>
      </>
    );
  return (
    <>
      <div
        className="body board-view"
        id="macro-view"
        role="tabpanel"
        aria-labelledby="tab-macro"
      >
        <div className="t-head">
          <div>
            <h2 id="macro-title">Agent scenarios</h2>
            <p>
              {preview
                ? 'BB2 archive preview · Hardware not recorded'
                : 'Each scenario ranks on its own, so there is no overall score.'}
            </p>
          </div>
          <p className="prov" id="macro-meta">
            <span id="macro-shown">
              {search.trim() ? `${matching.length} of ` : ''}
              {plural(records.length, 'system')}
              {search.trim() ? ' match the search' : ''}
              {!preview && filtered ? ' after filters' : ''}.
            </span>{' '}
            {!preview && (
              <>
                {selection.selected[0] && (
                  <span>{presetLabel(selection.selected[0].preset)}. </span>
                )}
                <span id="macro-updated">
                  {latest
                    ? `Last run ${latest}.`
                    : 'No runs for this host configuration.'}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="tbl">
          <div className="table-tools">
            <p className="table-caption">
              {preview
                ? 'Wall-clock time in seconds from one archived run per system and scenario.'
                : 'Wall-clock time in seconds, excluding setup.'}{' '}
              Only correct runs receive a rank.
            </p>
            {nativeOnly != null ? (
              <ExecutionModeControl
                simulation={!nativeOnly}
                otherModeAvailable={Boolean(otherArchive || otherComparison)}
                onChange={(simulation) => {
                  if (simulation === !nativeOnly) return;
                  result.dismiss();
                  archive.dismiss();
                  if (otherArchive)
                    dispatch({ type: 'archive', archive: otherArchive.value });
                  if (otherComparison)
                    dispatch({
                      type: 'comparison',
                      comparison: otherComparison,
                    });
                }}
              />
            ) : preview ? (
              <span>Execution mode: Not recorded</span>
            ) : null}
            {!preview &&
              selection.comparisons.length > (otherComparison ? 2 : 1) && (
                <Select
                  id="macro-comparison"
                  className="host"
                  label="Comparison"
                  options={selection.comparisons.map((comparison) => ({
                    value: comparison.group,
                    label: comparisonLabel(comparison, selection.comparisons),
                  }))}
                  value={selection.comparison}
                  onChange={(comparison) => {
                    result.dismiss();
                    dispatch({ type: 'comparison', comparison });
                  }}
                />
              )}
            <BoardControls showFilters={!preview} />
          </div>
          {rows.length > 0 && (
            <p className="m-route">
              Sorted by <strong>{workflow(rank).name}</strong>.{' '}
              {!preview && (
                <button type="button" className="link" onClick={toRanking}>
                  End-to-end performance
                </button>
              )}
            </p>
          )}
          <Timetable
            rows={rows}
            all={records}
            stats={tableStats}
            sorted={rank}
            descending={macro.rankDesc}
            selected={
              visibleArchive && archiveId
                ? { id: archiveId, key: visibleArchive.scenario }
                : result.pick
            }
            highlight={hover ?? pin}
            empty={empty}
            onSort={sortBy}
            onOpen={(row, key, opener) => {
              if ('attempts' in row) {
                result.open(row, key, opener);
              } else {
                const run = row.runs.get(key);
                if (run) archive.open(run, opener);
              }
            }}
            onHover={setHover}
          />
        </div>
        <PairedPanel
          result={result}
          stats={stats}
          shown={shown}
          archiveLead={
            preview
              ? leadingRun
                ? {
                    system: leadingRun.system,
                    time: leadingRun.elapsed_sec,
                    open: (opener) => archive.open(leadingRun, opener),
                  }
                : null
              : undefined
          }
          workflowKey={rank}
          onStepWorkflow={stepWorkflow}
          onRank={preview ? undefined : toRanking}
        />
        {visibleArchive && (
          <ArchiveEvidencePanel run={visibleArchive} onClose={archive.close} />
        )}
        <div className="below">
          {rows.length > 0 && (
            <div className="key" aria-label="Key">
              <p>
                <Ramp />
                Wall-clock time (s). Each scenario has its own color scale.
                Darker cells are faster within that scenario.
              </p>
              <p>
                <span className="plate-chip" aria-hidden="true" />
                The blue column is sorted (
                <Icon kind="sortAsc" className="icon key-sort-icon" /> fastest
                first, <Icon kind="sortDesc" className="icon key-sort-icon" />{' '}
                slowest first). Select a column title to sort by it. Select it
                again to reverse the order.
              </p>
              {sample !== null &&
                slowest !== undefined &&
                tableStats[rank].timed.length > 1 && (
                  <p>
                    {workflow(rank).name}: {fixed(sample)} to {fixed(slowest)} s
                  </p>
                )}
              {rows.some((row) => !tableStats[rank].rank.has(row)) && (
                <p>— means no rank in the sorted scenario.</p>
              )}
              {missing.length > 0 && (
                <p className="st-key">
                  <span className="na-chip" aria-hidden="true" />
                  <span>No recorded time:</span>
                  {missing.map((kind) => (
                    <OutcomeChip key={kind} kind={kind} />
                  ))}
                </p>
              )}
            </div>
          )}
        </div>
        {records.length > 0 && (
          <>
            <RankChart
              rows={records}
              shown={shown}
              stats={tableStats}
              sorted={rank}
              hover={hover}
              pin={pin}
              onHover={setHover}
              onPin={setPin}
            />
            <Figure5Chart
              rows={records}
              shown={shown}
              stats={tableStats}
              sorted={rank}
              verbs={bootstrap.verbs}
              hover={hover}
              pin={pin}
              onHover={setHover}
              onPin={setPin}
            />
          </>
        )}
      </div>
    </>
  );
}

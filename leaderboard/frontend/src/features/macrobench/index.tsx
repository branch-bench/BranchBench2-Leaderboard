import { useState } from 'react';
import { BoardControls } from '../../app/board-controls';
import { useCellEvidence } from '../../app/cell-evidence';
import { useApp } from '../../app/context';
import { routeHash } from '../../app/routes';
import { Ramp } from '../../components/marks';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import { clearFilters, isFiltered } from '../../domain/filter';
import { fixed, plural } from '../../domain/format';
import { matchesSearch } from '../../domain/search';
import { HistoricalArchive } from './archive';
import { completion, statusKind } from './domain';
import { cellId, orderBy, statsFor } from './board';
import { useCatalog, useMacroSelection } from './hooks';
import { PairedPanel } from './panel';
import { RankChart } from './rankchart';
import { useResult } from './result';
import { Timetable } from './timetable';
import type { ArchiveRun, WorkflowKey } from './types';

export { MacroMethodology } from './methodology';
export { WorkflowExplorer } from './explorer';
export { WorkflowRanking } from './ranking';

const NO_TIME = [
  'failed',
  'timed_out',
  'incomplete',
  'unsupported',
  'unranked',
] as const;

/** The Macrobench leaderboard: the timetable with its paired panel, the key, and who leads where below. */
export function MacrobenchView() {
  const { bootstrap, state, dispatch, navigate } = useApp(),
    { macro } = state,
    selection = useMacroSelection(),
    group = selection.group,
    { keys, workflow } = useCatalog(),
    rank = macro.rank,
    search = macro.search,
    stats = statsFor(group.rows, keys),
    matching = group.rows.filter((row) => matchesSearch(row, search)),
    shown = new Set(matching),
    rows = orderBy(matching, stats[rank], macro.rankDesc),
    result = useResult({ rows: matching, stats, sourceId: cellId }),
    archive = useCellEvidence<ArchiveRun>('archive-evidence-title'),
    [hover, setHover] = useState<string | null>(null),
    [pin, setPin] = useState<string | null>(null);
  const sortBy = (key: WorkflowKey) => {
    result.dismiss();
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
            completion(row, key) === null &&
            statusKind(row.attempts[key]) === kind,
        ),
      ),
    ),
    sample = stats[rank].fastest;
  const empty = !selection.onHost.length ? (
    'No macrobenchmark results for this host configuration. Select another host configuration.'
  ) : !group.rows.length ? (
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
            <h2 id="macro-title">Agent workflows</h2>
            <p>Each workflow ranks on its own, so there is no overall score.</p>
          </div>
          <p className="prov" id="macro-meta">
            <span id="macro-shown">
              {search.trim() ? `${matching.length} of ` : ''}
              {plural(group.rows.length, 'system')}
              {filtered ? ' after filters' : ''} on this host configuration
              {group.nativeOnly ? ', native-only mode' : ''}
              {search.trim() ? ' match the search' : ''}.
            </span>{' '}
            <span id="macro-updated">
              {latest
                ? `Last run ${latest}.`
                : 'No runs for this host configuration.'}
            </span>
          </p>
        </div>
        <div className="tbl">
          <div className="table-tools">
            <p className="table-caption">
              Completion time in seconds. The table shows a time only when every
              expected work unit and applicable correctness check passes.
            </p>
            <BoardControls />
          </div>
          {rows.length > 0 && (
            <p className="m-route">
              Sorted by <strong>{workflow(rank).name}</strong>.{' '}
              <button type="button" className="link" onClick={toRanking}>
                End-to-end performance
              </button>
            </p>
          )}
          <ScrollRegion
            label="Agent workflows: completion time per system and workflow"
            remember={{ group: 'macro', key: 'timetable' }}
          >
            <Timetable
              rows={rows}
              all={group.rows}
              stats={stats}
              sorted={rank}
              descending={macro.rankDesc}
              selected={result.pick}
              highlight={hover ?? pin}
              empty={empty}
              onSort={sortBy}
              onOpen={(row, key, opener) => {
                archive.dismiss();
                result.open(row, key, opener);
              }}
              onHover={setHover}
            />
          </ScrollRegion>
        </div>
        <PairedPanel
          result={result}
          stats={stats}
          shown={shown}
          workflowKey={rank}
          onStepWorkflow={stepWorkflow}
          onRank={toRanking}
        />
        <div className="below">
          {rows.length > 0 && (
            <div className="key" aria-label="Key">
              <p>
                <Ramp />
                Five color steps per column. Darker cells are faster.
              </p>
              <p>
                <span className="plate-chip" aria-hidden="true" />
                The blue column is sorted. Select a column title to sort by it.
                Select it again to reverse the order.
              </p>
              {sample !== null && (
                <p>
                  <b className="ex">{fixed(sample)}</b>Fastest in its column
                </p>
              )}
              {missing.length > 0 && (
                <p className="st-key">
                  <span className="na-chip" aria-hidden="true" />
                  <span>No recorded time:</span>
                  {missing.map((kind) => (
                    <StatusChip key={kind} kind={kind} />
                  ))}
                </p>
              )}
            </div>
          )}
        </div>
        {group.rows.length > 0 && (
          <RankChart
            rows={group.rows}
            shown={shown}
            stats={stats}
            sorted={rank}
            hover={hover}
            pin={pin}
            onHover={setHover}
            onPin={setPin}
          />
        )}
        <HistoricalArchive
          selection={archive.selection}
          onOpen={(run, opener) => {
            result.dismiss();
            archive.open(run, opener);
          }}
          onClose={archive.close}
        />
      </div>
    </>
  );
}

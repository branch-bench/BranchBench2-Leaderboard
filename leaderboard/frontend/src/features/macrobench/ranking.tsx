import type { CSSProperties } from 'react';
import { useApp } from '../../app/context';
import { Ramp, SystemName } from '../../components/marks';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import { clearFilters, isFiltered } from '../../domain/filter';
import { fixed } from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { matchesSearch } from '../../domain/search';
import {
  analysisWorkerTime,
  completion,
  opCounts,
  statusKind,
  VERBS,
} from './domain';
import { orderBy, rowKey, statsFor } from './board';
import { useCatalog, useMacroSelection } from './hooks';
import { PairedPanel } from './panel';
import { useResult } from './result';
import type { MacroRecord, WorkflowKey } from './types';

const nameId = (row: MacroRecord) => `name-${row.campaign_id}`;

/** Mean time per successful call of each branch operation, shaded within its column. */
function OperationTable({
  rows,
  workflowKey,
}: {
  rows: readonly MacroRecord[];
  workflowKey: WorkflowKey;
}) {
  const counts = rows.map((row) => opCounts(row.attempts[workflowKey]) ?? {});
  const verbs = VERBS.filter((verb) =>
    counts.some((count) => {
      const c = count[verb.toUpperCase()];
      return c && c.ok + c.failed + c.unsupported > 0;
    }),
  );
  if (!rows.length || !verbs.length) return null;
  const means = verbs.map((verb) =>
    counts.map((count) => {
      const c = count[verb.toUpperCase()];
      return c && c.ok ? (c.ok_seconds / c.ok) * 1000 : null;
    }),
  );
  const heat = means.map((column) => heatColumn(column));
  return (
    <section className="sect" aria-labelledby="ops-title">
      <div className="t-head">
        <h2 id="ops-title">Branch operation detail</h2>
        <p>
          Mean time per successful call in this workflow, including partial
          runs.
        </p>
      </div>
      <ScrollRegion label="Mean time per branch operation">
        <table className="timetable ops-t" aria-labelledby="ops-title">
          <colgroup>
            <col className="c-sys" />
            {verbs.map((verb) => (
              <col key={verb} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="sys">
                System
              </th>
              {verbs.map((verb) => (
                <th key={verb} scope="col">
                  {verb[0]?.toUpperCase()}
                  {verb.slice(1)}
                  {' (ms)'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={row.campaign_id}>
                <th scope="row" className="sys">
                  <SystemName row={row} />
                </th>
                {verbs.map((verb, v) => {
                  const c = counts[r]?.[verb.toUpperCase()],
                    calls = c ? c.ok + c.failed + c.unsupported : 0,
                    mean = means[v][r],
                    level = heat[v].level(mean),
                    title = calls
                      ? `${c?.ok ?? 0} of ${calls} calls succeeded`
                      : 'Not called in this workflow';
                  if (mean === null)
                    return (
                      <td key={verb} className="tile na" title={title}>
                        <span className="cell-s">
                          {!calls ? (
                            <span className="none">Not called</span>
                          ) : (
                            <StatusChip
                              kind={c?.failed ? 'failed' : 'unsupported'}
                            />
                          )}
                        </span>
                      </td>
                    );
                  return (
                    <td
                      key={verb}
                      className={level ? `tile h${level}` : 'tile'}
                      title={title}
                    >
                      <span
                        className={
                          mean === heat[v].fastest ? 'cell-s fast' : 'cell-s'
                        }
                      >
                        {mean.toFixed(1)}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <div className="key">
        <p>
          <Ramp />
          Five steps per column, fastest darkest
        </p>
        <p>Milliseconds per call</p>
        <p className="st-key">
          <span>Stays visible:</span>
          <StatusChip kind="unsupported" />
          <StatusChip kind="failed" />
        </p>
      </div>
    </section>
  );
}

/** One workflow's ranking: zero-based bars, seconds, worker time, then the per-call operation detail. */
export function WorkflowRanking() {
  const { state, dispatch } = useApp(),
    { macro } = state,
    { keys } = useCatalog(),
    key = macro.rank,
    group = useMacroSelection().group,
    search = macro.search,
    stats = statsFor(group.rows, keys),
    shown = group.rows.filter((row) => matchesSearch(row, search)),
    ordered = orderBy(shown, stats[key]),
    ranked = ordered.filter((row) => completion(row, key) !== null),
    rest = ordered.filter((row) => completion(row, key) === null),
    slowest = Math.max(0, ...ranked.map((row) => completion(row, key) ?? 0)),
    fastest = stats[key].fastest,
    result = useResult({ rows: shown, stats, sourceId: nameId }),
    filtered = Boolean(search.trim()) || isFiltered(macro.filters);
  const clear = () => {
    dispatch({ type: 'search', suite: 'macro', search: '' });
    dispatch({
      type: 'filters',
      suite: 'macro',
      filters: clearFilters(macro.filters),
    });
  };
  const stepWorkflow = (direction: 1 | -1) => {
    const next = keys[keys.indexOf(key) + direction];
    if (next) dispatch({ type: 'rank', workflow: next });
  };
  const row = (campaign: MacroRecord) => {
    const time = completion(campaign, key),
      worker = analysisWorkerTime(campaign, key),
      open = result.pick?.id === rowKey(campaign);
    return (
      <tr
        key={campaign.campaign_id}
        className={open ? 'picked' : undefined}
        onClick={(event) => {
          if (!(event.target as HTMLElement).closest('button'))
            result.open(campaign, key);
        }}
      >
        <td className="rank">
          {time !== null ? stats[key].rank.get(campaign) : '—'}
        </td>
        <th scope="row" className="sys">
          <button
            type="button"
            className="name-btn"
            id={nameId(campaign)}
            onClick={(event) => result.open(campaign, key, event.currentTarget)}
          >
            <SystemName row={campaign} />
          </button>
        </th>
        <td className={time !== null && time === fastest ? 'num fast' : 'num'}>
          {time !== null ? fixed(time) : ''}
        </td>
        <td className="bar-cell">
          {time !== null ? (
            <span className="bar-track">
              <span
                className="bar-fill"
                style={
                  {
                    '--w': `${slowest > 0 ? ((time / slowest) * 100).toFixed(1) : 0}%`,
                  } as CSSProperties
                }
              />
            </span>
          ) : (
            <StatusChip kind={statusKind(campaign.attempts[key])} />
          )}
        </td>
        <td className="num dim">{worker ? fixed(worker.branch_sec) : ''}</td>
        <td className="num dim">{worker ? fixed(worker.data_sec) : ''}</td>
      </tr>
    );
  };
  return (
    <div className="body detail-view" id="ranking-view">
      <div className="t-head">
        <h2 id="ranking-title">Completion time</h2>
        <p>
          {filtered ? (
            <>
              The leaderboard filters hide some systems.{' '}
              <button type="button" className="link" onClick={clear}>
                Show all systems
              </button>
            </>
          ) : (
            'Lower is better. Bars start at zero.'
          )}
        </p>
      </div>
      <div className="main">
        <ScrollRegion label="Workflow completion time by system">
          <table className="rank-t" aria-labelledby="ranking-title">
            <colgroup>
              <col className="c-rank" />
              <col className="c-sys" />
              <col className="c-num" />
              <col />
              <col className="c-num" />
              <col className="c-num" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col" className="rank">
                  Rank
                </th>
                <th scope="col" className="sys">
                  System
                </th>
                <th scope="col">Seconds</th>
                <th scope="col" className="sys">
                  Completion time
                </th>
                <th scope="col">Branch ops, worker-s</th>
                <th scope="col">Data ops, worker-s</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map(row)}
              {rest.length > 0 && (
                <tr className="rest-head">
                  <td />
                  <td colSpan={5}>Not ranked: no verified attempt</td>
                </tr>
              )}
              {rest.map(row)}
              {!ordered.length && (
                <tr>
                  <td className="empty" colSpan={6}>
                    No system matches these filters.{' '}
                    <button type="button" className="link" onClick={clear}>
                      Show all systems
                    </button>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </ScrollRegion>
        <div className="key">
          {fastest !== null && (
            <p>
              <b className="ex">{fixed(fastest)}</b>Fastest
            </p>
          )}
          <p>
            Completion time is wall-clock seconds. Branch ops and data ops are
            worker-seconds: the summed latency of the agents’ operations across
            concurrent agents, without spine traffic or retry waits. Worker-
            seconds can exceed wall-clock seconds.
          </p>
        </div>
        <OperationTable rows={ordered} workflowKey={key} />
      </div>
      <PairedPanel
        result={result}
        stats={stats}
        shown={new Set(shown)}
        workflowKey={key}
        detail
        onStepWorkflow={stepWorkflow}
      />
    </div>
  );
}

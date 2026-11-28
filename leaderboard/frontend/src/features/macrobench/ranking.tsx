import type { CSSProperties } from 'react';
import { useApp } from '../../app/context';
import { SystemName } from '../../components/marks';
import { ScrollRegion } from '../../components/scroll-region';
import { clearFilters, isFiltered } from '../../domain/filter';
import { fixed } from '../../domain/format';
import { matchesSearch } from '../../domain/search';
import { STATUS_LABELS } from '../../domain/status';
import {
  analysisWorkerTime,
  completion,
  scenarioDataWorkerSec,
  statusKind,
} from './domain';
import { orderBy, rowKey, statsFor } from './board';
import { useCatalog, useMacroSelection } from './hooks';
import { PairedPanel } from './panel';
import { useResult } from './result';
import type { MacroRecord } from './types';

const nameId = (row: MacroRecord) => `name-${row.campaign_id}`;

/** One workflow's ranking: zero-based completion-time bars in seconds alongside branch and data worker-seconds. */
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
      dataSec = worker ? scenarioDataWorkerSec(worker, key) : null,
      kind = statusKind(campaign.attempts[key]),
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
            <span className="rank-status">
              <span className={`status-chip status-${kind}`}>
                <span className="outcome-mark outcome-fail" aria-hidden="true">
                  ✗
                </span>
                <span className="status-word">{STATUS_LABELS[kind]}</span>
              </span>
            </span>
          )}
        </td>
        <td className="num dim">{worker ? fixed(worker.branch_sec) : ''}</td>
        <td
          className="num dim"
          title={
            worker && dataSec === null ? 'Not recorded in summary' : undefined
          }
          aria-label={
            worker && dataSec === null ? 'Not recorded in summary' : undefined
          }
        >
          {dataSec !== null ? fixed(dataSec) : worker ? '—' : ''}
        </td>
      </tr>
    );
  };
  return (
    <div className="body detail-view" id="ranking-view">
      <div className="t-head">
        <h2 id="ranking-title">Wall-clock elapsed time</h2>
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
        <ScrollRegion label="Scenario wall-clock elapsed time by system">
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
                  Wall-clock elapsed time
                </th>
                <th scope="col">Branch ops, worker-sec</th>
                <th scope="col">Data ops, worker-sec</th>
              </tr>
            </thead>
            <tbody>
              {ranked.map(row)}
              {rest.length > 0 && (
                <tr className="rest-head">
                  <td />
                  <td colSpan={5}>Not ranked: unsuccessful or not run</td>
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
            Wall-clock elapsed time is in seconds. Worker-seconds sum branch and
            data operation latencies across concurrent workers (excluding retry
            waits and S3/S4/S6 background spine traffic; S5 data ops include
            spine traffic). Worker-seconds can exceed wall-clock seconds.
          </p>
        </div>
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

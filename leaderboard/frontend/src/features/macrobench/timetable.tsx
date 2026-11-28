import { clsx } from 'clsx';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { SystemName } from '../../components/marks';
import { StatusChip } from '../../components/status';
import { useTip } from '../../components/tip';
import { fixed, ordinal } from '../../domain/format';
import {
  evidenceOutcome,
  outcomeLabel,
  PAPER_OUTCOMES,
  statusKind,
  timetableSeconds,
} from './domain';
import {
  cellId,
  heatFor,
  rowKey,
  tableRowId,
  type Pick,
  type Stats,
} from './board';
import { useCatalog } from './hooks';
import type { TimetableRow, WorkflowKey } from './types';

const FLIP_MS = 240;

/**
 * Workflows as columns and systems as rows, each time flush right in its column's ColorBrewer class.
 * The sorted column's head is the plate; picking another head slides the rows to their new places.
 */
export function Timetable<Row extends TimetableRow>({
  rows,
  all,
  stats,
  sorted,
  descending,
  selected,
  highlight,
  empty,
  onSort,
  onOpen,
  onHover,
}: {
  rows: readonly Row[];
  /** Every row of the comparison, which sets the shading whatever the search shows. */
  all: readonly Row[];
  stats: Readonly<Record<WorkflowKey, Stats<Row>>>;
  sorted: WorkflowKey;
  descending: boolean;
  selected: Pick | null;
  highlight: string | null;
  empty: ReactNode;
  onSort: (key: WorkflowKey) => void;
  onOpen: (row: Row, key: WorkflowKey, opener: HTMLButtonElement) => void;
  onHover: (id: string | null) => void;
}) {
  const tip = useTip(),
    { keys, workflow } = useCatalog(),
    heat = heatFor(all, keys);
  const body = useRef<HTMLTableSectionElement>(null),
    tops = useRef(new Map<string, number>()),
    order = useRef(`${sorted}:${descending}`);
  const ids = rows.map(tableRowId).join();
  // The row slide needs each row's place before a sort; read them only when the order or the rows change.
  useLayoutEffect(() => {
    const now = `${sorted}:${descending}`,
      reorder = order.current !== now,
      still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    order.current = now;
    const next = new Map<string, number>();
    for (const tr of body.current?.querySelectorAll<HTMLTableRowElement>(
      'tr[data-id]',
    ) ?? []) {
      const id = tr.dataset.id ?? '',
        before = tops.current.get(id);
      next.set(id, tr.offsetTop);
      if (reorder && !still && before !== undefined && before !== tr.offsetTop)
        tr.animate(
          [
            { transform: `translateY(${before - tr.offsetTop}px)` },
            { transform: 'none' },
          ],
          { duration: FLIP_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
        );
    }
    tops.current = next;
  }, [ids, sorted, descending]);
  // A reflow, such as a resize or a wrapped name, moves rows without a sort; keep the stored places current.
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      tops.current = new Map(
        [...element.querySelectorAll<HTMLTableRowElement>('tr[data-id]')].map(
          (tr) => [tr.dataset.id ?? '', tr.offsetTop],
        ),
      );
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <table className="timetable" id="macro-table" aria-labelledby="macro-title">
      <colgroup>
        <col className="c-rank" />
        <col className="c-sys" />
        {keys.map((key) => (
          <col key={key} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th scope="col" className="rank">
            Rank
          </th>
          <th scope="col" className="sys">
            System
          </th>
          {keys.map((key) => {
            const spec = workflow(key),
              on = key === sorted,
              order = descending ? 'Slowest first' : 'Fastest first';
            return (
              <th
                key={key}
                scope="col"
                className={on ? 'wf plate' : 'wf'}
                aria-sort={
                  on ? (descending ? 'descending' : 'ascending') : undefined
                }
              >
                <button
                  type="button"
                  className="head-btn"
                  id={`sort-${key}`}
                  aria-label={
                    on
                      ? `${spec.name} ${order.toLowerCase()}. Reverse the order`
                      : `Sort by ${spec.name}`
                  }
                  onClick={() => onSort(key)}
                >
                  {spec.head.map((line, index) => (
                    <span key={line} className="hd-line">
                      {index > 0 && ' '}
                      {line}
                    </span>
                  ))}
                  {on && (
                    <>
                      {' '}
                      <span className="head-order" aria-hidden="true">
                        {order}
                      </span>
                    </>
                  )}
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody ref={body}>
        {rows.map((row) => {
          const id = tableRowId(row),
            rank = stats[sorted].rank.get(row);
          return (
            <tr
              key={id}
              data-id={id}
              className={
                clsx(
                  selected?.id === rowKey(row) && 'picked',
                  highlight === id && 'hl',
                ) || undefined
              }
              onPointerEnter={() => onHover(id)}
              onPointerLeave={() => onHover(null)}
            >
              <td className="rank">{rank ?? ''}</td>
              <th scope="row" className="sys">
                {'attempts' in row ? (
                  <SystemName row={row} />
                ) : (
                  <span className="nm">{row.system}</span>
                )}
              </th>
              {keys.map((key) => {
                const time = timetableSeconds(row, key),
                  name = workflow(key).name,
                  open = selected?.id === rowKey(row) && selected.key === key;
                if (time === null) {
                  const attempt = 'attempts' in row ? row.attempts[key] : null;
                  const run = 'runs' in row ? row.runs.get(key) : null;
                  if (!attempt && !run)
                    return (
                      <td key={key} className="tile na">
                        <span className="cell" aria-label="Not recorded">
                          —
                        </span>
                      </td>
                    );
                  const outcome = evidenceOutcome(run?.evidence);
                  const kind = attempt
                    ? statusKind(attempt)
                    : outcome === 'invariant_failed'
                      ? 'failed'
                      : outcome === 'unsupported'
                        ? 'unsupported'
                        : run?.evidence.timed_out === true
                          ? 'timed_out'
                          : 'incomplete';
                  const reason = attempt?.outcome.reasons[0],
                    label = attempt
                      ? outcomeLabel(attempt)
                      : PAPER_OUTCOMES[outcome];
                  return (
                    <td key={key} className="tile na">
                      <button
                        type="button"
                        className={open ? 'cell sel' : 'cell'}
                        id={cellId(row, key)}
                        aria-label={`${row.system}, ${name}: ${label}${reason ? `. ${reason}` : ''}`}
                        onClick={(event) =>
                          onOpen(row, key, event.currentTarget)
                        }
                        {...tip.target(() => (
                          <>
                            <b>
                              {row.system}, {name}
                            </b>
                            {label}.{reason ? ` ${reason}` : ''}
                          </>
                        ))}
                      >
                        <StatusChip kind={kind} />
                      </button>
                    </td>
                  );
                }
                const place = stats[key].rank.get(row) ?? 0,
                  of = stats[key].timed.length,
                  level = heat[key]?.level(time),
                  fast = time === heat[key]?.fastest;
                return (
                  <td key={key} className={level ? `tile h${level}` : 'tile'}>
                    <button
                      type="button"
                      className={clsx('cell', fast && 'fast', open && 'sel')}
                      id={cellId(row, key)}
                      aria-label={`${row.system}, ${name}: ${fixed(time)} seconds, ${ordinal(place)} of ${of}`}
                      onClick={(event) => onOpen(row, key, event.currentTarget)}
                      {...tip.target(() => (
                        <>
                          <b>
                            {row.system}, {name}
                          </b>
                          {fixed(time)} s, {ordinal(place)} of {of}
                        </>
                      ))}
                    >
                      {fixed(time)}
                    </button>
                  </td>
                );
              })}
            </tr>
          );
        })}
        {!rows.length && (
          <tr>
            <td className="empty" colSpan={keys.length + 2}>
              {empty}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

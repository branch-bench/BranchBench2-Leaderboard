import { clsx } from 'clsx';
import type { ReactNode } from 'react';
import { Heatmap, type HeatmapColumn } from '../../components/heatmap';
import { Icon } from '../../components/icon';
import { SystemName } from '../../components/marks';
import { OutcomeChip } from '../../components/status';
import { useTip } from '../../components/tip';
import { fixed, ordinal, systemLabel } from '../../domain/format';
import type { HeatmapRow, RecordedHeatCell } from '../../domain/heat';
import { timetableStatus } from './domain';
import {
  cellId,
  heatFor,
  rowKey,
  tableRowId,
  timetableCell,
  type Pick,
  type Stats,
  type TimetableEntry,
} from './board';
import { useCatalog } from './hooks';
import { useRowSlide } from './row-slide';
import type { TimetableRow, WorkflowKey } from './types';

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
    heat = heatFor(all, keys),
    order = descending ? 'Slowest first' : 'Fastest first';
  const table = useRowSlide(
    `${sorted}:${descending}`,
    rows.map(tableRowId).join(),
  );

  const columns = keys.map((key): HeatmapColumn => {
    const spec = workflow(key),
      title = `${spec.name} (s)`,
      on = key === sorted;
    return {
      key,
      label: on
        ? `${title} ${order.toLowerCase()}. Reverse the order`
        : `Sort by ${title}`,
      head: (
        <>
          {spec.head.map((line, index) => (
            <span key={line} className="hd-line">
              {index > 0 && ' '}
              {line}
              {index === spec.head.length - 1 && (
                <>
                  {' (s)'}
                  {on && (
                    <span
                      className={clsx(
                        'head-order',
                        descending ? 'is-desc' : 'is-asc',
                      )}
                      data-order={descending ? 'desc' : 'asc'}
                      aria-hidden="true"
                    >
                      <Icon
                        kind={descending ? 'sortDesc' : 'sortAsc'}
                        className="icon head-order-icon"
                      />
                    </span>
                  )}
                </>
              )}
            </span>
          ))}
        </>
      ),
    };
  });

  const systems = rows.map((row): HeatmapRow<TimetableEntry<Row>> => {
    const rank = stats[sorted].rank.get(row);
    return {
      key: tableRowId(row),
      head:
        'attempts' in row ? (
          <SystemName row={row} />
        ) : (
          <span className="nm">{row.system}</span>
        ),
      rank:
        rank === undefined
          ? {
              kind: 'unranked',
              reason: `Not ranked: ${timetableStatus(row, sorted)?.label ?? 'Not recorded'}`,
            }
          : { kind: 'ranked', place: rank },
      cells: keys.map((key) => timetableCell(row, key, heat[key])),
    };
  });

  /** The control of one result: its time, or the outcome that stands in place of one. It opens the evidence. */
  const control = (
    cell: RecordedHeatCell<TimetableEntry<Row>>,
    open: boolean,
  ) => {
    const entry = cell.subject,
      { row, key } = entry,
      title = `${systemLabel(row, all)}, ${workflow(key).name}`,
      place = `${ordinal(stats[key].rank.get(row) ?? 0)} of ${stats[key].timed.length}`,
      reason = 'status' in entry && entry.status.reason;
    // The spoken label and the tooltip say the same thing, each in its own wording.
    const [spoken, shown] =
      'time' in entry
        ? [
            `${fixed(entry.time)} seconds, ${place}`,
            `${fixed(entry.time)} s, ${place}`,
          ]
        : [
            `${entry.status.label}${reason ? `. ${reason}` : ''}`,
            `${entry.status.label}.${reason ? ` ${reason}` : ''}`,
          ];
    return (
      <button
        type="button"
        className={clsx(
          'cell',
          cell.kind === 'value' && cell.fastest && 'fast',
          open && 'sel',
        )}
        id={cellId(row, key)}
        aria-label={`${title}: ${spoken}`}
        onClick={(event) => onOpen(row, key, event.currentTarget)}
        {...tip.target(() => (
          <>
            <b>{title}</b>
            {shown}
          </>
        ))}
      >
        {'time' in entry ? (
          fixed(entry.time)
        ) : (
          <OutcomeChip kind={entry.status.kind} word={entry.status.label} />
        )}
      </button>
    );
  };

  return (
    <Heatmap
      variant="timetable"
      regionLabel="Agent scenarios: wall-clock elapsed time per system and scenario"
      remember={{ group: 'macro', key: 'timetable' }}
      id="macro-table"
      aria-labelledby="macro-title"
      tableRef={table}
      corner="System"
      columns={columns}
      sort={{ key: sorted, descending, onSort }}
      groups={[{ key: 'systems', rows: systems }]}
      isSelected={({ row, key }) =>
        selected?.id === rowKey(row) && selected.key === key
      }
      highlight={highlight}
      onHighlight={onHover}
      empty={empty}
      renderCell={control}
    />
  );
}

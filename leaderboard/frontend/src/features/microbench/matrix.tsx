import { clsx } from 'clsx';
import { useMemo, type KeyboardEvent, type ReactNode } from 'react';
import {
  useTable,
  tableFeatures,
  rowSortingFeature,
  rowPaginationFeature,
  columnVisibilityFeature,
  columnPinningFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  createSortedRowModel,
  createPaginatedRowModel,
  createFilteredRowModel,
  type ColumnDef,
} from '@tanstack/react-table';
import { Icon } from '../../components/icon';
import { SystemName } from '../../components/marks';
import { ScrollRegion } from '../../components/scroll-region';
import { StatusChip } from '../../components/status';
import type { PublishedRecord } from '../../data/types';
import { displayName, figure, slug } from '../../domain/format';
import { heatColumn } from '../../domain/heat';
import { matchesSearch } from '../../domain/search';
import type { ScoreKey } from './types';

const PAGE_SIZE = 50;

export interface MatrixColumn<T> {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly numeric?: boolean;
  readonly timing?: boolean;
  readonly default?: boolean;
  /** The score a score column shows. Its order is the ranking, so sorting by it ranks rather than reorders. */
  readonly score?: ScoreKey;
  readonly value: (row: T) => string | number | null;
  readonly render?: (row: T) => ReactNode;
  readonly title?: string;
}
export interface MatrixView {
  readonly search: string;
  /** The visible column ids, or null for the default columns. */
  readonly columns: ReadonlySet<string> | null;
  readonly pin: string;
  readonly sort: { readonly column: string; readonly descending: boolean };
  readonly page: number;
}

const features = tableFeatures({
  rowSortingFeature,
  rowPaginationFeature,
  columnVisibilityFeature,
  columnPinningFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  sortedRowModel: createSortedRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  filteredRowModel: createFilteredRowModel(),
});

const numberOrNull = (value: string | number | null) =>
  typeof value === 'number' ? value : null;

/** Arrow keys move to the evidence button of the neighbouring cell; Home and End move to the row's first and last. */
function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
  const cell = event.currentTarget.closest('td'),
    row = cell?.parentElement;
  if (!cell || !(row instanceof HTMLTableRowElement)) return;
  const rows = Array.from(row.parentElement?.children ?? []),
    buttons = Array.from(row.querySelectorAll<HTMLButtonElement>('.cell')),
    buttonAt = (other: Element | undefined, index: number) =>
      other instanceof HTMLTableRowElement
        ? other.cells[index]?.querySelector<HTMLButtonElement>('.cell')
        : undefined;
  const moves: Record<string, () => HTMLButtonElement | null | undefined> = {
    ArrowLeft: () => buttonAt(row, cell.cellIndex - 1),
    ArrowRight: () => buttonAt(row, cell.cellIndex + 1),
    ArrowUp: () => buttonAt(rows[rows.indexOf(row) - 1], cell.cellIndex),
    ArrowDown: () => buttonAt(rows[rows.indexOf(row) + 1], cell.cellIndex),
    Home: () => buttons[0],
    End: () => buttons.at(-1),
  };
  const next = moves[event.key]?.();
  if (next) {
    event.preventDefault();
    next.focus();
  }
}

/**
 * A comparison matrix set as a timetable: rank and system, then one evidence button per cell. Search, visible columns,
 * sorting and pages change only what is shown; shading and the fastest weight always compare every row.
 */
export function BenchmarkMatrix<T extends PublishedRecord>({
  id,
  label,
  rows,
  columns,
  view,
  rankOf,
  onInspect,
  onSort,
  onPage,
}: {
  id: string;
  label: string;
  rows: readonly T[];
  columns: readonly MatrixColumn<T>[];
  view: MatrixView;
  rankOf: (row: T) => number | undefined;
  onInspect: (
    row: T,
    column: MatrixColumn<T> | null,
    opener: HTMLElement,
  ) => void;
  onSort: (column: MatrixColumn<T>, descending: boolean) => void;
  onPage: (page: number) => void;
}) {
  const data = useMemo(() => [...rows], [rows]);
  const definitions = useMemo<ColumnDef<typeof features, T>[]>(
    () => [
      {
        id: 'system',
        accessorFn: (record) => record.system,
        enableSorting: false,
      },
      ...columns.map((column): ColumnDef<typeof features, T> => ({
        id: column.id,
        accessorFn: (record) => {
          const value = column.value(record);
          return value === null || value === '' ? undefined : value;
        },
        sortUndefined: 'last',
        sortFn: (a, b) => {
          const x = column.value(a.original),
            y = column.value(b.original);
          return column.numeric
            ? Number(x) - Number(y)
            : String(x).localeCompare(String(y), undefined, { numeric: true });
        },
        enableGlobalFilter: false,
      })),
      { id: 'details', enableSorting: false, enableGlobalFilter: false },
    ],
    [columns],
  );
  const total = rows.filter((row) => matchesSearch(row, view.search)).length,
    pages = Math.ceil(total / PAGE_SIZE),
    page = Math.min(view.page, Math.max(0, pages - 1));
  // A score column's order is the ranking the rows arrive in; any other column reorders them.
  const reorders = !columns.find((column) => column.id === view.sort.column)
    ?.score;
  const table = useTable({
    features,
    data,
    columns: definitions,
    getRowId: (record) =>
      slug(
        record.folder ?? record.system,
        record.machine,
        record.execution_profile,
      ),
    autoResetPageIndex: false,
    state: {
      sorting: reorders
        ? [{ id: view.sort.column, desc: view.sort.descending }]
        : [],
      columnVisibility: Object.fromEntries(
        columns.map((c) => [
          c.id,
          view.columns ? view.columns.has(c.id) : Boolean(c.default),
        ]),
      ),
      columnPinning: {
        start: ['system', ...(view.pin ? [view.pin] : [])],
        end: ['details'],
      },
      pagination: { pageIndex: page, pageSize: PAGE_SIZE },
      globalFilter: view.search,
    },
    globalFilterFn: (row, _column, filter: unknown) =>
      matchesSearch(row.original, typeof filter === 'string' ? filter : ''),
  });
  const visible = [
    ...table.getStartVisibleLeafColumns(),
    ...table.getCenterVisibleLeafColumns(),
    ...table.getEndVisibleLeafColumns(),
  ].flatMap((shown) => {
    const found = columns.find((column) => column.id === shown.id);
    return found ? [found] : [];
  });
  const heat = new Map(
    visible.map((column) => [
      column.id,
      column.timing || column.score
        ? heatColumn(rows.map((row) => numberOrNull(column.value(row))))
        : null,
    ]),
  );
  return (
    <>
      <ScrollRegion label={label} remember={{ group: 'micro', key: id }}>
        <table className="timetable matrix" aria-label={label}>
          <thead>
            <tr>
              <th scope="col" className="rank">
                Rank
              </th>
              <th scope="col" className="sys">
                System
              </th>
              {visible.map((c) => {
                const active = view.sort.column === c.id,
                  descending = active && view.sort.descending;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    className={clsx(
                      'wf',
                      active && 'plate',
                      view.pin === c.id && 'pinned-col',
                    )}
                    aria-sort={
                      active
                        ? descending
                          ? 'descending'
                          : 'ascending'
                        : undefined
                    }
                  >
                    <button
                      type="button"
                      className="head-btn"
                      title={c.title ?? c.label}
                      aria-label={
                        active
                          ? `${c.label}, sorted ${descending ? 'slowest' : 'fastest'} first; sort ${descending ? 'fastest' : 'slowest'} first`
                          : `Sort by ${c.label}, fastest first`
                      }
                      onClick={() => onSort(c, active && !descending)}
                    >
                      {c.label}
                    </button>
                  </th>
                );
              })}
              <th scope="col" className="details">
                <span className="sr-only">Evidence</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {table.getRowModel().rows.map(({ original: record, id: rowId }) => (
              <tr key={rowId}>
                <td className="rank">{rankOf(record) ?? ''}</td>
                <th scope="row" className="sys">
                  <SystemName row={record} name={displayName(record, rows)} />
                </th>
                {visible.map((column) => {
                  const value = column.value(record),
                    scale = heat.get(column.id),
                    level = scale?.level(numberOrNull(value)),
                    fastest =
                      numberOrNull(value) !== null && value === scale?.fastest;
                  return (
                    <td
                      key={column.id}
                      className={clsx(
                        'tile',
                        level && `h${level}`,
                        column.timing && value === null && 'na',
                        view.pin === column.id && 'pinned-col',
                      )}
                    >
                      <button
                        className={clsx('cell', fastest && 'fast')}
                        type="button"
                        id={slug('cell', id, rowId, column.id)}
                        aria-haspopup="dialog"
                        onClick={(event) =>
                          onInspect(record, column, event.currentTarget)
                        }
                        onKeyDown={moveFocus}
                      >
                        <span className="sr-only">
                          {record.system}, {column.label}:{' '}
                        </span>
                        {column.render ? (
                          column.render(record)
                        ) : value === null ? (
                          column.timing ? (
                            <StatusChip kind="failed" />
                          ) : (
                            <span className="cell-absent">Not recorded</span>
                          )
                        ) : column.timing ? (
                          figure(Number(value))
                        ) : column.numeric ? (
                          value
                        ) : (
                          <span className="matrix-text">{value}</span>
                        )}
                        <span className="sr-only">. Open evidence</span>
                      </button>
                    </td>
                  );
                })}
                <td className="details">
                  <button
                    className="details-button"
                    type="button"
                    id={slug('details', id, rowId)}
                    aria-haspopup="dialog"
                    aria-label={`${record.system} details`}
                    onClick={(event) =>
                      onInspect(record, null, event.currentTarget)
                    }
                  >
                    Details
                    <Icon />
                  </button>
                </td>
              </tr>
            ))}
            {!total && (
              <tr>
                <td colSpan={visible.length + 3}>
                  <p className="matrix-no-matches">
                    No systems match this search. Clear the search or use fewer
                    words.
                  </p>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </ScrollRegion>
      {total > PAGE_SIZE && (
        <nav className="matrix-pagination" aria-label={`${label}: pages`}>
          <span>
            {page * PAGE_SIZE + 1} to {Math.min((page + 1) * PAGE_SIZE, total)}{' '}
            of {total} systems
          </span>
          {(
            [
              ['Previous', page - 1],
              ['Next', page + 1],
            ] as const
          ).map(([text, next]) => (
            <button
              key={text}
              type="button"
              className="button"
              disabled={next < 0 || next >= pages}
              onClick={() => onPage(next)}
            >
              {text}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}

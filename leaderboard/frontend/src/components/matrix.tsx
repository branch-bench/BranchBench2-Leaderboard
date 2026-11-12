import { useMemo, useState, type ReactNode, type HTMLAttributes } from 'react';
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
import { useApp } from '../app/context';
import type { MatrixState } from '../app/state';
import type { PublishedRecord } from '../data/types';
import { gib, HOSTING, PROFILE_LABELS, seconds, slug } from '../domain/format';
import { heatStyle } from '../domain/heat';
import { BestMark, Chip, Icon, ScrollRegion, SystemHeader } from './ui';

export interface MatrixColumn<T> {
  readonly id: string;
  readonly label: string;
  readonly group?: string;
  readonly numeric?: boolean;
  readonly timing?: boolean;
  readonly default?: boolean;
  readonly value: (row: T) => string | number | null;
  readonly render?: (row: T) => ReactNode;
  readonly headerExtra?: ReactNode;
  readonly headerProps?: HTMLAttributes<HTMLTableCellElement>;
  readonly title?: string;
  readonly onSort?: (descending: boolean) => void;
  readonly sorted?: boolean;
  readonly descending?: boolean;
}
type ColumnChoice = Pick<
  MatrixColumn<never>,
  'id' | 'label' | 'group' | 'default'
>;
export function matrixSortNote(
  view: MatrixState,
  columns: readonly Pick<MatrixColumn<never>, 'id' | 'label'>[],
  rankLabel: string,
): string {
  const column = columns.find((column) => column.id === view.sort);
  return column
    ? `sorted by ${column.label} · rank: ${rankLabel}`
    : `ranked by ${rankLabel} · lower is better`;
}
export const matrixMatches = (record: PublishedRecord, search: string) => {
  const text = [
    record.system,
    record.machine,
    record.version,
    'region' in record ? record.region : '',
    record.execution_profile,
    ...record.tags,
  ]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
  return search
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
};
export function metadataColumns<
  T extends PublishedRecord,
>(): MatrixColumn<T>[] {
  return [
    {
      id: 'hosting',
      label: 'Hosting',
      value: (e: T) => HOSTING[e.hosted],
      default: true,
    },
    {
      id: 'version',
      label: 'Version',
      value: (e: T) => e.version,
      default: true,
    },
    { id: 'machine', label: 'Machine', value: (e: T) => e.machine },
    {
      id: 'cpus',
      label: 'Logical CPUs',
      value: (e: T) => e.environment?.cpus ?? null,
      numeric: true,
    },
    {
      id: 'memory',
      label: 'Memory',
      value: (e: T) => gib(e.environment?.memory_bytes),
    },
    {
      id: 'capabilities',
      label: 'Capabilities',
      value: (e: T) => e.tags.join(', '),
    },
    {
      id: 'region',
      label: 'Region',
      value: (e: T) => ('region' in e ? String(e.region ?? '') : null),
    },
    {
      id: 'date',
      label: 'Run date',
      value: (e: T) => e.date ?? e.started?.slice(0, 10) ?? null,
    },
    {
      id: 'profile',
      label: 'Execution profile',
      value: (e: T) =>
        PROFILE_LABELS[e.execution_profile] ?? e.execution_profile,
    },
  ].map((column) => ({ ...column, group: 'Configuration' }));
}
function useMatrixUpdate() {
  const { state, update } = useApp();
  return (patch: Partial<MatrixState>) =>
    update({
      matrix: {
        ...state.matrix,
        [state.suite]: { ...state.matrix[state.suite], ...patch },
      },
    });
}
export function MatrixToolbar({
  columns,
}: {
  columns: readonly ColumnChoice[];
}) {
  const { state, update } = useApp(),
    view = state.matrix[state.suite],
    change = useMatrixUpdate(),
    [search, setSearch] = useState('');
  const visible = new Set(
    columns
      .filter((c) => (view.columns ? view.columns.has(c.id) : c.default))
      .map((c) => c.id),
  );
  return (
    <div className="matrix-toolbar">
      <label className="matrix-search">
        <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.5" />
          <path d="m13 13 4 4" />
        </svg>
        <span className="sr-only">Search systems and configurations</span>
        <input
          id="matrix-search"
          type="search"
          placeholder="Search systems"
          autoComplete="off"
          value={view.search}
          onChange={(event) =>
            change({ search: event.target.value, pages: {} })
          }
        />
      </label>
      <button
        type="button"
        className="button matrix-filter-toggle"
        id="matrix-filter-toggle"
        aria-expanded={view.filters}
        aria-controls={`${state.suite}-filters`}
        onClick={() => change({ filters: !view.filters })}
      >
        <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
          <path d="M3 5h14M6 10h8m-5 5h2" />
        </svg>
        Filters
      </button>
      {state.suite === 'micro' && (
        <div
          className="segmented matrix-try"
          id="matrix-try"
          role="group"
          aria-label="Try selection"
        >
          <div id="selectors-mode">
            {(['first', 'best'] as const).map((mode) => (
              <button
                key={mode}
                id={`choice-mode-${mode}`}
                type="button"
                className={`selector${state.mode === mode ? ' selector-active' : ''}`}
                aria-pressed={state.mode === mode}
                onClick={() => update({ mode })}
              >
                {mode === 'first' ? 'First try' : 'Best repeat'}
              </button>
            ))}
          </div>
        </div>
      )}
      <Chip
        id="matrix-columns"
        className="matrix-columns"
        summary={
          <>
            <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
              <rect x="2" y="3" width="16" height="14" rx="2" />
              <path d="M7 3v14M13 3v14" />
            </svg>
            <span>Columns</span>
            <span className="column-count" id="column-count">
              {visible.size}/{columns.length}
            </span>
          </>
        }
      >
        <div className="chip-menu columns-menu">
          <div className="columns-menu-head">
            <h2>Visible columns</h2>
            <p>
              Visibility does not change scores. Pin one dimension beside the
              system name.
            </p>
            <label>
              <span className="sr-only">Find a column</span>
              <input
                id="column-search"
                type="search"
                placeholder="Find a column"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          </div>
          <div id="column-options">
            {columns
              .filter((c) =>
                `${c.label} ${c.group}`
                  .toLowerCase()
                  .includes(search.toLowerCase()),
              )
              .map((c) => (
                <div className="column-option" key={c.id}>
                  <label className="chip-option">
                    <input
                      id={`column-${c.id}`}
                      type="checkbox"
                      checked={visible.has(c.id)}
                      disabled={visible.size === 1 && visible.has(c.id)}
                      onChange={() => {
                        const next = new Set(visible);
                        if (next.has(c.id)) next.delete(c.id);
                        else next.add(c.id);
                        change({
                          columns: next,
                          pin: next.has(view.pin) ? view.pin : '',
                          sort: next.has(view.sort) ? view.sort : '',
                        });
                      }}
                    />
                    <span>{c.label}</span>
                  </label>
                  <button
                    id={`pin-${c.id}`}
                    type="button"
                    className="column-pin"
                    disabled={!visible.has(c.id)}
                    aria-label={`${view.pin === c.id ? 'Unpin' : 'Pin'} ${c.label}`}
                    aria-pressed={view.pin === c.id}
                    onClick={() =>
                      change({ pin: view.pin === c.id ? '' : c.id })
                    }
                  >
                    {view.pin === c.id ? 'Unpin' : 'Pin'}
                  </button>
                </div>
              ))}
          </div>
          <div className="column-actions">
            <button
              id="columns-all"
              type="button"
              onClick={() =>
                change({ columns: new Set(columns.map((c) => c.id)) })
              }
            >
              Show all
            </button>
            <button
              id="columns-reset"
              type="button"
              onClick={() => change({ columns: null, pin: '', sort: '' })}
            >
              Reset columns
            </button>
          </div>
        </div>
      </Chip>
    </div>
  );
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
export function BenchmarkMatrix<T extends PublishedRecord>({
  id,
  label,
  rows,
  columns,
  onInspect,
  rankOf,
  nameOf,
  metaOf,
  actionLabel,
  actionContent,
}: {
  id: string;
  label: string;
  rows: readonly T[];
  columns: readonly MatrixColumn<T>[];
  onInspect: (
    row: T,
    column: MatrixColumn<T> | null,
    opener: HTMLElement,
  ) => void;
  rankOf?: (row: T) => number | undefined;
  nameOf?: (row: T) => string;
  metaOf?: (row: T) => readonly string[];
  actionLabel?: string;
  actionContent?: (row: T) => ReactNode;
}) {
  const { state } = useApp(),
    view = state.matrix[state.suite],
    change = useMatrixUpdate();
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
  const total = rows.filter((row) => matrixMatches(row, view.search)).length;
  const page = Math.min(
    view.pages[id] ?? 0,
    Math.max(0, Math.ceil(total / 50) - 1),
  );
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
      sorting: view.sort ? [{ id: view.sort, desc: view.descending }] : [],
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
      pagination: { pageIndex: page, pageSize: 50 },
      globalFilter: view.search,
    },
    globalFilterFn: (row, _column, filter: unknown) =>
      matrixMatches(row.original, typeof filter === 'string' ? filter : ''),
  });
  const shown = [
    ...table.getStartVisibleLeafColumns(),
    ...table.getCenterVisibleLeafColumns(),
    ...table.getEndVisibleLeafColumns(),
  ];
  const visible = shown.flatMap((c) => {
    const found = columns.find((column) => column.id === c.id);
    return found ? [found] : [];
  });
  const keyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (
      ![
        'ArrowLeft',
        'ArrowRight',
        'ArrowUp',
        'ArrowDown',
        'Home',
        'End',
      ].includes(event.key)
    )
      return;
    const cell = event.currentTarget.closest('td'),
      row = cell?.parentElement;
    if (!cell || !(row instanceof HTMLTableRowElement)) return;
    const all = Array.from(row.parentElement?.children ?? []),
      cells = Array.from(row.cells),
      at = cells.indexOf(cell),
      rowAt = all.indexOf(row);
    const nextRow =
      event.key === 'ArrowUp'
        ? all[rowAt - 1]
        : event.key === 'ArrowDown'
          ? all[rowAt + 1]
          : row;
    const index =
      event.key === 'ArrowLeft'
        ? at - 1
        : event.key === 'ArrowRight'
          ? at + 1
          : event.key === 'Home'
            ? 1
            : event.key === 'End'
              ? cells.length - 2
              : at;
    const next =
      nextRow instanceof HTMLTableRowElement
        ? nextRow.cells[index]?.querySelector<HTMLButtonElement>(
            '.cell-inspect',
          )
        : null;
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };
  return (
    <>
      <ScrollRegion label={label} scrollKey={`${state.suite}:${id}`}>
        <table
          className={`board ${state.suite === 'macro' ? 'workflow-table' : 'summary'} matrix`}
          aria-label={label}
        >
          <thead>
            <tr>
              <th scope="col" className="system-col">
                System
              </th>
              {visible.map((c) => {
                const active = view.sort
                    ? view.sort === c.id
                    : Boolean(c.sorted),
                  descending = view.sort
                    ? view.descending
                    : Boolean(c.descending);
                return (
                  <th
                    key={c.id}
                    scope="col"
                    className={`sort-col matrix-col${active ? ' sorted' : ''}${view.pin === c.id ? ' pinned-col' : ''}${c.headerExtra ? ' workflow-preview-column' : ''}`}
                    aria-sort={
                      active
                        ? descending
                          ? 'descending'
                          : 'ascending'
                        : undefined
                    }
                    {...c.headerProps}
                  >
                    <button
                      type="button"
                      className="sort-button"
                      title={c.title ?? c.label}
                      aria-label={
                        active
                          ? `${c.label}, sorted ${descending ? 'slowest' : 'fastest'} first; sort ${descending ? 'fastest' : 'slowest'} first`
                          : `Sort by ${c.label}, fastest first`
                      }
                      onClick={() => {
                        if (c.onSort) {
                          c.onSort(active && !descending);
                          change({ sort: '' });
                        } else
                          change({
                            sort: c.id,
                            descending: active && !descending,
                            pages: {},
                          });
                      }}
                    >
                      <span className="sort-label">{c.label}</span>
                      <Icon
                        kind={
                          active ? (descending ? 'down' : 'up') : 'sortable'
                        }
                        className="icon sort-icon"
                      />
                    </button>
                    {c.headerExtra}
                  </th>
                );
              })}
              <th scope="col">
                {actionLabel ?? <span className="sr-only">Evidence</span>}
              </th>
            </tr>
          </thead>
          <tbody>
            {table.getRowModel().rows.map(({ original: record, id: rowId }) => (
              <tr key={rowId}>
                <th scope="row" className="system-cell">
                  <SystemHeader
                    record={record}
                    rank={rankOf ? rankOf(record) : false}
                    name={nameOf?.(record)}
                    meta={metaOf?.(record)}
                  />
                </th>
                {visible.map((column) => {
                  const value = column.value(record),
                    heat =
                      column.timing || column.id.startsWith('score-')
                        ? heatStyle(
                            rows.map((r) => {
                              const v = column.value(r);
                              return typeof v === 'number' ? v : null;
                            }),
                            typeof value === 'number' ? value : null,
                          )
                        : { level: undefined, style: undefined };
                  const fastest =
                    heat.level !== undefined &&
                    value ===
                      Math.min(
                        ...rows.flatMap((r) => {
                          const v = column.value(r);
                          return typeof v === 'number' ? [v] : [];
                        }),
                      );
                  return (
                    <td
                      key={column.id}
                      className={`matrix-cell${column.id.startsWith('score-') ? ' score-cell' : ''}${heat.level ? ' heat' : ''}${view.pin === column.id ? ' pinned-col' : ''}`}
                      data-heat={heat.level}
                      style={heat.style}
                    >
                      <button
                        className="cell-inspect"
                        type="button"
                        id={slug('cell', id, rowId, column.id)}
                        aria-haspopup="dialog"
                        aria-label={`${record.system}, ${column.label}: ${value ?? 'Not recorded'}. Open evidence`}
                        onClick={(event) =>
                          onInspect(record, column, event.currentTarget)
                        }
                        onKeyDown={keyDown}
                      >
                        {column.render ? (
                          column.render(record)
                        ) : value === null ? (
                          <span className="cell-absent">
                            {column.timing ? 'Not recorded' : '—'}
                          </span>
                        ) : (
                          <span
                            className={
                              column.numeric || column.timing
                                ? 'metric-value'
                                : 'matrix-text'
                            }
                          >
                            {column.timing && typeof value === 'number'
                              ? seconds(value)
                              : String(value)}
                          </span>
                        )}
                        {fastest && !column.id.startsWith('score-') && (
                          <BestMark />
                        )}
                      </button>
                    </td>
                  );
                })}
                <td className={actionContent ? 'done-cell' : undefined}>
                  <span className={actionContent ? 'done-line' : undefined}>
                    {actionContent?.(record)}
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
                  </span>
                </td>
              </tr>
            ))}
            {!total && (
              <tr>
                <td colSpan={visible.length + 2}>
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
      {total > 50 && (
        <nav className="matrix-pagination" aria-label={`${label}: pages`}>
          <span>
            {page * 50 + 1}–{Math.min((page + 1) * 50, total)} of {total}{' '}
            systems
          </span>
          {[
            ['Previous', page - 1],
            ['Next', page + 1],
          ].map(([text, next]) => (
            <button
              key={text}
              type="button"
              className="button"
              disabled={
                Number(next) < 0 || Number(next) >= Math.ceil(total / 50)
              }
              onClick={() =>
                change({ pages: { ...view.pages, [id]: Number(next) } })
              }
            >
              {text}
            </button>
          ))}
        </nav>
      )}
    </>
  );
}

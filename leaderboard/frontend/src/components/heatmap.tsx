import { clsx } from 'clsx';
import type { ReactNode, Ref } from 'react';
import type { HeatmapGroup, RecordedHeatCell } from '../domain/heat';
import { ScrollRegion } from './scroll-region';

/** The class names of the two heatmaps that the stylesheet draws. */
const SKINS = {
  /** Systems as rows under sortable columns. */
  timetable: {
    table: 'timetable',
    head: 'sys',
    headColumn: 'c-sys',
    highlighted: 'hl',
    picked: 'picked',
    missing: 'tile na',
    dash: 'cell',
  },
  /** Conditions as rows under one column per system. */
  matrix: {
    table: 'micro-matrix micro-sweep-table',
    head: undefined,
    headColumn: undefined,
    highlighted: 'is-hl',
    picked: undefined,
    missing: 'tile missing',
    dash: undefined,
  },
} as const;

export interface HeatmapColumn {
  readonly key: string;
  /** What the column head prints. */
  readonly head: ReactNode;
  /** The accessible name of the column head, when its print does not say enough. */
  readonly label?: string;
}

/** Column sorting. A sortable heatmap prints each row's rank and marks each row with its key as `data-id`. */
export interface HeatmapSort {
  /** The key of the sorted column. */
  readonly key: string;
  readonly descending: boolean;
  readonly onSort: (key: string) => void;
}

const tileClass = <Subject,>(cell: RecordedHeatCell<Subject>) => {
  switch (cell.kind) {
    case 'na':
      return 'tile na';
    case 'value':
      return cell.level ? `tile h${cell.level}` : 'tile';
    default: {
      const exhaustive: never = cell;
      return exhaustive;
    }
  }
};

/**
 * A table of heat tiles in a region that scrolls sideways: one row header, then one tile per column in its
 * ColorBrewer class. The caller builds the columns, the row groups and the cells from its records, and draws only
 * the control inside each recorded tile.
 */
export function Heatmap<Subject>({
  variant,
  regionLabel,
  remember,
  id,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  tableRef,
  widths,
  corner,
  columns,
  groups,
  sort,
  isSelected,
  highlight = null,
  onHighlight,
  empty,
  renderCell,
}: {
  variant: keyof typeof SKINS;
  /** Names the scroll region around the table. */
  regionLabel: string;
  /** Keeps the scroll offset across a remount. See `ScrollRegion`. */
  remember?: { readonly group: string; readonly key: string };
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  tableRef?: Ref<HTMLTableElement>;
  /** Fixed widths in rem, for a table as wide as its columns. Without them the stylesheet sizes the columns. */
  widths?: { readonly head: number; readonly column: number };
  /** The head of the row-header column. */
  corner: ReactNode;
  columns: readonly HeatmapColumn[];
  groups: readonly HeatmapGroup<Subject>[];
  sort?: HeatmapSort;
  isSelected: (subject: Subject) => boolean;
  /** The key of the row to highlight. */
  highlight?: string | null;
  /** Reports the key of the row under the pointer, or null when the pointer leaves it. */
  onHighlight?: (key: string | null) => void;
  /** Printed in the first row group when no group has a row. */
  empty?: ReactNode;
  /** The control inside a recorded tile. It opens the cell's subject. */
  renderCell: (cell: RecordedHeatCell<Subject>, selected: boolean) => ReactNode;
}) {
  const skin = SKINS[variant],
    leading = sort ? 2 : 1,
    blank = groups.every((group) => group.rows.length === 0);
  const width = (rem: number | undefined) =>
    rem === undefined ? undefined : { width: `${rem}rem` };
  return (
    <ScrollRegion label={regionLabel} remember={remember}>
      <table
        ref={tableRef}
        className={skin.table}
        id={id}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        style={widths && width(widths.head + columns.length * widths.column)}
      >
        <colgroup>
          {sort && <col className="c-rank" />}
          <col className={skin.headColumn} style={width(widths?.head)} />
          {columns.map((column) => (
            <col key={column.key} style={width(widths?.column)} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {sort && (
              <th scope="col" className="rank">
                Rank
              </th>
            )}
            <th scope="col" className={skin.head}>
              {corner}
            </th>
            {columns.map((column) => {
              if (!sort)
                return (
                  <th scope="col" key={column.key} aria-label={column.label}>
                    {column.head}
                  </th>
                );
              const sorted = column.key === sort.key;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className={sorted ? 'wf plate' : 'wf'}
                  aria-sort={
                    sorted
                      ? sort.descending
                        ? 'descending'
                        : 'ascending'
                      : undefined
                  }
                >
                  <button
                    type="button"
                    className="head-btn"
                    id={`sort-${column.key}`}
                    aria-label={column.label}
                    onClick={() => sort.onSort(column.key)}
                  >
                    {column.head}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        {groups.map((group, index) => (
          <tbody key={group.key} aria-label={group.label}>
            {group.heading !== undefined && (
              <tr className="micro-operation-row">
                <th scope="rowgroup" colSpan={columns.length + leading}>
                  {group.heading}
                </th>
              </tr>
            )}
            {group.rows.map((row) => (
              <tr
                key={row.key}
                data-id={sort ? row.key : undefined}
                className={
                  clsx(
                    row.cells.some(
                      (cell) =>
                        cell.kind !== 'missing' && isSelected(cell.subject),
                    ) && skin.picked,
                    highlight === row.key && skin.highlighted,
                  ) || undefined
                }
                onPointerEnter={onHighlight && (() => onHighlight(row.key))}
                onPointerLeave={onHighlight && (() => onHighlight(null))}
              >
                {sort && (
                  <td
                    className="rank"
                    aria-label={
                      row.rank?.kind === 'unranked'
                        ? row.rank.reason
                        : undefined
                    }
                    title={
                      row.rank?.kind === 'unranked'
                        ? row.rank.reason
                        : undefined
                    }
                  >
                    {row.rank?.kind === 'ranked' ? row.rank.place : '—'}
                  </td>
                )}
                <th scope="row" className={skin.head}>
                  {row.head}
                </th>
                {row.cells.map((cell, column) =>
                  cell.kind === 'missing' ? (
                    <td key={columns[column]!.key} className={skin.missing}>
                      <span className={skin.dash} aria-label="Not recorded">
                        —
                      </span>
                    </td>
                  ) : (
                    <td key={columns[column]!.key} className={tileClass(cell)}>
                      {renderCell(cell, isSelected(cell.subject))}
                    </td>
                  ),
                )}
              </tr>
            ))}
            {blank && index === 0 && empty !== undefined && (
              <tr>
                <td className="empty" colSpan={columns.length + leading}>
                  {empty}
                </td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
    </ScrollRegion>
  );
}

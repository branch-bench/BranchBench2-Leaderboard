import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HeatCell, HeatmapRow } from '../domain/heat';
import { Heatmap } from './heatmap';

const CELLS: readonly HeatCell<string>[] = [
  { kind: 'value', subject: 'fast', level: 5, fastest: true },
  { kind: 'value', subject: 'lone', level: undefined, fastest: false },
  { kind: 'na', subject: 'failed' },
  { kind: 'missing' },
];
const COLUMNS = ['a', 'b', 'c', 'd'].map((key) => ({
  key,
  head: key.toUpperCase(),
  label: `Column ${key}`,
}));
const control = (cell: { subject: string }, selected: boolean) =>
  createElement('button', { 'data-open': selected }, cell.subject);

describe('shared heatmap table', () => {
  it('draws the matrix vocabulary: sized columns, group headings, tiles and the highlighted row', () => {
    const html = renderToStaticMarkup(
      createElement(Heatmap<string>, {
        variant: 'matrix',
        regionLabel: 'Region',
        'aria-label': 'Table',
        widths: { head: 11, column: 9.5 },
        corner: 'Condition',
        columns: COLUMNS,
        groups: [
          {
            key: 'group',
            label: 'Group',
            heading: 'Heading',
            rows: [{ key: '8', head: 'W = 8', cells: CELLS }],
          },
        ],
        isSelected: (subject) => subject === 'failed',
        highlight: '8',
        renderCell: control,
      }),
    );
    expect(html).toContain(
      '<table class="micro-matrix micro-sweep-table" aria-label="Table" style="width:49rem">',
    );
    expect(html).toContain(
      '<colgroup><col style="width:11rem"/><col style="width:9.5rem"/>',
    );
    expect(html).toContain(
      '<th scope="col">Condition</th><th scope="col" aria-label="Column a">A</th>',
    );
    expect(html).toContain(
      '<tbody aria-label="Group"><tr class="micro-operation-row"><th scope="rowgroup" colSpan="5">Heading</th></tr>',
    );
    // A matrix row is highlighted, but it never takes the class of a row with the open cell.
    expect(html).toContain('<tr class="is-hl"><th scope="row">W = 8</th>');
    expect(html).toContain(
      '<td class="tile h5"><button data-open="false">fast</button></td>',
    );
    expect(html).toContain('<td class="tile"><button data-open="false">lone');
    expect(html).toContain(
      '<td class="tile na"><button data-open="true">failed</button></td>',
    );
    expect(html).toContain(
      '<td class="tile missing"><span aria-label="Not recorded">—</span></td>',
    );
    expect(html).not.toContain('data-id');
    expect(html).not.toContain('Rank');
  });

  it('draws the timetable vocabulary: sortable heads, ranks, row ids, the picked row and the empty row', () => {
    const table = (rows: readonly string[]) =>
      renderToStaticMarkup(
        createElement(Heatmap<string>, {
          variant: 'timetable',
          regionLabel: 'Region',
          id: 'table',
          'aria-labelledby': 'title',
          corner: 'System',
          columns: COLUMNS,
          sort: { key: 'b', descending: true, onSort: () => {} },
          groups: [
            {
              key: 'systems',
              rows: rows.map((key, index): HeatmapRow<string> => ({
                key,
                head: key,
                cells: CELLS,
                rank: index
                  ? { kind: 'unranked', reason: 'Not ranked: Failed' }
                  : { kind: 'ranked', place: 1 },
              })),
            },
          ],
          isSelected: (subject) => subject === 'fast',
          highlight: 'two',
          empty: 'No system matches.',
          renderCell: control,
        }),
      );
    const html = table(['one', 'two']);
    expect(html).toContain(
      '<table class="timetable" id="table" aria-labelledby="title">',
    );
    expect(html).toContain(
      '<colgroup><col class="c-rank"/><col class="c-sys"/><col/>',
    );
    expect(html).toContain(
      '<th scope="col" class="rank">Rank</th><th scope="col" class="sys">System</th>',
    );
    expect(html).toContain(
      '<th scope="col" class="wf"><button type="button" class="head-btn" id="sort-a" aria-label="Column a">A</button></th>',
    );
    expect(html).toContain(
      '<th scope="col" class="wf plate" aria-sort="descending"><button type="button" class="head-btn" id="sort-b"',
    );
    expect(html).toContain(
      '<tr data-id="one" class="picked"><td class="rank">1</td><th scope="row" class="sys">one</th>',
    );
    expect(html).toContain(
      '<tr data-id="two" class="picked hl"><td class="rank" aria-label="Not ranked: Failed" title="Not ranked: Failed">—</td>',
    );
    expect(html).toContain(
      '<td class="tile na"><span class="cell" aria-label="Not recorded">—</span></td>',
    );
    expect(html).not.toContain('class="empty"');
    expect(table([])).toContain(
      '<tbody><tr><td class="empty" colSpan="6">No system matches.</td></tr></tbody>',
    );
  });
});

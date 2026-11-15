import { useState } from 'react';
import { useApp } from '../../app/context';
import { Chip } from '../../components/chip';
import { Modes } from '../../components/modes';
import type { MatrixColumn } from './matrix';
import type { MicroRecord } from './types';

/** The try selection and the column chooser, at the right of the matrix heading. */
export function MatrixTools({
  columns,
}: {
  columns: readonly MatrixColumn<MicroRecord>[];
}) {
  const { state, dispatch } = useApp(),
    { micro } = state,
    [search, setSearch] = useState('');
  const visible = new Set(
    columns
      .filter((c) => (micro.columns ? micro.columns.has(c.id) : c.default))
      .map((c) => c.id),
  );
  return (
    <div className="t-tools">
      <Modes
        label="Try selection"
        options={[
          ['first', 'First try'],
          ['best', 'Best repeat'],
        ]}
        value={micro.mode}
        onChange={(mode) => dispatch({ type: 'mode', mode })}
      />
      <Chip
        id="matrix-columns"
        summary={
          <>
            <span className="chip-label">Columns</span>
            <span className="chip-value" id="column-count">
              {visible.size} of {columns.length}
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
                        dispatch({ type: 'columns', columns: next });
                      }}
                    />
                    <span>{c.label}</span>
                  </label>
                  <button
                    id={`pin-${c.id}`}
                    type="button"
                    className="column-pin"
                    disabled={!visible.has(c.id)}
                    aria-label={`${micro.pin === c.id ? 'Unpin' : 'Pin'} ${c.label}`}
                    aria-pressed={micro.pin === c.id}
                    onClick={() =>
                      dispatch({
                        type: 'pin',
                        pin: micro.pin === c.id ? '' : c.id,
                      })
                    }
                  >
                    {micro.pin === c.id ? 'Unpin' : 'Pin'}
                  </button>
                </div>
              ))}
          </div>
          <div className="column-actions">
            <button
              id="columns-all"
              type="button"
              onClick={() =>
                dispatch({
                  type: 'columns',
                  columns: new Set(columns.map((c) => c.id)),
                })
              }
            >
              Show all
            </button>
            <button
              id="columns-reset"
              type="button"
              onClick={() => dispatch({ type: 'resetColumns' })}
            >
              Reset columns
            </button>
          </div>
        </div>
      </Chip>
    </div>
  );
}

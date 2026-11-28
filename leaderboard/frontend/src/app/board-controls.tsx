import type { ReactNode } from 'react';
import { FilterChips } from '../components/filter-chips';
import { Icon } from '../components/icon';
import { activeFilterCount } from '../domain/filter';
import { useApp } from './context';

/** Search and filters for the active leaderboard suite. */
export function BoardControls({
  children,
  showFilters = true,
}: {
  children?: ReactNode;
  showFilters?: boolean;
}) {
  const { state, dispatch } = useApp(),
    { suite } = state,
    { search, filters, filtersOpen } = state[suite],
    active = activeFilterCount(filters);
  return (
    <div className="board-controls">
      <div className="controls">
        <label className="field search">
          <Icon kind="search" />
          <span className="sr-only">Search systems and configurations</span>
          <input
            id="matrix-search"
            type="search"
            placeholder="Search systems"
            autoComplete="off"
            value={search}
            onChange={(event) =>
              dispatch({ type: 'search', suite, search: event.target.value })
            }
          />
        </label>
        {showFilters && (
          <button
            type="button"
            className="btn line"
            id="matrix-filter-toggle"
            aria-expanded={filtersOpen}
            aria-controls={`${suite}-filters`}
            onClick={() => dispatch({ type: 'toggleFilters', suite })}
          >
            <Icon kind="filters" />
            Filters
            {active > 0 && <span className="count">{active}</span>}
          </button>
        )}
      </div>
      {showFilters && filtersOpen && (
        <FilterChips
          id={`${suite}-filters`}
          chipPrefix={`${suite}-`}
          filters={filters}
          onChange={(next) =>
            dispatch({ type: 'filters', suite, filters: next })
          }
        >
          {children}
        </FilterChips>
      )}
    </div>
  );
}

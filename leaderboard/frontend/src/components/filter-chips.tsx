import type { ReactNode } from 'react';
import {
  clearFilters,
  isFiltered,
  type FilterKey,
  type RecordFilters,
} from '../domain/filter';
import { HOSTING } from '../domain/format';
import { Chip } from './chip';

const CHIPS: readonly {
  readonly key: FilterKey;
  readonly id: string;
  readonly name: string;
}[] = [
  { key: 'hosted', id: 'hosted', name: 'Hosting' },
  { key: 'systems', id: 'system', name: 'Systems' },
  { key: 'machines', id: 'machine', name: 'Machine' },
  { key: 'tags', id: 'tag', name: 'Capabilities' },
];

/** One chip per filter with more than one value, and Reset filters while any filter narrows the rows. */
export function FilterChips({
  id,
  chipPrefix,
  filters,
  onChange,
  children,
}: {
  id: string;
  /** Prefixes each chip id with the suite, so links and tests name the chip of one suite. */
  chipPrefix: string;
  filters: RecordFilters;
  onChange: (filters: RecordFilters) => void;
  children?: ReactNode;
}) {
  return (
    <div className="filter-bar" id={id}>
      {CHIPS.map(({ key, id: chip, name }) => {
        const toggles = filters[key],
          values = Object.keys(toggles),
          on = values.filter((value) => toggles[value]),
          isTags = key === 'tags',
          all = on.length === values.length,
          active = isTags ? on.length > 0 : !all,
          label = (value: string) =>
            key === 'hosted' ? HOSTING[value] : value;
        const set = (next: Readonly<Record<string, boolean>>) =>
          onChange({ ...filters, [key]: next });
        return values.length < 2 ? null : (
          <Chip
            key={key}
            id={`${chipPrefix}chip-${chip}`}
            className={active ? 'chip-active' : ''}
            summary={
              <>
                <span className="chip-label">{name}</span>{' '}
                <span className="chip-value">
                  {isTags
                    ? on.length === 0
                      ? 'Any'
                      : on.length === 1
                        ? label(on[0])
                        : `${on.length} selected`
                    : all
                      ? 'All'
                      : on.length === 1
                        ? label(on[0])
                        : on.length
                          ? `${on.length} of ${values.length}`
                          : 'None'}
                </span>
              </>
            }
          >
            <div className="chip-menu" role="group" aria-label={name}>
              {!isTags && (
                <label className="chip-option">
                  <input
                    type="checkbox"
                    checked={all}
                    onChange={() =>
                      set(Object.fromEntries(values.map((v) => [v, !all])))
                    }
                  />{' '}
                  All
                </label>
              )}
              {values.map((value) => (
                <label key={value} className="chip-option">
                  <input
                    type="checkbox"
                    checked={toggles[value]}
                    onChange={() =>
                      set({ ...toggles, [value]: !toggles[value] })
                    }
                  />{' '}
                  {label(value)}
                </label>
              ))}
            </div>
          </Chip>
        );
      })}
      {children}
      <button
        className="chip-reset"
        type="button"
        hidden={!isFiltered(filters)}
        onClick={() => onChange(clearFilters(filters))}
      >
        Reset filters
      </button>
    </div>
  );
}

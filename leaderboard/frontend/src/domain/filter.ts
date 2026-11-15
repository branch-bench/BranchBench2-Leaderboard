import type { PublishedRecord } from '../data/types';
import { uniq } from './format';

/** One switch per value; a record passes when its value is switched on. */
export type Toggles = Readonly<Record<string, boolean>>;
export interface RecordFilters {
  readonly hosted: Toggles;
  readonly systems: Toggles;
  readonly machines: Toggles;
  readonly tags: Toggles;
}
export const FILTER_KEYS = ['hosted', 'systems', 'machines', 'tags'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

const allOn = (values: readonly string[]): Toggles =>
  Object.fromEntries(values.map((value) => [value, true]));
/** Every filter switched on for the values that occur in the records. */
export const filtersFor = (
  records: readonly PublishedRecord[],
): RecordFilters => ({
  hosted: allOn(['no', 'yes']),
  systems: allOn(uniq(records.map((record) => record.system))),
  machines: allOn(uniq(records.map((record) => record.machine))),
  tags: allOn(uniq(records.flatMap((record) => record.tags))),
});
export const mapFilters = (
  filters: RecordFilters,
  change: (toggles: Toggles, key: FilterKey) => Toggles,
): RecordFilters => ({
  hosted: change(filters.hosted, 'hosted'),
  systems: change(filters.systems, 'systems'),
  machines: change(filters.machines, 'machines'),
  tags: change(filters.tags, 'tags'),
});
export const clearFilters = (filters: RecordFilters) =>
  mapFilters(filters, (toggles) => allOn(Object.keys(toggles)));
export const narrows = (toggles: Toggles) =>
  Object.values(toggles).some((on) => !on);
export const activeFilterCount = (filters: RecordFilters) =>
  FILTER_KEYS.filter((key) => narrows(filters[key])).length;
export const isFiltered = (filters: RecordFilters) =>
  activeFilterCount(filters) > 0;
export function matchesFilters(
  record: PublishedRecord,
  filters: RecordFilters,
): boolean {
  return Boolean(
    filters.hosted[record.hosted] &&
    filters.systems[record.system] &&
    filters.machines[record.machine] &&
    (Object.values(filters.tags).every(Boolean) ||
      record.tags.some((tag) => filters.tags[tag])),
  );
}

import type { PublishedRecord } from '../data/types';
import { distinctVersionTag, shortVersion, uniq } from './format';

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

const systemFilterKey = (
  record: PublishedRecord,
  records: readonly PublishedRecord[],
): string => {
  const sameSystem = records.filter((other) => other.system === record.system);
  const tag = distinctVersionTag(record, sameSystem);
  return tag ? `${record.system} v${tag}` : record.system;
};

function systemMatches(record: PublishedRecord, systems: Toggles): boolean {
  const raw = record.version.trim();
  const short = raw ? shortVersion(raw) : '';
  const shortKey = short ? `${record.system} v${short}` : '';
  if (shortKey && shortKey in systems) return Boolean(systems[shortKey]);
  const rawKey = raw ? `${record.system} v${raw}` : '';
  if (rawKey && rawKey in systems) return Boolean(systems[rawKey]);
  return Boolean(systems[record.system]);
}

/** Every filter switched on for the values that occur in the records. */
export const filtersFor = (
  records: readonly PublishedRecord[],
): RecordFilters => ({
  hosted: allOn(['no', 'yes']),
  systems: allOn(
    uniq(records.map((record) => systemFilterKey(record, records))),
  ),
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
    systemMatches(record, filters.systems) &&
    filters.machines[record.machine] &&
    (Object.values(filters.tags).every(Boolean) ||
      record.tags.some((tag) => filters.tags[tag])),
  );
}

import type { PublishedRecord } from '../data/types';

export interface RecordFilters {
  readonly hosted: Readonly<Record<string, boolean>>;
  readonly systems: Readonly<Record<string, boolean>>;
  readonly machines: Readonly<Record<string, boolean>>;
  readonly tags: Readonly<Record<string, boolean>>;
}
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

import type { PublishedRecord } from '../data/types';

/** Every word of the search appears in the record's system, machine, version, region, execution profile or tags. */
export function matchesSearch(record: PublishedRecord, search: string) {
  const text = [
    record.system,
    record.machine,
    record.version,
    record.region,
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
}

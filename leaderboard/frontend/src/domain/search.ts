import type { PublishedRecord } from '../data/types';

/** Every word of the search appears in the record's system, machine, version, execution profile or tags. */
export function matchesSearch(
  record: Pick<PublishedRecord, 'system'> &
    Partial<
      Pick<
        PublishedRecord,
        'machine' | 'version' | 'execution_profile' | 'tags'
      >
    >,
  search: string,
) {
  const text = [
    record.system,
    record.machine,
    record.version,
    record.execution_profile,
    ...(record.tags ?? []),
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

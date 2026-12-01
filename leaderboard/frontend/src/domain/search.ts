import type { PublishedRecord } from '../data/types';
import { HOSTING, PROFILE_LABELS } from './format';

/** Every word of the search appears in the record's system, version, machine, host CPU, hosting, execution profile or tags. */
export function matchesSearch(
  record: Pick<PublishedRecord, 'system'> &
    Partial<
      Pick<
        PublishedRecord,
        | 'machine'
        | 'version'
        | 'hosted'
        | 'execution_profile'
        | 'tags'
        | 'environment'
      >
    >,
  search: string,
) {
  const version = record.version?.trim();
  const text = [
    record.system,
    record.machine,
    version,
    version ? `v${version}` : '',
    record.environment?.cpu,
    record.hosted ? HOSTING[record.hosted] : '',
    record.execution_profile,
    record.execution_profile ? PROFILE_LABELS[record.execution_profile] : '',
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

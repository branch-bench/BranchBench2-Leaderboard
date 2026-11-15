import type { PublishedRecord } from '../../data/types';
import { gib, HOSTING, PROFILE_LABELS } from '../../domain/format';
import { measurementRows } from './domain';
import type { MatrixColumn } from './matrix';
import { SCORE_KEYS, type ScoreKey, type Suite } from './types';

const SCORE_PREFIX = 'score-';
export const scoreColumnId = (key: ScoreKey) => `${SCORE_PREFIX}${key}`;
export const isScoreColumnId = (id: string | undefined) =>
  Boolean(id?.startsWith(SCORE_PREFIX));

/** Configuration columns, shown after the measurements. Hosting and version are shown by default. */
export function metadataColumns<
  T extends PublishedRecord,
>(): MatrixColumn<T>[] {
  return [
    {
      id: 'hosting',
      label: 'Hosting',
      value: (e: T) => HOSTING[e.hosted],
      default: true,
    },
    {
      id: 'version',
      label: 'Version',
      value: (e: T) => e.version,
      default: true,
    },
    { id: 'machine', label: 'Machine', value: (e: T) => e.machine },
    {
      id: 'cpus',
      label: 'Logical CPUs',
      value: (e: T) => e.environment?.cpus ?? null,
      numeric: true,
    },
    {
      id: 'memory',
      label: 'Memory',
      value: (e: T) => gib(e.environment?.memory_bytes),
    },
    {
      id: 'capabilities',
      label: 'Capabilities',
      value: (e: T) => e.tags.join(', '),
    },
    { id: 'region', label: 'Region', value: (e: T) => e.region ?? null },
    {
      id: 'date',
      label: 'Run date',
      value: (e: T) => e.date ?? e.started?.slice(0, 10) ?? null,
    },
    {
      id: 'profile',
      label: 'Execution profile',
      value: (e: T) =>
        PROFILE_LABELS[e.execution_profile] ?? e.execution_profile,
    },
  ].map((column) => ({ ...column, group: 'Configuration' }));
}

/** Every matrix column id, and the ids a matrix shows until the reader picks columns. */
export function columnIds(suite: Suite) {
  const measured = [
    ...SCORE_KEYS.map(scoreColumnId),
    ...measurementRows(suite, 'first').map((row) => row.op),
  ];
  const metadata = metadataColumns();
  return {
    all: new Set([...measured, ...metadata.map((column) => column.id)]),
    defaults: new Set([
      ...measured,
      ...metadata.filter((column) => column.default).map((column) => column.id),
    ]),
  };
}

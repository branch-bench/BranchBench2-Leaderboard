import type { Bootstrap, PublishedRecord } from '../data/types';
import { gib, PROFILE_LABELS } from './format';

const UNRECORDED = 'unrecorded';
/** Identical machines report total memory that differs by a few pages, so a host counts memory in whole GiB. */
const wholeGib = (bytes: number) => Math.floor(bytes / 2 ** 30);

/** The hardware comparison identity of a record. Records without a known server capacity each get their own key. */
export function hostKey(record: PublishedRecord) {
  const env = record.environment ?? {},
    profile = record.execution_profile;
  const known =
    typeof env.cpu === 'string' &&
    env.cpu.trim() &&
    Number.isInteger(env.cpus) &&
    (env.cpus ?? 0) > 0 &&
    Number.isInteger(env.memory_bytes) &&
    (env.memory_bytes ?? 0) > 0;
  if (!known || record.hosted === 'yes' || profile === 'paper_separated_vms')
    return JSON.stringify([
      UNRECORDED,
      profile,
      record.system,
      record.machine,
      record.source,
    ]);
  return JSON.stringify([
    profile,
    env.cpu,
    env.cpus,
    wholeGib(env.memory_bytes ?? 0),
  ]);
}
/** A host whose capacity is not recorded compares with nothing else. */
export const isUnrecordedHost = (key: string) =>
  key.startsWith(`["${UNRECORDED}"`);
export function hostLabel(record: PublishedRecord) {
  const env = record.environment ?? {};
  if (
    record.hosted === 'yes' ||
    record.execution_profile === 'paper_separated_vms'
  )
    return `${record.system}, server CPU not recorded`;
  if (isUnrecordedHost(hostKey(record)))
    return `${record.machine}, CPU not recorded, ${record.system}`;
  return `${env.cpu}, ${env.cpus} logical CPUs, ${gib(env.memory_bytes)}, ${PROFILE_LABELS[record.execution_profile]}`;
}
/** Every recorded host configuration with one record that describes it, comparable hosts first. */
export function hostsFor(bootstrap: Bootstrap) {
  return [
    ...new Map(
      [
        ...bootstrap.macroCampaigns,
        ...bootstrap.verbs,
        ...bootstrap.dataOps,
      ].map((record) => [hostKey(record), record]),
    ).entries(),
  ].sort(
    ([a], [b]) => Number(isUnrecordedHost(a)) - Number(isUnrecordedHost(b)),
  );
}
/** How a record ranks for the view shown on load: a Prod run first, then an Alpha run, then a record without a phase. */
export const phaseRank = (record: Pick<PublishedRecord, 'phase'>) =>
  record.phase === 'prod' ? 0 : record.phase === 'alpha' ? 1 : 2;
/**
 * The host shown on load: the first comparable host with a Prod run, otherwise with an Alpha run, otherwise the
 * first host. A newly published system is then on the page without a choice by the reader.
 */
export function defaultHost(bootstrap: Bootstrap): string {
  const best = new Map<string, number>();
  for (const record of [
    ...bootstrap.macroCampaigns,
    ...bootstrap.verbs,
    ...bootstrap.dataOps,
  ]) {
    const key = hostKey(record);
    best.set(key, Math.min(best.get(key) ?? 2, phaseRank(record)));
  }
  const rank = (key: string) =>
    isUnrecordedHost(key) ? 3 : (best.get(key) ?? 2);
  return (
    hostsFor(bootstrap)
      .map(([key]) => key)
      .sort((a, b) => rank(a) - rank(b))[0] ?? ''
  );
}
export const macroComparisonKey = (record: {
  group: string;
  execution_profile: string;
  native_only?: boolean;
}) =>
  `${record.group}:${record.execution_profile}:${Boolean(record.native_only)}`;

import type { Bootstrap, PublishedRecord } from '../data/types';
import { gib, PROFILE_LABELS } from './format';

const UNRECORDED = 'unrecorded';
/** Identical machines report total memory that differs by a few pages, so a host counts memory in whole GiB. */
const wholeGib = (bytes: number) => Math.floor(bytes / 2 ** 30);

/** The hardware comparison identity of a record. Records without a known server capacity each get their own key. */
export function hostKey(record: PublishedRecord, phase = 'prod') {
  const env = record.environment ?? {},
    profile = record.execution_profile;
  const known =
    typeof env.cpu === 'string' &&
    env.cpu.trim() &&
    Number.isInteger(env.cpus) &&
    (env.cpus ?? 0) > 0 &&
    Number.isInteger(env.memory_bytes) &&
    (env.memory_bytes ?? 0) > 0;
  if (known && phase === 'local' && record.demo)
    return JSON.stringify([
      'demo',
      profile,
      env.cpu,
      env.cpus,
      env.memory_bytes,
    ]);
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
export function hostLabel(record: PublishedRecord, phase: string) {
  const env = record.environment ?? {};
  if (
    !(phase === 'local' && record.demo) &&
    (record.hosted === 'yes' ||
      record.execution_profile === 'paper_separated_vms')
  )
    return `${record.system}, server CPU not recorded`;
  if (isUnrecordedHost(hostKey(record, phase)))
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
        ...bootstrap.branchRuns,
      ].map((record) => [hostKey(record, bootstrap.phase), record]),
    ).entries(),
  ].sort(
    ([a], [b]) => Number(isUnrecordedHost(a)) - Number(isUnrecordedHost(b)),
  );
}
export const macroComparisonKey = (record: {
  group: string;
  execution_profile: string;
  native_only?: boolean;
}) =>
  `${record.group}:${record.execution_profile}:${Boolean(record.native_only)}`;

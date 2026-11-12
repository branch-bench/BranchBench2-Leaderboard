import type { PublishedRecord } from '../data/types';
import { gib, PROFILE_LABELS } from './format';

export function hostKey(record: PublishedRecord, phase = 'prod') {
  const env = record.environment ?? {},
    profile = record.execution_profile ?? 'local_single_host';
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
      'unrecorded',
      profile,
      record.system,
      record.machine,
      record.source,
    ]);
  return JSON.stringify([profile, env.cpu, env.cpus, env.memory_bytes]);
}
export function hostLabel(record: PublishedRecord, phase: string) {
  const env = record.environment ?? {};
  if (
    !(phase === 'local' && record.demo) &&
    (record.hosted === 'yes' ||
      record.execution_profile === 'paper_separated_vms')
  )
    return `${record.system} · server CPU not recorded`;
  if (hostKey(record, phase).startsWith('["unrecorded"'))
    return `${record.machine} · CPU not recorded · ${record.system}`;
  return `${env.cpu} · ${env.cpus} logical CPUs · ${gib(env.memory_bytes)} · ${PROFILE_LABELS[record.execution_profile ?? 'local_single_host']}`;
}
export const macroComparisonKey = (record: {
  group: string;
  execution_profile?: string;
  native_only?: boolean;
}) =>
  `${record.group}:${record.execution_profile ?? 'local_single_host'}:${Boolean(record.native_only)}`;

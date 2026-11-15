import { describe, expect, it } from 'vitest';
import type { PublishedRecord } from '../data/types';
import { hostKey, hostLabel, macroComparisonKey } from './host';

const recorded: PublishedRecord = {
  system: 'Alpha',
  machine: 'bench-01',
  source: 'alpha/results/20261111/bench-01.json',
  version: '1',
  hosted: 'no',
  execution_profile: 'local_single_host',
  tags: [],
  environment: { cpu: 'Recorded CPU', cpus: 8, memory_bytes: 16 * 2 ** 30 },
};

describe('hardware comparison identity', () => {
  it('groups known self-hosted capacity without treating machine labels as hardware', () => {
    const peer = {
      ...recorded,
      system: 'Beta',
      machine: 'other-machine',
      source: 'beta.json',
    };
    expect(hostKey(peer)).toBe(hostKey(recorded));
    expect(
      hostKey({
        ...peer,
        environment: { ...peer.environment, cpu: 'Different CPU' },
      }),
    ).not.toBe(hostKey(recorded));
    expect(
      hostKey({ ...peer, environment: { ...peer.environment, cpus: 16 } }),
    ).not.toBe(hostKey(recorded));
    expect(
      hostKey({
        ...peer,
        environment: { ...peer.environment, memory_bytes: 32 * 2 ** 30 },
      }),
    ).not.toBe(hostKey(recorded));
    expect(
      hostKey({ ...peer, execution_profile: 'economic_single_vm' }),
    ).not.toBe(hostKey(recorded));
  });

  it('keeps one machine type on one host when workers report memory that differs by a few pages', () => {
    // Three alpha workers of one instance type reported these totals.
    const workers = [16596385792, 16596381696, 16596377600].map(
      (memory_bytes) =>
        hostKey({
          ...recorded,
          environment: { ...recorded.environment, memory_bytes },
        }),
    );
    expect(new Set(workers).size).toBe(1);
    expect(
      hostKey({
        ...recorded,
        environment: {
          ...recorded.environment,
          memory_bytes: 2 * 16596385792,
        },
      }),
    ).not.toBe(workers[0]);
  });

  it.each([
    undefined,
    {},
    { cpu: '' },
    { cpu: '   ', cpus: 8, memory_bytes: 16 * 2 ** 30 },
    { cpu: 'CPU', cpus: 0, memory_bytes: 1 },
    { cpu: 'CPU', cpus: 1.5, memory_bytes: 1 },
    { cpu: 'CPU', cpus: 8, memory_bytes: 0 },
  ])('isolates unknown or invalid capacity %#', (environment) => {
    const first = { ...recorded, environment };
    const second = { ...first, system: 'Beta', source: 'beta.json' };
    expect(hostKey(first)).not.toBe(hostKey(second));
    expect(hostKey(first)).toContain('unrecorded');
    expect(hostLabel(first, 'local')).toContain('CPU not recorded');
    expect(hostLabel(first, 'local')).not.toContain('8 logical CPUs');
  });

  it.each(['yes', 'no'] as const)(
    'never uses driver capacity as server capacity for hosted=%s',
    (hosted) => {
      const separated = {
        ...recorded,
        hosted,
        execution_profile:
          hosted === 'no' ? 'paper_separated_vms' : 'local_single_host',
      };
      expect(hostKey(separated)).not.toBe(
        hostKey({ ...separated, system: 'Beta', source: 'beta.json' }),
      );
      expect(hostLabel(separated, 'alpha')).toBe(
        'Alpha, server CPU not recorded',
      );
    },
  );

  it('allows local demo services to share a fictional host without admitting measured records', () => {
    const demo = { ...recorded, demo: true };
    const service = {
      ...demo,
      hosted: 'yes' as const,
      system: 'Managed demo',
      source: 'demo/service.json',
    };
    expect(hostKey(service, 'local')).toBe(hostKey(demo, 'local'));
    expect(hostKey(demo, 'local')).not.toBe(hostKey(recorded, 'local'));
    expect(hostLabel(demo, 'local')).toBe(hostLabel(recorded, 'local'));
    for (const phase of ['alpha', 'prod']) {
      expect(hostKey(service, phase)).not.toBe(hostKey(demo, phase));
      expect(hostLabel(service, phase)).toBe(
        'Managed demo, server CPU not recorded',
      );
    }
  });

  it('separates comparison groups by workload, execution profile, and native-only mode', () => {
    const group = {
      group: 'source-and-workload',
      execution_profile: 'local_single_host',
    };
    expect(macroComparisonKey(group)).toBe(
      'source-and-workload:local_single_host:false',
    );
    expect(macroComparisonKey({ ...group, native_only: true })).not.toBe(
      macroComparisonKey(group),
    );
    expect(
      macroComparisonKey({ ...group, execution_profile: 'economic_single_vm' }),
    ).not.toBe(macroComparisonKey(group));
    expect(
      macroComparisonKey({ ...group, group: 'different-workload' }),
    ).not.toBe(macroComparisonKey(group));
  });
});

import { expect, it } from 'vitest';
import { normalizeRecords } from './normalize';

it('normalizes legacy execution profiles once without changing published records', () => {
  const raw: readonly {
    readonly system: string;
    readonly execution_profile?: string;
  }[] = [
    { system: 'Legacy' },
    { system: 'Separated', execution_profile: 'paper_separated_vms' },
  ];
  const normalized = normalizeRecords(raw);
  expect(normalized.map((record) => record.execution_profile)).toEqual([
    'local_single_host',
    'paper_separated_vms',
  ]);
  expect(raw[0].execution_profile).toBeUndefined();
  expect(normalized[1]).not.toBe(raw[1]);
});

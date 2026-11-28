import type { PublishedRecord } from '../data/types';

export const fmt = (n: number) => n.toLocaleString('en-US');
export const plural = (n: number, word: string, many = `${word}s`) =>
  `${fmt(n)} ${n === 1 ? word : many}`;
export const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
export const capitalize = (text: string) =>
  text.replace(/^./, (first) => first.toUpperCase());
export const branchModeLabel = (nativeOnly: unknown) =>
  nativeOnly === true
    ? 'Native only'
    : nativeOnly === false
      ? 'Branch fallbacks allowed'
      : 'Not recorded';
/** A time in seconds with three to six decimals and no unit, as the Microbench tables print it. */
export const figure = (value: number) =>
  value.toLocaleString('en-US', {
    minimumFractionDigits: 3,
    maximumFractionDigits: 6,
    useGrouping: false,
  });
export const seconds = (value: number | null) =>
  value === null ? 'Failed' : `${figure(value)}s`;
/** A time in seconds to three decimals, without a unit, as the timetables print it. */
export const fixed = (value: number, digits = 3) => value.toFixed(digits);
export const gib = (bytes: number | undefined, digits = 1) =>
  typeof bytes === 'number' ? `${(bytes / 2 ** 30).toFixed(digits)} GiB` : null;
export const uniq = (values: readonly string[]) =>
  [...new Set(values)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
export const slug = (...words: (string | number | undefined)[]) =>
  words.map((w) => encodeURIComponent(String(w ?? ''))).join(':');
/** The system's name, followed by its machine when the system appears more than once among the records. */
export const displayName = (
  record: PublishedRecord,
  records: readonly PublishedRecord[],
) =>
  records.filter((other) => other.system === record.system).length > 1
    ? `${record.system} (${record.machine})`
    : record.system;
export const PROFILE_LABELS: Readonly<Record<string, string>> = {
  local_single_host: 'Single host',
  economic_single_vm: 'Economic single-VM',
  paper_separated_vms: 'Separate driver and server VMs',
};
export const HOSTING: Readonly<Record<string, string>> = {
  no: 'Self-hosted',
  yes: 'Managed service',
};

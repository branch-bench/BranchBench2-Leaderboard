export const fmt = (n: number) => n.toLocaleString('en-US');
export const plural = (n: number, word: string, many = `${word}s`) =>
  `${fmt(n)} ${n === 1 ? word : many}`;
export const ordinal = (n: number) =>
  `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`;
export const seconds = (value: number | null) =>
  value === null
    ? 'Failed'
    : `${value.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 6, useGrouping: false })}s`;
export const gib = (bytes: number | undefined, digits = 1) =>
  typeof bytes === 'number' ? `${(bytes / 2 ** 30).toFixed(digits)} GiB` : null;
export const uniq = (values: readonly string[]) =>
  [...new Set(values)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
export const slug = (...words: (string | number | undefined)[]) =>
  words.map((w) => encodeURIComponent(String(w ?? ''))).join(':');
export const PROFILE_LABELS: Readonly<Record<string, string>> = {
  local_single_host: 'Single host',
  economic_single_vm: 'Economic single-VM',
  paper_separated_vms: 'Separate driver and server VMs',
};
export const HOSTING: Readonly<Record<string, string>> = {
  no: 'Self-hosted',
  yes: 'Managed service',
};

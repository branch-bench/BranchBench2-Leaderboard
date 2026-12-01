/** Numeric, byte, and name formatting shared across suites. */

export const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
  .format;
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
      ? 'Simulation enabled'
      : 'Not recorded';
const decimal = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  useGrouping: false,
});
/** Format a measurement to two decimal places without turning a small nonzero reading into zero. */
export function fixed(value: number): string {
  if (value === 0) return '0.00';
  if (Math.abs(value) < 0.005) return value > 0 ? '<0.01' : '>−0.01';
  return decimal.format(value);
}
export const seconds = (value: number | null) =>
  value === null ? 'Failed' : `${fixed(value)}s`;
export const presetLabel = (preset: string) =>
  preset === 'full'
    ? 'Standard workload'
    : preset === 'mini'
      ? 'Reduced workload'
      : preset;
export const gib = (bytes: number | undefined) =>
  typeof bytes === 'number'
    ? `${Number((bytes / 2 ** 30).toFixed(1))} GiB`
    : null;
export function formatBytes(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return null;
  const sign = bytes < 0 ? '−' : '';
  const abs = Math.abs(bytes);
  if (Math.round(abs) < 1024) return `${sign}${Math.round(abs)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = abs;
  let unit: (typeof units)[number] = 'KB';
  for (const next of units) {
    value /= 1024;
    unit = next;
    if (value < 1024) break;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${sign}${Number(value.toFixed(digits))} ${unit}`;
}
export const uniq = (values: readonly string[]) =>
  [...new Set(values)].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
export const slug = (...words: (string | number | undefined)[]) =>
  words.map((w) => encodeURIComponent(String(w ?? ''))).join(':');
export const compareVersions = (left: string, right: string): number =>
  left.localeCompare(right, undefined, { numeric: true });
/**
 * Compact version tag when peers of the same system have multiple versions,
 * falling back to the raw version string if compact tags collide.
 */
export function distinctVersionTag(
  record: { readonly version?: string | null },
  sameSystem: readonly { readonly version?: string | null }[],
): string {
  const raw = record.version?.trim() ?? '';
  if (!raw) return '';
  const short = shortVersion(raw);
  const distinctShort = new Set(
    sameSystem.map((other) => shortVersion(other.version?.trim() ?? '')),
  );
  if (distinctShort.size > 1) return short;
  const distinctRaw = new Set(
    sameSystem.map((other) => other.version?.trim() ?? ''),
  );
  return distinctRaw.size > 1 ? raw : '';
}
/**
 * Distinct readable label for a system row or series among peer records.
 * Adds the version only when peer records carry multiple versions of that system,
 * and adds the machine only when peers share that system and version across machines.
 */
export function systemLabel(
  record: {
    readonly system: string;
    readonly version?: string | null;
    readonly machine?: string | null;
  },
  peers: readonly {
    readonly system: string;
    readonly version?: string | null;
    readonly machine?: string | null;
  }[],
): string {
  const sameSystem = peers.filter((other) => other.system === record.system);
  if (sameSystem.length <= 1) return record.system;
  const tag = distinctVersionTag(record, sameSystem);
  const withVersion = tag ? `${record.system} v${tag}` : record.system;
  const sameVersion = sameSystem.filter(
    (other) => (other.version?.trim() ?? '') === (record.version?.trim() ?? ''),
  );
  const distinctMachines = new Set(
    sameVersion.map((other) => other.machine ?? ''),
  );
  return distinctMachines.size > 1 && record.machine
    ? `${withVersion} (${record.machine})`
    : withVersion;
}
export const PROFILE_LABELS: Readonly<Record<string, string>> = {
  local_single_host: 'Driver and server on one host',
  economic_single_vm: 'Driver and server on one VM',
  paper_separated_vms: 'Separate driver and server VMs',
};
/** Compact engine version for narrow table headers; full build/distro strings stay in the detail panel. */
export function shortVersion(version: string): string {
  const trimmed = version.trim();
  if (!trimmed) return '';
  const base = trimmed.replace(/\s*\(.*$/, '').trim();
  const tagged = base.match(/[- ]v(\d[\w.-]*)$/i);
  const core = tagged ? tagged[1] : base.replace(/^v(?=\d)/i, '');
  return core || trimmed;
}
export const HOSTING: Readonly<Record<string, string>> = {
  no: 'Self-hosted',
  yes: 'Managed service',
};

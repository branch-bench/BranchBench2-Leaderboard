import { fixed, fmt } from '../../domain/format';

const bytesNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});

/** A latency split into its figure and unit, or null when there is no latency to show. */
export const latencyParts = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined
    ? null
    : seconds < 1
      ? { value: fixed(seconds * 1000), unit: 'ms' }
      : { value: fixed(seconds), unit: 's' };

export const latencyText = (
  seconds: number | null | undefined,
  missing = 'Not recorded',
) => {
  const parts = latencyParts(seconds);
  return parts ? `${parts.value} ${parts.unit}` : missing;
};

/** A signed storage overhead in binary byte units (paper B, KB, MB, GB labels). Unmeasured storage is never zero. */
export const storageText = (bytes: number | null | undefined) => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes))
    return 'Not measured';
  if (bytes === 0) return '0 B';
  const size = Math.abs(bytes),
    [value, unit] =
      size >= 2 ** 30
        ? [size / 2 ** 30, 'GB']
        : size >= 2 ** 20
          ? [size / 2 ** 20, 'MB']
          : size >= 2 ** 10
            ? [size / 2 ** 10, 'KB']
            : [size, 'B'];
  return `${bytes > 0 ? '+' : '−'}${bytesNumber.format(value)} ${unit}`;
};

/** Condition value formatted with the paper's warehouse scale symbol W. */
export const conditionValue = (
  axis: { readonly name: string },
  value: number,
) => (axis.name === 'scale' ? `W = ${fmt(value)}` : fmt(value));

/** Compact condition endpoint for figure headings (for example, "10k" or "8"). */
export const compactConditionValue = (
  _axis: { readonly name: string },
  value: number,
) => {
  if (Number.isInteger(value) && value >= 1_000 && value % 1_000 === 0)
    return `${value / 1_000}k`;
  return fmt(value);
};

/** Compact binary byte label for chart axes (for example, "−64 MB", "0", "4 KB", "4 MB"). */
export const axisBytesText = (bytes: number): string => {
  if (bytes === 0) return '0';
  const size = Math.abs(bytes);
  const sign = bytes < 0 ? '−' : '';
  const [value, unit] =
    size >= 2 ** 30
      ? [size / 2 ** 30, 'GB']
      : size >= 2 ** 20
        ? [size / 2 ** 20, 'MB']
        : size >= 2 ** 10
          ? [size / 2 ** 10, 'KB']
          : [size, 'B'];
  return `${sign}${fmt(value)} ${unit}`;
};

/** Compact latency label for chart axes (for example, "1 ms", "10 ms", "1 s"). */
export const axisLatencyText = (seconds: number): string =>
  seconds < 1 ? `${fixed(seconds * 1000)} ms` : `${fixed(seconds)} s`;

export const count = (n: number, one: string, many = `${one}s`) =>
  `${fmt(n)} ${n === 1 ? one : many}`;

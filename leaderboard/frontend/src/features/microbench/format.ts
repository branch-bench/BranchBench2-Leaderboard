const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const bytesNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});
const tickNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** A latency split into its figure and unit, or null when there is no latency to show. */
export const latencyParts = (seconds: number | null | undefined) =>
  seconds === null || seconds === undefined
    ? null
    : seconds < 1
      ? { value: number.format(seconds * 1000), unit: 'ms' }
      : { value: number.format(seconds), unit: 's' };

export const latencyText = (
  seconds: number | null | undefined,
  missing = 'Not recorded',
) => {
  const parts = latencyParts(seconds);
  return parts ? `${parts.value} ${parts.unit}` : missing;
};

/** A signed storage change in binary units of bytes. A storage change that was not measured is never a zero. */
export const storageText = (bytes: number | null | undefined) => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes))
    return 'Not measured';
  if (bytes === 0) return '0 B';
  const size = Math.abs(bytes),
    [value, unit] =
      size >= 2 ** 30
        ? [size / 2 ** 30, 'GiB']
        : size >= 2 ** 20
          ? [size / 2 ** 20, 'MiB']
          : size >= 2 ** 10
            ? [size / 2 ** 10, 'KiB']
            : [size, 'B'];
  return `${bytes > 0 ? '+' : '−'}${bytesNumber.format(value)} ${unit}`;
};

/** Condition value formatted with the paper's warehouse scale symbol W. */
export const conditionValue = (
  axis: { readonly name: string },
  value: number,
) =>
  axis.name === 'scale' ? `W = ${number.format(value)}` : number.format(value);

/** Compact condition endpoint for figure headings (for example, "10k" or "W = 8"). */
export const compactConditionValue = (
  axis: { readonly name: string },
  value: number,
) => {
  if (axis.name === 'scale') return `W = ${number.format(value)}`;
  if (Number.isInteger(value) && value >= 1_000 && value % 1_000 === 0)
    return `${value / 1_000}k`;
  return number.format(value);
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
  return `${sign}${tickNumber.format(value)} ${unit}`;
};

/** Compact latency label for chart axes (for example, "1 ms", "16 ms", "1 s"). */
export const axisLatencyText = (seconds: number): string =>
  seconds < 1
    ? `${tickNumber.format(seconds * 1000)} ms`
    : `${tickNumber.format(seconds)} s`;

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

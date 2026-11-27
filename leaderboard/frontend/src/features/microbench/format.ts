const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const bytesNumber = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 1,
});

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
  if (bytes === null || bytes === undefined) return 'Not measured';
  if (bytes === 0) return '0 B';
  const size = Math.abs(bytes),
    [value, unit] =
      size >= 2 ** 20
        ? [size / 2 ** 20, 'MiB']
        : size >= 2 ** 10
          ? [size / 2 ** 10, 'KiB']
          : [size, 'B'];
  return `${bytes > 0 ? '+' : '−'}${bytesNumber.format(value)} ${unit}`;
};

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

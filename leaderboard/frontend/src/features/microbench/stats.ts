/** Latency statistics of one cell. Both come from the same successful, timed samples. */
export const STATISTICS = { median: 'Median', mean: 'Mean' } as const;
export type Statistic = keyof typeof STATISTICS;

/** A distribution is drawn from this many comparable raw samples. Fewer samples get the measurement note. */
export const CDF_MIN_SAMPLES = 101;

export const mean = (samples: readonly number[]) =>
  samples.reduce((sum, sample) => sum + sample, 0) / samples.length;

export function median(samples: readonly number[]) {
  const ordered = [...samples].sort((a, b) => a - b),
    middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

/** What a cell knows about its latency: the timed samples when the record keeps them, else the recorded summary. */
export interface LatencySummary {
  /** Successful timed samples, in seconds. Null when the record keeps only summary statistics. */
  readonly samples: readonly number[] | null;
  /** How many successful timed samples the statistics stand for. */
  readonly count: number;
  readonly median: number | null;
  /** Null when no sample is available to average. A mean is never derived from percentiles. */
  readonly mean: number | null;
}

/**
 * The statistics of a cell. With samples, both come from them. Without samples, the recorded median and mean are
 * used as they are, and a missing mean stays missing.
 */
export function latencySummary(
  samples: readonly number[] | null,
  recorded: {
    readonly n?: number;
    readonly p50?: number;
    readonly mean?: number;
  },
): LatencySummary {
  if (samples?.length)
    return {
      samples,
      count: samples.length,
      median: median(samples),
      mean: mean(samples),
    };
  return {
    samples: null,
    count: recorded.n ?? 0,
    median: recorded.p50 ?? null,
    mean: recorded.mean ?? null,
  };
}

export const statisticOf = (summary: LatencySummary, statistic: Statistic) =>
  summary[statistic];

/** Whether the sidebar plots the samples' distribution. Summary statistics alone never make a curve. */
export const plotsDistribution = (summary: LatencySummary) =>
  summary.samples !== null && summary.samples.length >= CDF_MIN_SAMPLES;

/** The empirical cumulative distribution: each distinct value with the share of samples at or below it. */
export function ecdf(samples: readonly number[]) {
  const ordered = [...samples].sort((a, b) => a - b),
    steps: { value: number; share: number }[] = [];
  ordered.forEach((value, index) => {
    if (ordered[index + 1] !== value)
      steps.push({ value, share: (index + 1) / ordered.length });
  });
  return steps;
}

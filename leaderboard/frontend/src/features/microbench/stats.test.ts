import { describe, expect, it } from 'vitest';
import {
  CDF_MIN_SAMPLES,
  ecdf,
  latencySummary,
  mean,
  median,
  plotsDistribution,
  statisticOf,
} from './stats';

const samples = (count: number) =>
  Array.from({ length: count }, (_, index) => 0.01 + index * 0.001);

describe('latency statistics', () => {
  it('computes a mean and a median that differ from the same samples', () => {
    const skewed = [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 1.9];
    const summary = latencySummary(skewed, { n: 10, p50: 0.5, mean: 0.5 });
    expect(summary.count).toBe(10);
    expect(statisticOf(summary, 'median')).toBeCloseTo(0.1);
    expect(statisticOf(summary, 'mean')).toBeCloseTo(0.28);
    expect(median([3, 1, 2])).toBe(2);
    expect(mean([1, 2, 6])).toBe(3);
  });

  it('never derives a mean from percentiles', () => {
    const summaryOnly = latencySummary(null, { n: 10, p50: 0.2 });
    expect(summaryOnly).toEqual({
      samples: null,
      count: 10,
      median: 0.2,
      mean: null,
    });
    expect(latencySummary([], { n: 0 }).median).toBeNull();
    expect(latencySummary(null, { n: 200, p50: 0.2, mean: 0.3 }).mean).toBe(
      0.3,
    );
  });

  it('plots a distribution from 101 raw samples and not from fewer', () => {
    expect(CDF_MIN_SAMPLES).toBe(101);
    for (const [count, plotted] of [
      [1, false],
      [9, false],
      [10, false],
      [100, false],
      [101, true],
      [1600, true],
    ] as const)
      expect(plotsDistribution(latencySummary(samples(count), {}))).toBe(
        plotted,
      );
  });

  it('does not reconstruct a curve from summary statistics', () => {
    expect(
      plotsDistribution(latencySummary(null, { n: 1600, p50: 0.2, mean: 0.3 })),
    ).toBe(false);
  });

  it('keeps concurrent-delete batch counts at n repetitions and shows the measurement note', () => {
    // 10 batch wall-clock samples stays below CDF_MIN_SAMPLES even when each batch deletes k = 32 branches.
    const batchSummary = latencySummary(samples(10), { n: 10, p50: 0.0145 });
    expect(batchSummary.count).toBe(10);
    expect(plotsDistribution(batchSummary)).toBe(false);
  });

  it('steps the empirical distribution once per distinct value', () => {
    expect(ecdf([0.3, 0.1, 0.1, 0.2])).toEqual([
      { value: 0.1, share: 0.5 },
      { value: 0.2, share: 0.75 },
      { value: 0.3, share: 1 },
    ]);
  });
});

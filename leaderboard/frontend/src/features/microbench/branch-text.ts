import { conditionValue, count } from './format';
import { branchLatency, branchStorageScope, type Measurement } from './model';
import { isBatchAxis } from './operations';
import { STATISTICS, type Statistic } from './stats';

/** The timed unit of a condition: one call, or one whole batch for concurrent delete. */
export const timedUnit = (measurement: Measurement) =>
  isBatchAxis(measurement.axis)
    ? (['batch', 'batches'] as const)
    : (['run', 'runs'] as const);

export const samplingText = (
  measurement: Measurement,
  statistic: Statistic,
) => {
  const timed = branchLatency(measurement.point).count,
    [one, many] = timedUnit(measurement);
  return `${STATISTICS[statistic]} of ${count(timed, `timed ${one}`, `timed ${many}`)} after ${count(measurement.record.warmup, 'warm-up run')}.`;
};

/** What one timed sample of a condition covers. Storage is read outside this timer. */
export const timerText = (measurement: Measurement) =>
  isBatchAxis(measurement.axis)
    ? `The timer covers one whole batch: ${count(measurement.value, 'delete')} issued at once, one client per branch. One batch is one latency sample. Preparation, storage readings and cleanup are outside the timer.`
    : `The timer covers one ${measurement.operation} call through the common API, including the adapter’s work. Preparation, storage readings and cleanup are outside the timer.`;

export const storageScopeText = (measurement: Measurement) => {
  const scope = branchStorageScope(measurement.record, measurement.point);
  if (scope === null) {
    return isBatchAxis(measurement.axis)
      ? 'Batch measurement: storage read before and after the whole batch, outside the timer, not per deleted branch.'
      : 'Storage read before and after each timed run, outside the timer.';
  }
  return isBatchAxis(measurement.axis)
    ? `Batch measurement: the ${scope}’s storage overhead across the whole batch, not per deleted branch.`
    : `The ${scope}’s storage, read before and after each timed run, outside the timer.`;
};

export const conditionText = (measurement: Measurement) =>
  `${measurement.axis.label}: ${conditionValue(measurement.axis, measurement.value)}`;

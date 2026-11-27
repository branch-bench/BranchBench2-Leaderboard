import { EmpiricalCdf } from '../../components/ecdf';
import { count, latencyText } from './format';
import {
  CDF_MIN_SAMPLES,
  plotsDistribution,
  type LatencySummary,
} from './stats';

/**
 * How a cell's latency was measured. With 101 or more comparable raw samples it also plots their distribution.
 * With fewer, or with summary statistics only, the note stands alone: no curve is reconstructed.
 */
export function LatencyEvidence({
  summary,
  timer,
  unit,
}: {
  summary: LatencySummary;
  /** What one timed sample covers. */
  timer: string;
  /** The timed unit: a run, a batch or a call. */
  unit: readonly [one: string, many: string];
}) {
  return (
    <div className="measurement-note" id="latency-evidence">
      <b>How latency was measured</b>
      <p>{timer}</p>
      {plotsDistribution(summary) && summary.samples ? (
        <EmpiricalCdf
          samples={summary.samples}
          format={(seconds) => latencyText(seconds)}
        />
      ) : (
        <p>
          {summary.samples
            ? `This cell has ${count(summary.count, `timed ${unit[0]}`, `timed ${unit[1]}`)}.`
            : `This record keeps the summary of ${count(summary.count, `timed ${unit[0]}`, `timed ${unit[1]}`)} and no individual latencies.`}{' '}
          A distribution is plotted only from {CDF_MIN_SAMPLES} or more raw
          timed samples of one condition.
        </p>
      )}
    </div>
  );
}

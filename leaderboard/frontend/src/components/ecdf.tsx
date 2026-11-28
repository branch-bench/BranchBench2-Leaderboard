import { ecdf } from '../features/microbench/stats';

const WIDTH = 320,
  HEIGHT = 150,
  PAD = { left: 42, right: 10, top: 12, bottom: 28 };

/** The empirical cumulative distribution of raw latency samples, as a step line from the fastest to the slowest. */
export function EmpiricalCdf({
  samples,
  format,
}: {
  samples: readonly number[];
  /** Prints a latency in seconds with its unit. */
  format: (seconds: number) => string;
}) {
  const steps = ecdf(samples),
    lo = steps[0].value,
    hi = steps[steps.length - 1].value,
    flat = lo === hi,
    // Identical samples have no range to spread, so their one step stands in the middle.
    x = (value: number) =>
      PAD.left +
      (flat ? 0.5 : (value - lo) / (hi - lo)) * (WIDTH - PAD.left - PAD.right),
    y = (share: number) =>
      HEIGHT - PAD.bottom - share * (HEIGHT - PAD.top - PAD.bottom),
    half = steps.find((step) => step.share >= 0.5)!.value;
  const path = steps
    .map(
      (step, index) =>
        `${index ? `H${x(step.value).toFixed(1)}` : `M${x(step.value).toFixed(1)} ${y(0).toFixed(1)}`}V${y(step.share).toFixed(1)}`,
    )
    .join('');
  return (
    <figure className="ecdf">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={`Empirical cumulative distribution of ${samples.length} timed latency samples, from ${format(lo)} to ${format(hi)}. Half of the samples are at or below ${format(half)}.`}
      >
        {[0, 0.5, 1].map((share) => (
          <g key={share}>
            <line
              className="ecdf-grid"
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={y(share)}
              y2={y(share)}
            />
            <text
              className="ecdf-tick"
              x={PAD.left - 6}
              y={y(share) + 4}
              textAnchor="end"
            >
              {share * 100}%
            </text>
          </g>
        ))}
        <path className="ecdf-line" d={path} />
        {flat ? (
          <text
            className="ecdf-tick"
            x={x(lo)}
            y={HEIGHT - 6}
            textAnchor="middle"
          >
            {format(lo)}
          </text>
        ) : (
          <>
            <text className="ecdf-tick" x={PAD.left} y={HEIGHT - 6}>
              {format(lo)}
            </text>
            <text
              className="ecdf-tick"
              x={WIDTH - PAD.right}
              y={HEIGHT - 6}
              textAnchor="end"
            >
              {format(hi)}
            </text>
          </>
        )}
      </svg>
      <figcaption>
        Share of the {samples.length.toLocaleString('en-US')} timed samples at
        or below each latency.
      </figcaption>
    </figure>
  );
}

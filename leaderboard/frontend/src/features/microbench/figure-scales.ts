import { scaleLog, scaleSymlog } from 'd3-scale';

export interface ContinuousScaleResult {
  readonly map: (value: number) => number;
  readonly ticks: readonly number[];
  readonly domain: readonly [number, number];
}

export interface StorageScaleResult extends ContinuousScaleResult {
  readonly kind: 'log' | 'symlog';
  readonly hasZeroLine: boolean;
  readonly hasNegative: boolean;
}

const LATENCY_CANDIDATES: readonly number[] = [
  0.0001, 0.001, 0.01, 0.1, 1, 10, 100, 1000,
];

const BYTE_CANDIDATES: readonly number[] = Array.from(
  { length: 41 },
  (_, exp) => 2 ** exp,
);

const SYMLOG_CONSTANT_BYTES = 1024;

/** Pick evenly spaced candidate ticks bracketing [lo, hi]. */
function bracketTicks(
  candidates: readonly number[],
  lo: number,
  hi: number,
  maxTicks: number,
): readonly number[] {
  let iLo = 0;
  for (let i = 0; i < candidates.length; i += 1) {
    if (candidates[i]! <= lo) iLo = i;
  }
  let iHi = candidates.length - 1;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (candidates[i]! >= hi) iHi = i;
  }
  if (iLo === iHi) {
    iLo = Math.max(0, iLo - 1);
    iHi = Math.min(candidates.length - 1, iHi + 1);
  }
  const limit = Math.max(2, maxTicks);
  for (let step = 1; step < candidates.length; step += 1) {
    let best: { waste: number; first: number; last: number } | null = null;
    for (let phase = 0; phase < step; phase += 1) {
      const remLo = (((iLo - phase) % step) + step) % step;
      const first = iLo - remLo;
      const remHi = (((phase - iHi) % step) + step) % step;
      const last = iHi + remHi;
      if (first < 0 || last >= candidates.length) continue;
      const tickCount = Math.floor((last - first) / step) + 1;
      if (tickCount <= limit) {
        const waste = iLo - first + (last - iHi);
        if (!best || waste < best.waste) best = { waste, first, last };
      }
    }
    if (best) {
      const out: number[] = [];
      for (let i = best.first; i <= best.last; i += step)
        out.push(candidates[i]!);
      return out;
    }
  }
  return iLo === iHi
    ? [candidates[iLo]!]
    : [candidates[iLo]!, candidates[iHi]!];
}

/** Log10 scale (via d3-scale) for positive median latencies in seconds using base-10 decades. */
export function buildLatencyScale(
  values: readonly number[],
  range: readonly [number, number],
  maxTicks = 4,
): ContinuousScaleResult {
  const positive = values.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const lo = positive.length ? Math.min(...positive) : 0.001;
  const hi = positive.length ? Math.max(...positive) : 1;
  const ticks = bracketTicks(LATENCY_CANDIDATES, lo, hi, maxTicks);
  const domainLo = Math.min(ticks[0]!, lo) / 1.35;
  const domainHi = Math.max(ticks[ticks.length - 1]!, hi) * 1.35;
  const scale = scaleLog()
    .base(10)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    map: (value) => scale(value),
    ticks,
    domain: [domainLo, domainHi],
  };
}

/**
 * Signed storage scale (via d3-scale): base-2 `scaleLog` when every value is positive,
 * otherwise `scaleSymlog` (constant = 1 KB) preserving zero and negative freed storage.
 */
export function buildStorageScale(
  values: readonly number[],
  range: readonly [number, number],
  maxTicks = 3,
): StorageScaleResult {
  const finite = values.filter((value) => Number.isFinite(value));
  const minVal = finite.length ? Math.min(...finite) : 0;
  const maxVal = finite.length ? Math.max(...finite) : 0;

  if (finite.length > 0 && minVal > 0) {
    const ticks = bracketTicks(BYTE_CANDIDATES, minVal, maxVal, maxTicks);
    const domainLo = Math.min(ticks[0]!, minVal) / 1.5;
    const domainHi = Math.max(ticks[ticks.length - 1]!, maxVal) * 1.5;
    const scale = scaleLog()
      .base(2)
      .domain([domainLo, domainHi])
      .range([range[0], range[1]]);
    return {
      kind: 'log',
      map: (value) => scale(value),
      ticks,
      hasZeroLine: false,
      hasNegative: false,
      domain: [domainLo, domainHi],
    };
  }

  const posMax = Math.max(0, ...finite);
  const negMax = Math.max(0, ...finite.map((value) => -value));
  let ticks: number[];
  let domainLo: number;
  let domainHi: number;

  if (posMax === 0 && negMax === 0) {
    ticks = [0, 4096];
    domainLo = -512;
    domainHi = 4096 * 1.6;
  } else {
    const sideTicks = (extreme: number, stepExp: number): number[] => {
      if (extreme <= 0) return [];
      let top =
        2 ** Math.ceil(Math.log2(Math.max(extreme, 2 * SYMLOG_CONSTANT_BYTES)));
      const out: number[] = [];
      const divisor = 2 ** stepExp;
      while (top >= 2 * SYMLOG_CONSTANT_BYTES) {
        out.push(top);
        if (top / divisor < 2 * SYMLOG_CONSTANT_BYTES) break;
        top = Math.floor(top / divisor);
      }
      return out.sort((left, right) => left - right);
    };

    const tickCap = Math.max(3, maxTicks);
    let pos: number[] = [];
    let neg: number[] = [];
    for (let stepExp = 1; stepExp <= 40; stepExp += 1) {
      pos = sideTicks(posMax, stepExp);
      neg = sideTicks(negMax, stepExp);
      if (pos.length + neg.length + 1 <= tickCap) break;
    }
    ticks = [
      ...neg
        .slice()
        .reverse()
        .map((t) => -t),
      0,
      ...pos,
    ];
    domainLo = neg.length
      ? -Math.max(neg[neg.length - 1]!, negMax) * 1.6
      : -SYMLOG_CONSTANT_BYTES;
    domainHi = pos.length
      ? Math.max(pos[pos.length - 1]!, posMax) * 1.6
      : SYMLOG_CONSTANT_BYTES;
  }

  const scale = scaleSymlog()
    .constant(SYMLOG_CONSTANT_BYTES)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    kind: 'symlog',
    map: (value) => scale(value),
    ticks,
    hasZeroLine: true,
    hasNegative: negMax > 0,
    domain: [domainLo, domainHi],
  };
}

/** Log2 scale (via d3-scale) for concurrent branch deletion counts k. */
export function buildParallelKScale(
  kValues: readonly number[],
  range: readonly [number, number],
): ContinuousScaleResult {
  const positive = kValues.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  const ticks = positive.length ? [...positive].sort((a, b) => a - b) : [1, 32];
  const domainLo = ticks[0]! / 1.35;
  const domainHi = ticks[ticks.length - 1]! * 1.35;
  const scale = scaleLog()
    .base(2)
    .domain([domainLo, domainHi])
    .range([range[0], range[1]]);
  return {
    map: (value) => scale(value),
    ticks,
    domain: [domainLo, domainHi],
  };
}

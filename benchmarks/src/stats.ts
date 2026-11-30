export interface DistributionStats {
  readonly count: number;
  readonly min: number;
  readonly median: number;
  readonly p90: number;
  readonly mean: number;
  readonly stddev: number;
  readonly samples: readonly number[];
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  const frac = rank - lo;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * frac;
}

export function summarizeSamples(rawSamples: readonly number[]): DistributionStats {
  const samples = rawSamples.map(round3);
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const min = count > 0 ? sorted[0]! : 0;
  const median = round3(percentile(sorted, 50));
  const p90 = round3(percentile(sorted, 90));
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mean = count > 0 ? round3(sum / count) : 0;
  const variance =
    count > 1
      ? sorted.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (count - 1)
      : 0;
  const stddev = round3(Math.sqrt(variance));

  return {
    count,
    min,
    median,
    p90,
    mean,
    stddev,
    samples,
  };
}

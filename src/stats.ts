import type { EdgeType, LatencySample, StatsSummary } from './types';

export function computeStats(samples: LatencySample[], edge: EdgeType): StatsSummary {
  const vals = samples.filter((s) => s.edge === edge).map((s) => s.latUs);
  if (vals.length === 0) {
    return {
      count: 0,
      lastUs: 0,
      minUs: 0,
      maxUs: 0,
      meanUs: 0,
      medianUs: 0,
      stddevUs: 0,
      p95Us: 0,
      p99Us: 0,
    };
  }

  const lastUs = vals[vals.length - 1];
  const sorted = [...vals].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanUs = sum / n;
  const variance = sorted.reduce((acc, v) => acc + (v - meanUs) ** 2, 0) / n;

  const middle = Math.floor(n / 2);
  const nearestRank = (p: number) => sorted[Math.ceil(n * p) - 1];

  return {
    count: n,
    lastUs,
    minUs: sorted[0],
    maxUs: sorted[n - 1],
    meanUs,
    medianUs: n % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    stddevUs: Math.sqrt(variance),
    p95Us: nearestRank(0.95),
    p99Us: nearestRank(0.99),
  };
}

export function formatUs(us?: number): string {
  if (us === undefined) return '—';
  return `${us.toFixed(1)} µs`;
}

export function formatMs(us?: number): string {
  if (us === undefined) return '—';
  return `${(us / 1000).toFixed(3)} ms`;
}

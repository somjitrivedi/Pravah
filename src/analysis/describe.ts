export interface Distribution {
  count: number;
  total: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  p90: number;
}

export const EMPTY_DISTRIBUTION: Distribution = { count: 0, total: 0, mean: NaN, median: NaN, min: NaN, max: NaN, p90: NaN };

export function quantileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return NaN;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const a = sorted[lo]!;
  return lo === hi ? a : a + (sorted[hi]! - a) * (pos - lo);
}

export function describe(values: ArrayLike<number>, length = values.length): Distribution {
  const finite = new Float64Array(length);
  let n = 0;
  let total = 0;
  for (let i = 0; i < length; i++) {
    const v = values[i]!;
    if (Number.isNaN(v)) continue;
    finite[n++] = v;
    total += v;
  }
  if (n === 0) return EMPTY_DISTRIBUTION;
  const sorted = finite.subarray(0, n).sort();
  return {
    count: n,
    total,
    mean: total / n,
    median: quantileSorted(sorted, 0.5),
    min: sorted[0]!,
    max: sorted[n - 1]!,
    p90: quantileSorted(sorted, 0.9),
  };
}

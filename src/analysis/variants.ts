import { describe, type Distribution } from './describe.ts';
import { caseDurations } from './stats.ts';
import type { EventLog } from '../log/eventlog.ts';

export interface Variant {
  activities: Uint32Array;
  count: number;
  cases: Uint32Array;
  duration: Distribution;
}

export interface VariantIndex {
  variants: Variant[];
  caseVariant: Uint32Array;
}

export function variantKey(codes: ArrayLike<number>, lo = 0, hi = codes.length): string {
  let key = '';
  for (let i = lo; i < hi; i++) {
    const code = codes[i]!;
    key += String.fromCharCode(code & 0xffff, code >>> 16);
  }
  return key;
}

export function discoverVariants(log: EventLog): VariantIndex {
  const numCases = log.caseIds.length;
  const { caseOffsets, activity } = log;
  const ids = new Map<string, number>();
  const firstCase: number[] = [];
  const counts: number[] = [];
  const raw = new Uint32Array(numCases);
  for (let c = 0; c < numCases; c++) {
    const key = variantKey(activity, caseOffsets[c]!, caseOffsets[c + 1]!);
    let id = ids.get(key);
    if (id === undefined) {
      id = firstCase.length;
      ids.set(key, id);
      firstCase.push(c);
      counts.push(0);
    }
    counts[id]!++;
    raw[c] = id;
  }
  const order = counts.map((_, i) => i).sort((x, y) => counts[y]! - counts[x]! || firstCase[x]! - firstCase[y]!);
  const rank = new Uint32Array(order.length);
  order.forEach((id, r) => (rank[id] = r));
  const caseVariant = new Uint32Array(numCases);
  const members = order.map((id) => new Uint32Array(counts[id]!));
  const fill = new Uint32Array(order.length);
  for (let c = 0; c < numCases; c++) {
    const r = rank[raw[c]!]!;
    caseVariant[c] = r;
    members[r]![fill[r]!++] = c;
  }
  const durations = caseDurations(log);
  const variants: Variant[] = order.map((id, r) => {
    const c = firstCase[id]!;
    const cases = members[r]!;
    const d = new Float64Array(cases.length);
    for (let k = 0; k < cases.length; k++) d[k] = durations[cases[k]!]!;
    return {
      activities: activity.slice(caseOffsets[c]!, caseOffsets[c + 1]!),
      count: counts[id]!,
      cases,
      duration: describe(d),
    };
  });
  return { variants, caseVariant };
}

export function variantLabels(log: EventLog, variant: Variant): string[] {
  return Array.from(variant.activities, (code) => log.activities[code]!);
}

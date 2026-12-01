import { describe, type Distribution } from './describe.ts';
import type { EventLog } from '../log/eventlog.ts';

export interface DfgEdge {
  source: number;
  target: number;
  count: number;
  duration?: Distribution;
}

export interface Dfg {
  activities: string[];
  activityCounts: number[];
  startCounts: number[];
  endCounts: number[];
  edges: DfgEdge[];
  cases: number;
}

export interface DfgOptions {
  performance?: boolean;
}

const DENSE_LIMIT = 2048;

export function discoverDfg(log: EventLog, options: DfgOptions = {}): Dfg {
  const a = log.activities.length;
  const activityCounts = new Array<number>(a).fill(0);
  const startCounts = new Array<number>(a).fill(0);
  const endCounts = new Array<number>(a).fill(0);
  const { caseOffsets, activity } = log;
  const numCases = log.caseIds.length;
  const dense = a <= DENSE_LIMIT;
  const denseCounts = dense ? new Uint32Array(a * a) : null;
  const sparseCounts = dense ? null : new Map<number, number>();

  for (let i = 0; i < activity.length; i++) activityCounts[activity[i]!]!++;
  for (let c = 0; c < numCases; c++) {
    const lo = caseOffsets[c]!;
    const hi = caseOffsets[c + 1]!;
    if (hi === lo) continue;
    startCounts[activity[lo]!]!++;
    endCounts[activity[hi - 1]!]!++;
    for (let i = lo; i + 1 < hi; i++) {
      const key = activity[i]! * a + activity[i + 1]!;
      if (denseCounts) denseCounts[key]!++;
      else sparseCounts!.set(key, (sparseCounts!.get(key) ?? 0) + 1);
    }
  }

  const keys: number[] = [];
  const counts: number[] = [];
  if (denseCounts) {
    for (let k = 0; k < denseCounts.length; k++) {
      if (denseCounts[k]! > 0) {
        keys.push(k);
        counts.push(denseCounts[k]!);
      }
    }
  } else {
    for (const [k, v] of [...sparseCounts!].sort((x, y) => x[0] - y[0])) {
      keys.push(k);
      counts.push(v);
    }
  }

  let durations: Distribution[] | null = null;
  if (options.performance) {
    const slot = new Map<number, number>();
    keys.forEach((k, idx) => slot.set(k, idx));
    const buffers = counts.map((n) => new Float64Array(n));
    const fill = new Uint32Array(counts.length);
    const ts = log.timestamp;
    for (let c = 0; c < numCases; c++) {
      const hi = caseOffsets[c + 1]!;
      for (let i = caseOffsets[c]!; i + 1 < hi; i++) {
        const idx = slot.get(activity[i]! * a + activity[i + 1]!)!;
        buffers[idx]![fill[idx]!++] = ts[i + 1]! - ts[i]!;
      }
    }
    durations = buffers.map((b) => describe(b));
  }

  const edges: DfgEdge[] = keys.map((k, idx) => {
    const edge: DfgEdge = { source: Math.floor(k / a), target: k % a, count: counts[idx]! };
    if (durations) edge.duration = durations[idx]!;
    return edge;
  });
  edges.sort((x, y) => y.count - x.count || x.source - y.source || x.target - y.target);
  return { activities: log.activities, activityCounts, startCounts, endCounts, edges, cases: numCases };
}

export function dfgEdgeMap(dfg: Dfg): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of dfg.edges) out.set(`${dfg.activities[e.source]}\u0000${dfg.activities[e.target]}`, e.count);
  return out;
}

export function simplifyDfg(dfg: Dfg, paths: number): Dfg {
  if (paths >= 1) return dfg;
  const keepCount = Math.ceil(Math.max(0, paths) * dfg.edges.length);
  const kept = new Set<DfgEdge>(dfg.edges.slice(0, keepCount));
  const a = dfg.activities.length;
  const bestIn = new Array<DfgEdge | undefined>(a);
  const bestOut = new Array<DfgEdge | undefined>(a);
  for (const e of dfg.edges) {
    if (e.source === e.target) continue;
    if (!bestOut[e.source]) bestOut[e.source] = e;
    if (!bestIn[e.target]) bestIn[e.target] = e;
  }
  const hasIn = new Uint8Array(a);
  const hasOut = new Uint8Array(a);
  for (const e of kept) {
    if (e.source === e.target) continue;
    hasOut[e.source] = 1;
    hasIn[e.target] = 1;
  }
  for (let x = 0; x < a; x++) {
    if (dfg.activityCounts[x] === 0) continue;
    if (!hasIn[x] && dfg.startCounts[x] === 0 && bestIn[x]) kept.add(bestIn[x]!);
    if (!hasOut[x] && dfg.endCounts[x] === 0 && bestOut[x]) kept.add(bestOut[x]!);
  }
  return { ...dfg, edges: dfg.edges.filter((e) => kept.has(e)) };
}

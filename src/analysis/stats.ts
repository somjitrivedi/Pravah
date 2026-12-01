import { describe, type Distribution } from './describe.ts';
import type { EventLog } from '../log/eventlog.ts';

export interface ActivityStat {
  activity: string;
  events: number;
  cases: number;
}

export interface CountedActivity {
  activity: string;
  count: number;
}

export interface LogSummary {
  name: string;
  cases: number;
  events: number;
  activities: number;
  variants: number;
  resources: number;
  firstEvent: number;
  lastEvent: number;
  caseDuration: Distribution;
  eventsPerCase: Distribution;
  activityStats: ActivityStat[];
  startActivities: CountedActivity[];
  endActivities: CountedActivity[];
  eventAttributes: string[];
  caseAttributes: string[];
}

export function caseDurations(log: EventLog): Float64Array {
  const n = log.caseIds.length;
  const out = new Float64Array(n);
  const { caseOffsets, timestamp } = log;
  for (let c = 0; c < n; c++) {
    const lo = caseOffsets[c]!;
    const hi = caseOffsets[c + 1]!;
    out[c] = hi > lo ? timestamp[hi - 1]! - timestamp[lo]! : NaN;
  }
  return out;
}

export function caseStartTimes(log: EventLog): Float64Array {
  const n = log.caseIds.length;
  const out = new Float64Array(n);
  for (let c = 0; c < n; c++) out[c] = log.timestamp[log.caseOffsets[c]!]!;
  return out;
}

export function caseEndTimes(log: EventLog): Float64Array {
  const n = log.caseIds.length;
  const out = new Float64Array(n);
  for (let c = 0; c < n; c++) out[c] = log.timestamp[log.caseOffsets[c + 1]! - 1]!;
  return out;
}

function counted(log: EventLog, counts: number[]): CountedActivity[] {
  return counts
    .map((count, code) => ({ activity: log.activities[code]!, count }))
    .filter((x) => x.count > 0)
    .sort((x, y) => y.count - x.count || x.activity.localeCompare(y.activity));
}

export function summarize(log: EventLog, variantCount?: number): LogSummary {
  const a = log.activities.length;
  const numCases = log.caseIds.length;
  const { caseOffsets, activity, timestamp } = log;
  const events = new Array<number>(a).fill(0);
  const cases = new Array<number>(a).fill(0);
  const seen = new Int32Array(a).fill(-1);
  const starts = new Array<number>(a).fill(0);
  const ends = new Array<number>(a).fill(0);
  const sizes = new Float64Array(numCases);
  const keys = variantCount === undefined ? new Set<string>() : null;
  for (let c = 0; c < numCases; c++) {
    const lo = caseOffsets[c]!;
    const hi = caseOffsets[c + 1]!;
    sizes[c] = hi - lo;
    if (hi === lo) continue;
    starts[activity[lo]!]!++;
    ends[activity[hi - 1]!]!++;
    for (let i = lo; i < hi; i++) {
      const x = activity[i]!;
      events[x]!++;
      if (seen[x] !== c) {
        seen[x] = c;
        cases[x]!++;
      }
    }
    if (keys) keys.add(activity.subarray(lo, hi).join(','));
  }
  let first = Infinity;
  let last = -Infinity;
  for (let i = 0; i < timestamp.length; i++) {
    const t = timestamp[i]!;
    if (t < first) first = t;
    if (t > last) last = t;
  }
  let resources = 0;
  if (log.resource) {
    const used = new Uint8Array(log.resource.dict.length);
    for (const code of log.resource.codes) if (code >= 0) used[code] = 1;
    for (const u of used) resources += u;
  }
  return {
    name: log.name,
    cases: numCases,
    events: activity.length,
    activities: events.filter((e) => e > 0).length,
    variants: variantCount ?? keys!.size,
    resources,
    firstEvent: Number.isFinite(first) ? first : NaN,
    lastEvent: Number.isFinite(last) ? last : NaN,
    caseDuration: describe(caseDurations(log)),
    eventsPerCase: describe(sizes),
    activityStats: events
      .map((e, code) => ({ activity: log.activities[code]!, events: e, cases: cases[code]! }))
      .filter((s) => s.events > 0)
      .sort((x, y) => y.events - x.events || x.activity.localeCompare(y.activity)),
    startActivities: counted(log, starts),
    endActivities: counted(log, ends),
    eventAttributes: [...log.eventAttributes.keys()],
    caseAttributes: [...log.caseAttributes.keys()],
  };
}

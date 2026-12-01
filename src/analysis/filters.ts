import { caseDurations } from './stats.ts';
import { discoverVariants } from './variants.ts';
import { columnValue, permuteColumn, permuteFloat64, permuteStringColumn, type Column, type EventLog } from '../log/eventlog.ts';

export function selectEvents(log: EventLog, keep: Uint8Array): EventLog {
  const numCases = log.caseIds.length;
  const { caseOffsets, activity } = log;
  const keptEvents: number[] = [];
  const keptCases: number[] = [];
  const offsets: number[] = [0];
  for (let c = 0; c < numCases; c++) {
    const before = keptEvents.length;
    for (let i = caseOffsets[c]!; i < caseOffsets[c + 1]!; i++) if (keep[i]) keptEvents.push(i);
    if (keptEvents.length > before) {
      keptCases.push(c);
      offsets.push(keptEvents.length);
    }
  }
  if (keptEvents.length === activity.length) return log;
  const order = Uint32Array.from(keptEvents);
  const used = new Uint8Array(log.activities.length);
  for (const i of order) used[activity[i]!] = 1;
  const remap = new Uint32Array(log.activities.length);
  const activities: string[] = [];
  for (let x = 0; x < used.length; x++) {
    if (used[x]) {
      remap[x] = activities.length;
      activities.push(log.activities[x]!);
    }
  }
  const newActivity = new Uint32Array(order.length);
  for (let k = 0; k < order.length; k++) newActivity[k] = remap[activity[order[k]!]!]!;
  const eventAttributes = new Map<string, Column>();
  for (const [key, column] of log.eventAttributes) eventAttributes.set(key, permuteColumn(column, order));
  const caseAttributes = new Map<string, Column>();
  for (const [key, column] of log.caseAttributes) caseAttributes.set(key, permuteColumn(column, keptCases));
  return {
    name: log.name,
    activities,
    caseIds: keptCases.map((c) => log.caseIds[c]!),
    caseOffsets: Uint32Array.from(offsets),
    activity: newActivity,
    timestamp: permuteFloat64(log.timestamp, order),
    startTimestamp: log.startTimestamp ? permuteFloat64(log.startTimestamp, order) : null,
    resource: log.resource ? permuteStringColumn(log.resource, order) : null,
    lifecycle: log.lifecycle ? permuteStringColumn(log.lifecycle, order) : null,
    eventAttributes,
    caseAttributes,
  };
}

export function selectCases(log: EventLog, keep: (c: number) => boolean): EventLog {
  const mask = new Uint8Array(log.activity.length);
  for (let c = 0; c < log.caseIds.length; c++) {
    if (!keep(c)) continue;
    mask.fill(1, log.caseOffsets[c]!, log.caseOffsets[c + 1]!);
  }
  return selectEvents(log, mask);
}

function codesOf(log: EventLog, names: readonly string[]): Set<number> {
  const wanted = new Set(names);
  const out = new Set<number>();
  log.activities.forEach((a, code) => {
    if (wanted.has(a)) out.add(code);
  });
  return out;
}

function caseRange(log: EventLog, c: number): [number, number] {
  return [log.caseOffsets[c]!, log.caseOffsets[c + 1]!];
}

export type TimeframeMode = 'contained' | 'intersecting' | 'started' | 'completed' | 'trim';

export function filterTimeframe(log: EventLog, from: number, to: number, mode: TimeframeMode = 'contained'): EventLog {
  const ts = log.timestamp;
  if (mode === 'trim') {
    const mask = new Uint8Array(ts.length);
    for (let i = 0; i < ts.length; i++) mask[i] = ts[i]! >= from && ts[i]! <= to ? 1 : 0;
    return selectEvents(log, mask);
  }
  return selectCases(log, (c) => {
    const [lo, hi] = caseRange(log, c);
    const first = ts[lo]!;
    const last = ts[hi - 1]!;
    switch (mode) {
      case 'contained':
        return first >= from && last <= to;
      case 'intersecting':
        return first <= to && last >= from;
      case 'started':
        return first >= from && first <= to;
      case 'completed':
        return last >= from && last <= to;
    }
  });
}

export interface VariantFilter {
  top?: number;
  coverage?: number;
}

export function filterVariants(log: EventLog, filter: VariantFilter): EventLog {
  const { variants, caseVariant } = discoverVariants(log);
  let keep = variants.length;
  if (filter.top !== undefined) keep = Math.min(keep, Math.max(0, Math.floor(filter.top)));
  if (filter.coverage !== undefined) {
    const target = filter.coverage * log.caseIds.length;
    let covered = 0;
    let k = 0;
    while (k < variants.length && covered < target) covered += variants[k++]!.count;
    keep = Math.min(keep, k);
  }
  return selectCases(log, (c) => caseVariant[c]! < keep);
}

export function filterActivities(log: EventLog, names: readonly string[], mode: 'keep' | 'remove' = 'keep'): EventLog {
  const codes = codesOf(log, names);
  const mask = new Uint8Array(log.activity.length);
  for (let i = 0; i < mask.length; i++) mask[i] = codes.has(log.activity[i]!) === (mode === 'keep') ? 1 : 0;
  return selectEvents(log, mask);
}

export function filterTopActivities(log: EventLog, fraction: number): EventLog {
  if (fraction >= 1) return log;
  const counts = new Array<number>(log.activities.length).fill(0);
  for (const x of log.activity) counts[x]!++;
  const present = counts.map((n, code) => ({ n, code })).filter((x) => x.n > 0);
  present.sort((x, y) => y.n - x.n || x.code - y.code);
  const keep = Math.max(1, Math.ceil(fraction * present.length));
  return filterActivities(
    log,
    present.slice(0, keep).map((x) => log.activities[x.code]!),
    'keep',
  );
}

export function filterCasesWithActivities(log: EventLog, names: readonly string[], mode: 'any' | 'all' | 'none' = 'any'): EventLog {
  const codes = codesOf(log, names);
  const required = new Set(names).size;
  return selectCases(log, (c) => {
    const [lo, hi] = caseRange(log, c);
    const present = new Set<number>();
    for (let i = lo; i < hi; i++) if (codes.has(log.activity[i]!)) present.add(log.activity[i]!);
    if (mode === 'any') return present.size > 0;
    if (mode === 'none') return present.size === 0;
    return present.size === required;
  });
}

export function filterStartActivities(log: EventLog, names: readonly string[]): EventLog {
  const codes = codesOf(log, names);
  return selectCases(log, (c) => codes.has(log.activity[log.caseOffsets[c]!]!));
}

export function filterEndActivities(log: EventLog, names: readonly string[]): EventLog {
  const codes = codesOf(log, names);
  return selectCases(log, (c) => codes.has(log.activity[log.caseOffsets[c + 1]! - 1]!));
}

export function filterCaseDuration(log: EventLog, min = 0, max = Infinity): EventLog {
  const durations = caseDurations(log);
  return selectCases(log, (c) => durations[c]! >= min && durations[c]! <= max);
}

export function filterCaseSize(log: EventLog, min = 1, max = Infinity): EventLog {
  return selectCases(log, (c) => {
    const n = log.caseOffsets[c + 1]! - log.caseOffsets[c]!;
    return n >= min && n <= max;
  });
}

export function filterDirectlyFollows(log: EventLog, source: string, target: string, mode: 'include' | 'exclude' = 'include'): EventLog {
  const s = log.activities.indexOf(source);
  const t = log.activities.indexOf(target);
  return selectCases(log, (c) => {
    let found = false;
    if (s >= 0 && t >= 0) {
      const [lo, hi] = caseRange(log, c);
      for (let i = lo; i + 1 < hi && !found; i++) found = log.activity[i] === s && log.activity[i + 1] === t;
    }
    return found === (mode === 'include');
  });
}

function attributeText(column: Column, i: number): string | null {
  const v = columnValue(column, i);
  if (v === null) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

export function filterCaseAttribute(
  log: EventLog,
  key: string,
  values: ReadonlyArray<string | number | boolean>,
  mode: 'include' | 'exclude' = 'include',
): EventLog {
  const column = log.caseAttributes.get(key);
  if (!column) throw new Error(`unknown case attribute "${key}"`);
  const wanted = new Set(values.map(String));
  return selectCases(log, (c) => {
    const v = attributeText(column, c);
    return (v !== null && wanted.has(v)) === (mode === 'include');
  });
}

export function filterLifecycle(log: EventLog, transitions: readonly string[]): EventLog {
  const column = log.lifecycle;
  if (!column) return log;
  const wanted = new Set(transitions.map((t) => t.toLowerCase()));
  const ok = column.dict.map((t) => wanted.has(t.toLowerCase()));
  const mask = new Uint8Array(log.activity.length);
  for (let i = 0; i < mask.length; i++) {
    const code = column.codes[i]!;
    mask[i] = code < 0 || ok[code] ? 1 : 0;
  }
  return selectEvents(log, mask);
}

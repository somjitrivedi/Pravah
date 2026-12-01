import { Growable, Interner } from './growable.ts';
import {
  permuteColumn,
  permuteFloat64,
  permuteStringColumn,
  type AttributeKind,
  type AttributeValue,
  type Column,
  type EventLog,
  type StringColumn,
} from './eventlog.ts';

export interface EventInput {
  caseId: string;
  activity: string;
  timestamp: number;
  startTimestamp?: number;
  resource?: string | null;
  lifecycle?: string | null;
  attributes?: Record<string, AttributeValue | null | undefined>;
}

export interface BuilderOptions {
  inferTypes?: boolean;
  sortByTimestamp?: boolean;
}

const NUMERIC = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
const LEADING_ZERO = /^[+-]?0\d/;

function looksNumeric(s: string): boolean {
  return NUMERIC.test(s) && !LEADING_ZERO.test(s);
}

function kindOf(value: AttributeValue): AttributeKind {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'date';
}

function stringify(kind: AttributeKind, raw: number): string {
  if (kind === 'date') return new Date(raw).toISOString();
  if (kind === 'boolean') return raw === 1 ? 'true' : 'false';
  return String(raw);
}

export class ColumnBuilder {
  kind: AttributeKind | null = null;
  private strings: Interner | null = null;
  private codes: Growable<Int32Array> | null = null;
  private numbers: Growable<Float64Array> | null = null;
  private bools: Growable<Int8Array> | null = null;

  private init(kind: AttributeKind): void {
    this.kind = kind;
    if (kind === 'string') {
      this.strings = new Interner();
      this.codes = new Growable(Int32Array, -1);
    } else if (kind === 'boolean') {
      this.bools = new Growable(Int8Array, -1);
    } else {
      this.numbers = new Growable(Float64Array, NaN);
    }
  }

  private convertToString(): void {
    const previous = this.kind!;
    const strings = new Interner();
    const codes = new Growable(Int32Array, -1);
    if (previous === 'boolean') {
      const src = this.bools!;
      for (let i = 0; i < src.length; i++) {
        const v = src.get(i);
        if (v >= 0) codes.set(i, strings.intern(stringify('boolean', v)));
      }
    } else {
      const src = this.numbers!;
      for (let i = 0; i < src.length; i++) {
        const v = src.get(i);
        if (!Number.isNaN(v)) codes.set(i, strings.intern(stringify(previous, v)));
      }
    }
    this.kind = 'string';
    this.strings = strings;
    this.codes = codes;
    this.numbers = null;
    this.bools = null;
  }

  set(index: number, value: AttributeValue): void {
    const kind = kindOf(value);
    if (this.kind === null) this.init(kind);
    else if (this.kind !== kind && this.kind !== 'string') this.convertToString();
    switch (this.kind) {
      case 'string': {
        const s = typeof value === 'string' ? value : value instanceof Date ? value.toISOString() : String(value);
        this.codes!.set(index, this.strings!.intern(s));
        break;
      }
      case 'boolean':
        this.bools!.set(index, value ? 1 : 0);
        break;
      case 'date':
        this.numbers!.set(index, (value as Date).getTime());
        break;
      default:
        this.numbers!.set(index, value as number);
    }
  }

  build(length: number, infer: boolean): Column {
    switch (this.kind) {
      case 'string': {
        this.codes!.padTo(length);
        const column: StringColumn = { kind: 'string', dict: this.strings!.values, codes: this.codes!.toArray() };
        return infer ? inferColumn(column) : column;
      }
      case 'boolean':
        this.bools!.padTo(length);
        return { kind: 'boolean', values: this.bools!.toArray() };
      case 'number':
      case 'date':
        this.numbers!.padTo(length);
        return { kind: this.kind, values: this.numbers!.toArray() };
      default:
        throw new Error('empty column');
    }
  }
}

export function inferColumn(column: StringColumn): Column {
  const dict = column.dict;
  if (dict.length === 0) return column;
  if (dict.every(looksNumeric)) {
    const parsed = dict.map(Number);
    const values = new Float64Array(column.codes.length);
    for (let i = 0; i < values.length; i++) {
      const code = column.codes[i]!;
      values[i] = code < 0 ? NaN : parsed[code]!;
    }
    return { kind: 'number', values };
  }
  const lower = dict.map((s) => s.toLowerCase());
  if (lower.every((s) => s === 'true' || s === 'false')) {
    const values = new Int8Array(column.codes.length);
    for (let i = 0; i < values.length; i++) {
      const code = column.codes[i]!;
      values[i] = code < 0 ? -1 : lower[code] === 'true' ? 1 : 0;
    }
    return { kind: 'boolean', values };
  }
  return column;
}

export class LogBuilder {
  private readonly name: string;
  private readonly infer: boolean;
  private readonly sort: boolean;
  private readonly cases = new Interner();
  private readonly activities = new Interner();
  private readonly resources = new Interner();
  private readonly lifecycles = new Interner();
  private readonly caseOf = new Growable(Uint32Array);
  private readonly activity = new Growable(Uint32Array);
  private readonly timestamps = new Growable(Float64Array, NaN);
  private readonly starts = new Growable(Float64Array, NaN);
  private readonly resource = new Growable(Int32Array, -1);
  private readonly lifecycle = new Growable(Int32Array, -1);
  private readonly eventColumns = new Map<string, ColumnBuilder>();
  private readonly caseColumns = new Map<string, ColumnBuilder>();
  private hasStart = false;
  private hasResource = false;
  private hasLifecycle = false;

  constructor(name: string, options: BuilderOptions = {}) {
    this.name = name;
    this.infer = options.inferTypes ?? false;
    this.sort = options.sortByTimestamp ?? true;
  }

  get eventCount(): number {
    return this.activity.length;
  }

  get caseCount(): number {
    return this.cases.size;
  }

  addEvent(event: EventInput): void {
    const i = this.activity.length;
    this.caseOf.push(this.cases.intern(event.caseId));
    this.activity.push(this.activities.intern(event.activity));
    this.timestamps.set(i, event.timestamp);
    if (event.startTimestamp !== undefined && !Number.isNaN(event.startTimestamp)) {
      this.starts.set(i, event.startTimestamp);
      this.hasStart = true;
    }
    if (event.resource != null) {
      this.resource.set(i, this.resources.intern(event.resource));
      this.hasResource = true;
    }
    if (event.lifecycle != null) {
      this.lifecycle.set(i, this.lifecycles.intern(event.lifecycle));
      this.hasLifecycle = true;
    }
    if (event.attributes) {
      for (const key in event.attributes) {
        const value = event.attributes[key];
        if (value == null) continue;
        let column = this.eventColumns.get(key);
        if (!column) {
          column = new ColumnBuilder();
          this.eventColumns.set(key, column);
        }
        column.set(i, value);
      }
    }
  }

  setCaseAttribute(caseId: string, key: string, value: AttributeValue | null | undefined): void {
    if (value == null) return;
    const c = this.cases.intern(caseId);
    let column = this.caseColumns.get(key);
    if (!column) {
      column = new ColumnBuilder();
      this.caseColumns.set(key, column);
    }
    column.set(c, value);
  }

  build(): EventLog {
    const n = this.activity.length;
    const numCases = this.cases.size;
    const caseOf = this.caseOf.data;
    const ts = this.timestamps.data;
    const offsets = new Uint32Array(numCases + 1);
    for (let i = 0; i < n; i++) offsets[caseOf[i]! + 1]!++;
    for (let c = 0; c < numCases; c++) offsets[c + 1]! += offsets[c]!;
    const cursor = offsets.slice(0, numCases);
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[cursor[caseOf[i]!]!++] = i;
    if (this.sort) sortCases(order, offsets, ts);

    const timestamp = new Float64Array(n);
    const activity = new Uint32Array(n);
    const act = this.activity.data;
    for (let k = 0; k < n; k++) {
      const i = order[k]!;
      timestamp[k] = ts[i]!;
      activity[k] = act[i]!;
    }
    this.starts.padTo(n);
    this.resource.padTo(n);
    this.lifecycle.padTo(n);
    const eventAttributes = new Map<string, Column>();
    for (const [key, column] of this.eventColumns) eventAttributes.set(key, permuteColumn(column.build(n, this.infer), order));
    const caseAttributes = new Map<string, Column>();
    for (const [key, column] of this.caseColumns) caseAttributes.set(key, column.build(numCases, this.infer));

    return {
      name: this.name,
      activities: this.activities.values,
      caseIds: this.cases.values,
      caseOffsets: offsets,
      activity,
      timestamp,
      startTimestamp: this.hasStart ? permuteFloat64(this.starts.data, order) : null,
      resource: this.hasResource
        ? permuteStringColumn({ kind: 'string', dict: this.resources.values, codes: this.resource.data }, order)
        : null,
      lifecycle: this.hasLifecycle
        ? permuteStringColumn({ kind: 'string', dict: this.lifecycles.values, codes: this.lifecycle.data }, order)
        : null,
      eventAttributes,
      caseAttributes,
    };
  }
}

function sortCases(order: Uint32Array, offsets: Uint32Array, ts: Float64Array): void {
  const numCases = offsets.length - 1;
  for (let c = 0; c < numCases; c++) {
    const lo = offsets[c]!;
    const hi = offsets[c + 1]!;
    let sorted = true;
    let missing = false;
    for (let k = lo; k < hi; k++) {
      const t = ts[order[k]!]!;
      if (Number.isNaN(t)) {
        missing = true;
        break;
      }
      if (k + 1 < hi && t > ts[order[k + 1]!]!) sorted = false;
    }
    if (sorted || missing) continue;
    const slice = Array.from(order.subarray(lo, hi));
    slice.sort((a, b) => ts[a]! - ts[b]! || a - b);
    order.set(slice, lo);
  }
}

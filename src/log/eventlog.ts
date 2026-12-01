export type AttributeKind = 'string' | 'number' | 'date' | 'boolean';

export interface StringColumn {
  kind: 'string';
  dict: string[];
  codes: Int32Array;
}

export interface NumericColumn {
  kind: 'number' | 'date';
  values: Float64Array;
}

export interface BooleanColumn {
  kind: 'boolean';
  values: Int8Array;
}

export type Column = StringColumn | NumericColumn | BooleanColumn;

export type AttributeValue = string | number | boolean | Date;

export interface EventLog {
  name: string;
  activities: string[];
  caseIds: string[];
  caseOffsets: Uint32Array;
  activity: Uint32Array;
  timestamp: Float64Array;
  startTimestamp: Float64Array | null;
  resource: StringColumn | null;
  lifecycle: StringColumn | null;
  eventAttributes: Map<string, Column>;
  caseAttributes: Map<string, Column>;
}

export function numCases(log: EventLog): number {
  return log.caseIds.length;
}

export function numEvents(log: EventLog): number {
  return log.activity.length;
}

export function caseLength(log: EventLog, c: number): number {
  return log.caseOffsets[c + 1]! - log.caseOffsets[c]!;
}

export function caseActivities(log: EventLog, c: number): string[] {
  const out: string[] = [];
  for (let i = log.caseOffsets[c]!; i < log.caseOffsets[c + 1]!; i++) out.push(log.activities[log.activity[i]!]!);
  return out;
}

export function columnValue(column: Column, i: number): AttributeValue | null {
  switch (column.kind) {
    case 'string': {
      const code = column.codes[i]!;
      return code < 0 ? null : column.dict[code]!;
    }
    case 'number': {
      const v = column.values[i]!;
      return Number.isNaN(v) ? null : v;
    }
    case 'date': {
      const v = column.values[i]!;
      return Number.isNaN(v) ? null : new Date(v);
    }
    case 'boolean': {
      const v = column.values[i]!;
      return v < 0 ? null : v === 1;
    }
  }
}

export function columnLength(column: Column): number {
  return column.kind === 'string' ? column.codes.length : column.values.length;
}

export function permuteColumn(column: Column, order: ArrayLike<number>): Column {
  const n = order.length;
  switch (column.kind) {
    case 'string': {
      const codes = new Int32Array(n);
      for (let i = 0; i < n; i++) codes[i] = column.codes[order[i]!]!;
      return { kind: 'string', dict: column.dict, codes };
    }
    case 'number':
    case 'date': {
      const values = new Float64Array(n);
      for (let i = 0; i < n; i++) values[i] = column.values[order[i]!]!;
      return { kind: column.kind, values };
    }
    case 'boolean': {
      const values = new Int8Array(n);
      for (let i = 0; i < n; i++) values[i] = column.values[order[i]!]!;
      return { kind: 'boolean', values };
    }
  }
}

export function permuteStringColumn(column: StringColumn, order: ArrayLike<number>): StringColumn {
  return permuteColumn(column, order) as StringColumn;
}

export function permuteFloat64(values: Float64Array, order: ArrayLike<number>): Float64Array {
  const n = order.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = values[order[i]!]!;
  return out;
}

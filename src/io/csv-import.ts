import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { basename } from 'node:path';
import { CsvParser, detectDelimiter } from './csv.ts';
import { LogBuilder } from '../log/builder.ts';
import { timestampParser, type TimestampParser } from '../log/timestamp.ts';
import type { EventLog } from '../log/eventlog.ts';

export interface CsvMapping {
  caseId: string;
  activity: string;
  timestamp: string;
  startTimestamp?: string;
  resource?: string;
  lifecycle?: string;
  caseAttributes?: string[];
  ignore?: string[];
}

export interface CsvImportOptions {
  name?: string;
  delimiter?: string;
  mapping?: Partial<CsvMapping>;
  timestampFormat?: string;
  skipInvalid?: boolean;
  sortByTimestamp?: boolean;
}

export interface ImportResult {
  log: EventLog;
  skipped: number;
  warnings: string[];
}

const CANDIDATES: Record<'caseId' | 'activity' | 'timestamp' | 'startTimestamp' | 'resource' | 'lifecycle', string[]> = {
  caseId: ['case:concept:name', 'case id', 'caseid', 'case', 'case number', 'trace id'],
  activity: ['concept:name', 'activity', 'activity name', 'event', 'event name', 'task', 'action'],
  timestamp: [
    'time:timestamp',
    'timestamp',
    'complete timestamp',
    'end timestamp',
    'completion time',
    'end time',
    'end date',
    'time',
    'date',
  ],
  startTimestamp: ['start timestamp', 'start time', 'start date', 'start:timestamp'],
  resource: ['org:resource', 'resource', 'user', 'agent', 'performer', 'employee'],
  lifecycle: ['lifecycle:transition', 'lifecycle', 'transition', 'event type'],
};

function normalize(header: string): string {
  return header.trim().toLowerCase().replace(/[_\s-]+/g, ' ');
}

export function detectMapping(headers: string[], partial: Partial<CsvMapping> = {}): CsvMapping {
  const normalized = headers.map(normalize);
  const used = new Set<number>();
  const resolve = (key: keyof typeof CANDIDATES, required: boolean): string | undefined => {
    const explicit = partial[key];
    if (explicit !== undefined) {
      const idx = headers.indexOf(explicit);
      if (idx < 0) throw new Error(`column "${explicit}" (${key}) not found; columns: ${headers.join(', ')}`);
      used.add(idx);
      return explicit;
    }
    for (const candidate of CANDIDATES[key]) {
      const idx = normalized.findIndex((h, i) => h === candidate && !used.has(i));
      if (idx >= 0) {
        used.add(idx);
        return headers[idx];
      }
    }
    if (required) throw new Error(`cannot detect the ${key} column; pass it explicitly. Columns: ${headers.join(', ')}`);
    return undefined;
  };
  const caseId = resolve('caseId', true)!;
  const activity = resolve('activity', true)!;
  const startTimestamp = resolve('startTimestamp', false);
  const timestamp = resolve('timestamp', true)!;
  const resource = resolve('resource', false);
  const lifecycle = resolve('lifecycle', false);
  const caseAttributes =
    partial.caseAttributes ?? headers.filter((h, i) => !used.has(i) && h.toLowerCase().startsWith('case:'));
  return {
    caseId,
    activity,
    timestamp,
    ...(startTimestamp !== undefined ? { startTimestamp } : {}),
    ...(resource !== undefined ? { resource } : {}),
    ...(lifecycle !== undefined ? { lifecycle } : {}),
    caseAttributes,
    ignore: partial.ignore ?? [],
  };
}

interface FieldPlan {
  index: number;
  key: string;
}

export class CsvLogReader {
  private readonly options: CsvImportOptions;
  private readonly builder: LogBuilder;
  private parser: CsvParser | null = null;
  private pending = '';
  private parse: TimestampParser;
  private headers: string[] | null = null;
  private plan: {
    caseId: number;
    activity: number;
    timestamp: number;
    start: number;
    resource: number;
    lifecycle: number;
    caseAttributes: FieldPlan[];
    eventAttributes: FieldPlan[];
  } | null = null;
  skipped = 0;
  readonly warnings: string[] = [];

  constructor(name: string, options: CsvImportOptions = {}) {
    this.options = options;
    this.builder = new LogBuilder(options.name ?? name, {
      inferTypes: true,
      sortByTimestamp: options.sortByTimestamp ?? true,
    });
    this.parse = timestampParser(options.timestampFormat);
  }

  private onHeader(headers: string[]): void {
    this.headers = headers;
    const m = detectMapping(headers, this.options.mapping);
    const idx = (h: string | undefined) => (h === undefined ? -1 : headers.indexOf(h));
    const core = new Set([m.caseId, m.activity, m.timestamp, m.startTimestamp, m.resource, m.lifecycle]);
    const caseSet = new Set(m.caseAttributes);
    const ignore = new Set(m.ignore);
    const caseAttributes: FieldPlan[] = [];
    const eventAttributes: FieldPlan[] = [];
    headers.forEach((h, i) => {
      if (core.has(h) || ignore.has(h) || h.trim() === '') return;
      if (caseSet.has(h)) caseAttributes.push({ index: i, key: h.toLowerCase().startsWith('case:') ? h.slice(5) : h });
      else eventAttributes.push({ index: i, key: h });
    });
    this.plan = {
      caseId: idx(m.caseId),
      activity: idx(m.activity),
      timestamp: idx(m.timestamp),
      start: idx(m.startTimestamp),
      resource: idx(m.resource),
      lifecycle: idx(m.lifecycle),
      caseAttributes,
      eventAttributes,
    };
  }

  private reject(record: number, reason: string): void {
    if (!this.options.skipInvalid) throw new Error(`record ${record}: ${reason}`);
    this.skipped++;
    if (this.warnings.length < 20) this.warnings.push(`record ${record}: ${reason}`);
  }

  private onRow(fields: string[], record: number): void {
    if (!this.headers) {
      this.onHeader(fields);
      return;
    }
    const p = this.plan!;
    const caseId = fields[p.caseId];
    const activity = fields[p.activity];
    const rawTs = fields[p.timestamp];
    if (caseId === undefined || caseId === '') return this.reject(record, 'missing case id');
    if (activity === undefined || activity === '') return this.reject(record, 'missing activity');
    const timestamp = rawTs === undefined || rawTs === '' ? NaN : this.parse(rawTs);
    if (Number.isNaN(timestamp)) return this.reject(record, `invalid timestamp "${rawTs ?? ''}"`);
    let startTimestamp: number | undefined;
    if (p.start >= 0) {
      const rawStart = fields[p.start];
      if (rawStart !== undefined && rawStart !== '') {
        startTimestamp = this.parse(rawStart);
        if (Number.isNaN(startTimestamp)) return this.reject(record, `invalid start timestamp "${rawStart}"`);
      }
    }
    let attributes: Record<string, string> | undefined;
    for (const a of p.eventAttributes) {
      const v = fields[a.index];
      if (v === undefined || v === '') continue;
      (attributes ??= {})[a.key] = v;
    }
    const resource = p.resource >= 0 ? fields[p.resource] : undefined;
    const lifecycle = p.lifecycle >= 0 ? fields[p.lifecycle] : undefined;
    this.builder.addEvent({
      caseId,
      activity,
      timestamp,
      ...(startTimestamp !== undefined ? { startTimestamp } : {}),
      resource: resource ? resource : null,
      lifecycle: lifecycle ? lifecycle : null,
      ...(attributes ? { attributes } : {}),
    });
    for (const a of p.caseAttributes) {
      const v = fields[a.index];
      if (v !== undefined && v !== '') this.builder.setCaseAttribute(caseId, a.key, v);
    }
  }

  push(chunk: string): void {
    if (!this.parser) {
      this.pending += chunk;
      if (!/[\r\n]/.test(this.pending)) return;
      const delimiter = this.options.delimiter ?? detectDelimiter(this.pending);
      this.parser = new CsvParser(delimiter, (fields, record) => this.onRow(fields, record));
      chunk = this.pending;
      this.pending = '';
    }
    this.parser.push(chunk);
  }

  finish(): ImportResult {
    if (!this.parser) {
      const delimiter = this.options.delimiter ?? detectDelimiter(this.pending);
      this.parser = new CsvParser(delimiter, (fields, record) => this.onRow(fields, record));
      this.parser.push(this.pending);
      this.pending = '';
    }
    this.parser.end();
    if (!this.headers) throw new Error('empty CSV');
    return { log: this.builder.build(), skipped: this.skipped, warnings: this.warnings };
  }
}

export function importCsvText(text: string, options: CsvImportOptions = {}): ImportResult {
  const reader = new CsvLogReader(options.name ?? 'log', options);
  reader.push(text);
  return reader.finish();
}

export function logNameFromPath(path: string): string {
  return basename(path).replace(/\.gz$/i, '').replace(/\.(csv|xes|txt)$/i, '');
}

export function openTextStream(path: string): AsyncIterable<string> {
  const raw = createReadStream(path, { highWaterMark: 1 << 20 });
  const stream = path.toLowerCase().endsWith('.gz') ? raw.pipe(createGunzip()) : raw;
  stream.setEncoding('utf8');
  return stream as AsyncIterable<string>;
}

export async function importCsv(path: string, options: CsvImportOptions = {}): Promise<ImportResult> {
  const reader = new CsvLogReader(options.name ?? logNameFromPath(path), options);
  for await (const chunk of openTextStream(path)) reader.push(chunk);
  return reader.finish();
}

import { XmlTokenizer } from './xml.ts';
import { logNameFromPath, openTextStream, type ImportResult } from './csv-import.ts';
import { LogBuilder } from '../log/builder.ts';
import { parseIsoTimestamp } from '../log/timestamp.ts';
import { columnValue, type AttributeValue, type EventLog } from '../log/eventlog.ts';

export interface XesImportOptions {
  name?: string;
  sortByTimestamp?: boolean;
}

const ATTRIBUTE_TAGS = new Set(['string', 'date', 'int', 'float', 'boolean', 'id', 'list', 'container']);
const CORE_EVENT_KEYS = new Set(['concept:name', 'time:timestamp', 'org:resource', 'lifecycle:transition', 'start_timestamp']);

interface PendingEvent {
  attributes: Map<string, AttributeValue>;
}

function typedValue(tag: string, raw: string | undefined): AttributeValue | undefined {
  if (raw === undefined) return undefined;
  switch (tag) {
    case 'string':
    case 'id':
      return raw;
    case 'date': {
      const t = parseIsoTimestamp(raw);
      return Number.isNaN(t) ? raw : new Date(t);
    }
    case 'int':
    case 'float': {
      const v = Number(raw);
      return raw.trim() === '' || Number.isNaN(v) ? raw : v;
    }
    case 'boolean':
      return raw.trim().toLowerCase() === 'true';
    default:
      return undefined;
  }
}

export class XesLogReader {
  private readonly builder: LogBuilder;
  private readonly tokenizer: XmlTokenizer;
  private globalDepth = 0;
  private attributeDepth = 0;
  private trace: Map<string, AttributeValue> | null = null;
  private traceEvents: PendingEvent[] = [];
  private event: PendingEvent | null = null;
  private traceCount = 0;
  private readonly seenCases = new Map<string, number>();
  skipped = 0;
  emptyTraces = 0;
  readonly warnings: string[] = [];

  constructor(name: string, options: XesImportOptions = {}) {
    this.builder = new LogBuilder(options.name ?? name, { sortByTimestamp: options.sortByTimestamp ?? true });
    this.tokenizer = new XmlTokenizer({
      open: (tag, attrs, selfClosing) => this.open(tag, attrs, selfClosing),
      close: () => this.close(),
    });
  }

  private warn(message: string): void {
    if (this.warnings.length < 20) this.warnings.push(message);
  }

  private stack: string[] = [];

  private open(tag: string, attrs: Record<string, string>, selfClosing: boolean): void {
    if (!selfClosing) this.stack.push(tag);
    if (this.globalDepth > 0) {
      if (!selfClosing) this.globalDepth++;
      return;
    }
    if (this.attributeDepth > 0) {
      if (!selfClosing) this.attributeDepth++;
      return;
    }
    if (tag === 'global') {
      if (!selfClosing) this.globalDepth = 1;
      return;
    }
    if (tag === 'trace') {
      this.trace = new Map();
      this.traceEvents = [];
      if (selfClosing) this.flushTrace();
      return;
    }
    if (tag === 'event') {
      this.event = { attributes: new Map() };
      if (selfClosing) this.finishEvent();
      return;
    }
    if (ATTRIBUTE_TAGS.has(tag)) {
      const key = attrs.key;
      const value = typedValue(tag, attrs.value);
      if (key !== undefined && value !== undefined) {
        if (this.event) this.event.attributes.set(key, value);
        else if (this.trace) this.trace.set(key, value);
      }
      if (!selfClosing) this.attributeDepth = 1;
    }
  }

  private close(): void {
    const tag = this.stack.pop();
    if (this.globalDepth > 0) {
      this.globalDepth--;
      return;
    }
    if (this.attributeDepth > 0) {
      this.attributeDepth--;
      return;
    }
    if (tag === 'event') this.finishEvent();
    else if (tag === 'trace') this.flushTrace();
  }

  private finishEvent(): void {
    const event = this.event!;
    this.event = null;
    if (this.trace) this.traceEvents.push(event);
    else {
      this.skipped++;
      this.warn('event outside of a trace ignored');
    }
  }

  private flushTrace(): void {
    const trace = this.trace!;
    this.trace = null;
    this.traceCount++;
    const events = this.traceEvents;
    this.traceEvents = [];
    const named = trace.get('concept:name');
    let caseId = named === undefined ? `trace-${this.traceCount}` : String(named instanceof Date ? named.toISOString() : named);
    const seen = this.seenCases.get(caseId);
    if (seen !== undefined) {
      this.seenCases.set(caseId, seen + 1);
      this.warn(`duplicate trace name "${caseId}" renamed to "${caseId}#${seen + 1}"`);
      caseId = `${caseId}#${seen + 1}`;
    } else {
      this.seenCases.set(caseId, 1);
    }
    let added = 0;
    for (const e of events) {
      const activity = e.attributes.get('concept:name');
      if (activity === undefined) {
        this.skipped++;
        this.warn(`event without concept:name in trace "${caseId}" ignored`);
        continue;
      }
      const ts = e.attributes.get('time:timestamp');
      const start = e.attributes.get('start_timestamp');
      const resource = e.attributes.get('org:resource');
      const lifecycle = e.attributes.get('lifecycle:transition');
      let attributes: Record<string, AttributeValue> | undefined;
      for (const [k, v] of e.attributes) {
        if (CORE_EVENT_KEYS.has(k)) continue;
        (attributes ??= {})[k] = v;
      }
      this.builder.addEvent({
        caseId,
        activity: String(activity),
        timestamp: ts instanceof Date ? ts.getTime() : NaN,
        ...(start instanceof Date ? { startTimestamp: start.getTime() } : {}),
        resource: resource === undefined ? null : String(resource),
        lifecycle: lifecycle === undefined ? null : String(lifecycle),
        ...(attributes ? { attributes } : {}),
      });
      added++;
    }
    if (added === 0) {
      this.emptyTraces++;
      return;
    }
    for (const [k, v] of trace) if (k !== 'concept:name') this.builder.setCaseAttribute(caseId, k, v);
  }

  push(chunk: string): void {
    this.tokenizer.push(chunk);
  }

  finish(): ImportResult {
    this.tokenizer.end();
    if (this.emptyTraces > 0) this.warnings.unshift(`${this.emptyTraces} trace(s) without events ignored`);
    return { log: this.builder.build(), skipped: this.skipped, warnings: this.warnings };
  }
}

export function importXesText(text: string, options: XesImportOptions = {}): ImportResult {
  const reader = new XesLogReader(options.name ?? 'log', options);
  reader.push(text);
  return reader.finish();
}

export async function importXes(path: string, options: XesImportOptions = {}): Promise<ImportResult> {
  const reader = new XesLogReader(options.name ?? logNameFromPath(path), options);
  for await (const chunk of openTextStream(path)) reader.push(chunk);
  return reader.finish();
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  '\n': '&#10;',
  '\r': '&#13;',
  '\t': '&#9;',
};

function escapeXml(value: string): string {
  return value.replace(/[&<>"\n\r\t]/g, (c) => XML_ESCAPES[c]!);
}

function attributeXml(key: string, value: AttributeValue): string {
  const k = escapeXml(key);
  if (typeof value === 'string') return `<string key="${k}" value="${escapeXml(value)}"/>`;
  if (typeof value === 'boolean') return `<boolean key="${k}" value="${value}"/>`;
  if (typeof value === 'number') return `<${Number.isInteger(value) ? 'int' : 'float'} key="${k}" value="${value}"/>`;
  return `<date key="${k}" value="${value.toISOString()}"/>`;
}

export function* xesChunks(log: EventLog): Generator<string> {
  yield '<?xml version="1.0" encoding="UTF-8"?>\n';
  yield '<log xes.version="1849-2016" xes.features="nested-attributes" xmlns="http://www.xes-standard.org/">\n';
  yield '  <extension name="Concept" prefix="concept" uri="http://www.xes-standard.org/concept.xesext"/>\n';
  yield '  <extension name="Time" prefix="time" uri="http://www.xes-standard.org/time.xesext"/>\n';
  yield '  <extension name="Organizational" prefix="org" uri="http://www.xes-standard.org/org.xesext"/>\n';
  yield '  <extension name="Lifecycle" prefix="lifecycle" uri="http://www.xes-standard.org/lifecycle.xesext"/>\n';
  yield `  ${attributeXml('concept:name', log.name)}\n`;
  const caseColumns = [...log.caseAttributes];
  const eventColumns = [...log.eventAttributes];
  for (let c = 0; c < log.caseIds.length; c++) {
    let out = `  <trace>\n    ${attributeXml('concept:name', log.caseIds[c]!)}\n`;
    for (const [key, column] of caseColumns) {
      const v = columnValue(column, c);
      if (v !== null) out += `    ${attributeXml(key, v)}\n`;
    }
    for (let i = log.caseOffsets[c]!; i < log.caseOffsets[c + 1]!; i++) {
      out += `    <event>\n      ${attributeXml('concept:name', log.activities[log.activity[i]!]!)}\n`;
      const t = log.timestamp[i]!;
      if (!Number.isNaN(t)) out += `      ${attributeXml('time:timestamp', new Date(t))}\n`;
      if (log.startTimestamp) {
        const s = log.startTimestamp[i]!;
        if (!Number.isNaN(s)) out += `      ${attributeXml('start_timestamp', new Date(s))}\n`;
      }
      if (log.resource) {
        const r = columnValue(log.resource, i);
        if (r !== null) out += `      ${attributeXml('org:resource', r)}\n`;
      }
      if (log.lifecycle) {
        const l = columnValue(log.lifecycle, i);
        if (l !== null) out += `      ${attributeXml('lifecycle:transition', l)}\n`;
      }
      for (const [key, column] of eventColumns) {
        const v = columnValue(column, i);
        if (v !== null) out += `      ${attributeXml(key, v)}\n`;
      }
      out += '    </event>\n';
    }
    yield out + '  </trace>\n';
  }
  yield '</log>\n';
}

export function toXesString(log: EventLog): string {
  return [...xesChunks(log)].join('');
}

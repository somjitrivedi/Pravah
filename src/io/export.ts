import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { createGzip } from 'node:zlib';
import type { Writable } from 'node:stream';
import { escapeCsv } from './csv.ts';
import { xesChunks } from './xes.ts';
import { columnValue, type AttributeValue, type EventLog } from '../log/eventlog.ts';

function csvValue(value: AttributeValue | null): string {
  if (value === null) return '';
  if (value instanceof Date) return value.toISOString();
  return escapeCsv(String(value));
}

export function* csvChunks(log: EventLog): Generator<string> {
  const eventColumns = [...log.eventAttributes];
  const caseColumns = [...log.caseAttributes];
  const header = ['case:concept:name', 'concept:name', 'time:timestamp'];
  if (log.startTimestamp) header.push('start_timestamp');
  if (log.resource) header.push('org:resource');
  if (log.lifecycle) header.push('lifecycle:transition');
  for (const [key] of eventColumns) header.push(key);
  for (const [key] of caseColumns) header.push('case:' + key);
  yield header.map((h) => escapeCsv(h)).join(',') + '\n';
  for (let c = 0; c < log.caseIds.length; c++) {
    const caseId = escapeCsv(log.caseIds[c]!);
    const caseValues = caseColumns.map(([, column]) => csvValue(columnValue(column, c)));
    let out = '';
    for (let i = log.caseOffsets[c]!; i < log.caseOffsets[c + 1]!; i++) {
      const row = [caseId, escapeCsv(log.activities[log.activity[i]!]!)];
      const t = log.timestamp[i]!;
      row.push(Number.isNaN(t) ? '' : new Date(t).toISOString());
      if (log.startTimestamp) {
        const s = log.startTimestamp[i]!;
        row.push(Number.isNaN(s) ? '' : new Date(s).toISOString());
      }
      if (log.resource) row.push(csvValue(columnValue(log.resource, i)));
      if (log.lifecycle) row.push(csvValue(columnValue(log.lifecycle, i)));
      for (const [, column] of eventColumns) row.push(csvValue(columnValue(column, i)));
      for (const v of caseValues) row.push(v);
      out += row.join(',') + '\n';
    }
    yield out;
  }
}

export function toCsvString(log: EventLog): string {
  return [...csvChunks(log)].join('');
}

export async function writeChunks(path: string, chunks: Iterable<string>): Promise<void> {
  const file = createWriteStream(path);
  let sink: Writable = file;
  if (path.toLowerCase().endsWith('.gz')) {
    const gzip = createGzip();
    gzip.pipe(file);
    sink = gzip;
  }
  let pending: string[] = [];
  let size = 0;
  const flush = async () => {
    if (pending.length === 0) return;
    const ok = sink.write(pending.join(''));
    pending = [];
    size = 0;
    if (!ok) await once(sink, 'drain');
  };
  for (const chunk of chunks) {
    pending.push(chunk);
    size += chunk.length;
    if (size >= 1 << 20) await flush();
  }
  await flush();
  sink.end();
  await once(file, 'close');
}

export async function exportLog(log: EventLog, path: string): Promise<void> {
  const lower = path.toLowerCase().replace(/\.gz$/, '');
  if (lower.endsWith('.xes')) return writeChunks(path, xesChunks(log));
  if (lower.endsWith('.csv')) return writeChunks(path, csvChunks(log));
  throw new Error(`unsupported export format for ${path}; use .csv, .xes, .csv.gz or .xes.gz`);
}

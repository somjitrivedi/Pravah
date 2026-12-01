const QUOTE = 34;
const LF = 10;
const CR = 13;

function indexOrEnd(text: string, search: string, from: number): number {
  const at = text.indexOf(search, from);
  return at < 0 ? text.length : at;
}

export type RowHandler = (fields: string[], record: number) => void;

export class CsvParser {
  private readonly delimiter: number;
  private readonly onRow: RowHandler;
  private field = '';
  private row: string[] = [];
  private inQuotes = false;
  private quoteSeen = false;
  private fieldQuoted = false;
  private lastWasCR = false;
  private atStart = true;
  private record = 0;

  constructor(delimiter: string, onRow: RowHandler) {
    if (delimiter.length !== 1) throw new Error('delimiter must be a single character');
    this.delimiter = delimiter.charCodeAt(0);
    this.onRow = onRow;
  }

  private emit(row: string[]): void {
    this.record++;
    if (row.length === 1 && row[0] === '') return;
    this.onRow(row, this.record);
  }

  push(chunk: string): void {
    if (this.atStart) {
      this.atStart = false;
      if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
    }
    const n = chunk.length;
    const delim = this.delimiter;
    let field = this.field;
    let row = this.row;
    let inQuotes = this.inQuotes;
    let quoteSeen = this.quoteSeen;
    let fieldQuoted = this.fieldQuoted;
    let lastWasCR = this.lastWasCR;
    const delimText = String.fromCharCode(delim);
    let nextDelim = -1;
    let nextLF = -1;
    let nextCR = -1;
    let start = 0;
    for (let i = 0; i < n; i++) {
      const c = chunk.charCodeAt(i);
      if (inQuotes) {
        if (quoteSeen) {
          quoteSeen = false;
          if (c === QUOTE) {
            field += '"';
            start = i + 1;
            continue;
          }
          inQuotes = false;
        } else {
          if (c === QUOTE) {
            field += chunk.slice(start, i);
            quoteSeen = true;
            start = i + 1;
          }
          continue;
        }
      }
      if (c === delim) {
        row.push(start === i ? field : field + chunk.slice(start, i));
        field = '';
        fieldQuoted = false;
        start = i + 1;
        lastWasCR = false;
      } else if (c === LF || c === CR) {
        if (c === LF && lastWasCR) {
          lastWasCR = false;
          start = i + 1;
          continue;
        }
        row.push(start === i ? field : field + chunk.slice(start, i));
        field = '';
        fieldQuoted = false;
        const done = row;
        row = [];
        this.emit(done);
        start = i + 1;
        lastWasCR = c === CR;
      } else {
        lastWasCR = false;
        if (c === QUOTE && start === i && field === '' && !fieldQuoted) {
          inQuotes = true;
          fieldQuoted = true;
          start = i + 1;
        } else {
          if (nextDelim < i) nextDelim = indexOrEnd(chunk, delimText, i);
          if (nextLF < i) nextLF = indexOrEnd(chunk, '\n', i);
          if (nextCR < i) nextCR = indexOrEnd(chunk, '\r', i);
          i = Math.min(nextDelim, nextLF, nextCR) - 1;
        }
      }
    }
    if (start < n && !(inQuotes && quoteSeen)) field += chunk.slice(start, n);
    this.field = field;
    this.row = row;
    this.inQuotes = inQuotes;
    this.quoteSeen = quoteSeen;
    this.fieldQuoted = fieldQuoted;
    this.lastWasCR = lastWasCR;
  }

  end(): void {
    if (this.inQuotes && !this.quoteSeen) throw new Error(`unterminated quoted field in record ${this.record + 1}`);
    this.inQuotes = false;
    this.quoteSeen = false;
    if (this.field !== '' || this.row.length > 0 || this.fieldQuoted) {
      const row = this.row;
      row.push(this.field);
      this.row = [];
      this.field = '';
      this.fieldQuoted = false;
      this.emit(row);
    }
  }
}

export function parseCsv(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  const parser = new CsvParser(delimiter, (r) => rows.push(r));
  parser.push(text);
  parser.end();
  return rows;
}

export function detectDelimiter(sample: string): string {
  const firstLine = sample.replace(/^﻿/, '').split(/\r\n|\n|\r/, 1)[0] ?? '';
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = 0;
  for (const d of candidates) {
    let count = 0;
    let quoted = false;
    for (const ch of firstLine) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) count++;
    }
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

export function escapeCsv(value: string, delimiter = ','): string {
  if (value.includes('"') || value.includes(delimiter) || value.includes('\n') || value.includes('\r')) {
    return '"' + value.replace(/"/g, '""') + '"';
  }
  return value;
}

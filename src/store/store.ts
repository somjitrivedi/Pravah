import { DatabaseSync } from 'node:sqlite';
import type { Column, EventLog, StringColumn } from '../log/eventlog.ts';

export interface StoredLogSummary {
  id: number;
  name: string;
  source: string | null;
  importedAt: string;
  cases: number;
  events: number;
  activities: number;
}

export interface SaveOptions {
  source?: string;
  replace?: boolean;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  source TEXT,
  imported_at TEXT NOT NULL,
  num_cases INTEGER NOT NULL,
  num_events INTEGER NOT NULL,
  num_activities INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS log_columns (
  log_id INTEGER NOT NULL REFERENCES logs(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  dict TEXT,
  data BLOB NOT NULL,
  PRIMARY KEY (log_id, scope, name)
);
`;

type Bytes = Uint8Array;

function bytes(array: Float64Array | Uint32Array | Int32Array | Int8Array): Bytes {
  return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
}

function aligned(blob: Bytes): ArrayBuffer {
  return blob.slice().buffer as ArrayBuffer;
}

interface ColumnRow {
  scope: string;
  name: string;
  kind: string;
  dict: string | null;
  data: Bytes;
}

function encodeColumn(scope: string, name: string, column: Column): ColumnRow {
  switch (column.kind) {
    case 'string':
      return { scope, name, kind: 'string', dict: JSON.stringify(column.dict), data: bytes(column.codes) };
    case 'number':
    case 'date':
      return { scope, name, kind: column.kind, dict: null, data: bytes(column.values) };
    case 'boolean':
      return { scope, name, kind: 'boolean', dict: null, data: bytes(column.values) };
  }
}

function decodeColumn(row: ColumnRow): Column {
  switch (row.kind) {
    case 'string':
      return { kind: 'string', dict: JSON.parse(row.dict ?? '[]') as string[], codes: new Int32Array(aligned(row.data)) };
    case 'number':
    case 'date':
      return { kind: row.kind, values: new Float64Array(aligned(row.data)) };
    case 'boolean':
      return { kind: 'boolean', values: new Int8Array(aligned(row.data)) };
    default:
      throw new Error(`unknown column kind ${row.kind}`);
  }
}

export class LogStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  save(log: EventLog, options: SaveOptions = {}): number {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT id FROM logs WHERE name = ?').get(log.name) as { id: number } | undefined;
      if (existing) {
        if (!options.replace) throw new Error(`a log named "${log.name}" already exists; use replace to overwrite it`);
        this.db.prepare('DELETE FROM logs WHERE id = ?').run(existing.id);
      }
      const info = this.db
        .prepare(
          'INSERT INTO logs (name, source, imported_at, num_cases, num_events, num_activities) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(log.name, options.source ?? null, new Date().toISOString(), log.caseIds.length, log.activity.length, log.activities.length);
      const id = Number(info.lastInsertRowid);
      const rows: ColumnRow[] = [
        { scope: 'core', name: 'caseIds', kind: 'strings', dict: JSON.stringify(log.caseIds), data: new Uint8Array(0) },
        { scope: 'core', name: 'activities', kind: 'strings', dict: JSON.stringify(log.activities), data: new Uint8Array(0) },
        { scope: 'core', name: 'caseOffsets', kind: 'u32', dict: null, data: bytes(log.caseOffsets) },
        { scope: 'core', name: 'activity', kind: 'u32', dict: null, data: bytes(log.activity) },
        { scope: 'core', name: 'timestamp', kind: 'f64', dict: null, data: bytes(log.timestamp) },
      ];
      if (log.startTimestamp) rows.push({ scope: 'core', name: 'startTimestamp', kind: 'f64', dict: null, data: bytes(log.startTimestamp) });
      if (log.resource) rows.push(encodeColumn('core', 'resource', log.resource));
      if (log.lifecycle) rows.push(encodeColumn('core', 'lifecycle', log.lifecycle));
      for (const [key, column] of log.eventAttributes) rows.push(encodeColumn('event', key, column));
      for (const [key, column] of log.caseAttributes) rows.push(encodeColumn('case', key, column));
      const insert = this.db.prepare('INSERT INTO log_columns (log_id, scope, name, kind, dict, data) VALUES (?, ?, ?, ?, ?, ?)');
      for (const r of rows) insert.run(id, r.scope, r.name, r.kind, r.dict, r.data);
      return id;
    });
  }

  load(name: string): EventLog {
    const log = this.db.prepare('SELECT id FROM logs WHERE name = ?').get(name) as { id: number } | undefined;
    if (!log) throw new Error(`no log named "${name}"`);
    const rows = this.db
      .prepare('SELECT scope, name, kind, dict, data FROM log_columns WHERE log_id = ? ORDER BY rowid')
      .all(log.id) as unknown as ColumnRow[];
    const core = new Map<string, ColumnRow>();
    const eventAttributes = new Map<string, Column>();
    const caseAttributes = new Map<string, Column>();
    for (const r of rows) {
      if (r.scope === 'core') core.set(r.name, r);
      else if (r.scope === 'event') eventAttributes.set(r.name, decodeColumn(r));
      else caseAttributes.set(r.name, decodeColumn(r));
    }
    const need = (key: string): ColumnRow => {
      const r = core.get(key);
      if (!r) throw new Error(`log "${name}" is missing column ${key}`);
      return r;
    };
    const start = core.get('startTimestamp');
    const resource = core.get('resource');
    const lifecycle = core.get('lifecycle');
    return {
      name,
      caseIds: JSON.parse(need('caseIds').dict!) as string[],
      activities: JSON.parse(need('activities').dict!) as string[],
      caseOffsets: new Uint32Array(aligned(need('caseOffsets').data)),
      activity: new Uint32Array(aligned(need('activity').data)),
      timestamp: new Float64Array(aligned(need('timestamp').data)),
      startTimestamp: start ? new Float64Array(aligned(start.data)) : null,
      resource: resource ? (decodeColumn(resource) as StringColumn) : null,
      lifecycle: lifecycle ? (decodeColumn(lifecycle) as StringColumn) : null,
      eventAttributes,
      caseAttributes,
    };
  }

  list(): StoredLogSummary[] {
    const rows = this.db
      .prepare('SELECT id, name, source, imported_at, num_cases, num_events, num_activities FROM logs ORDER BY name')
      .all() as Array<{
      id: number;
      name: string;
      source: string | null;
      imported_at: string;
      num_cases: number;
      num_events: number;
      num_activities: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      source: r.source,
      importedAt: r.imported_at,
      cases: r.num_cases,
      events: r.num_events,
      activities: r.num_activities,
    }));
  }

  has(name: string): boolean {
    return this.db.prepare('SELECT 1 FROM logs WHERE name = ?').get(name) !== undefined;
  }

  delete(name: string): boolean {
    return Number(this.db.prepare('DELETE FROM logs WHERE name = ?').run(name).changes) > 0;
  }
}

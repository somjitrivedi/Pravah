import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simulate } from '../src/gen/simulate.ts';
import { orderToCash } from '../src/gen/models.ts';
import { exportLog, toCsvString } from '../src/io/export.ts';
import { importCsvText } from '../src/io/csv-import.ts';
import { importXesText, toXesString } from '../src/io/xes.ts';
import { importLog } from '../src/io/import.ts';
import { LogStore } from '../src/store/store.ts';
import { columnValue, type EventLog } from '../src/log/eventlog.ts';
import { LogBuilder } from '../src/log/builder.ts';

function assertSameCore(a: EventLog, b: EventLog): void {
  assert.deepEqual(b.caseIds, a.caseIds);
  assert.deepEqual([...b.caseOffsets], [...a.caseOffsets]);
  assert.deepEqual(
    Array.from(b.activity, (x) => b.activities[x]),
    Array.from(a.activity, (x) => a.activities[x]),
  );
  assert.deepEqual([...b.timestamp], [...a.timestamp]);
  assert.deepEqual(b.startTimestamp ? [...b.startTimestamp] : null, a.startTimestamp ? [...a.startTimestamp] : null);
  if (a.resource) {
    for (let i = 0; i < a.activity.length; i++) assert.equal(columnValue(b.resource!, i), columnValue(a.resource, i));
  }
}

const source = simulate(orderToCash, { cases: 300, seed: 11, noise: 0.1 });

test('XES export and import preserve the log', () => {
  const back = importXesText(toXesString(source), { name: source.name }).log;
  assertSameCore(source, back);
  for (const [key, column] of source.caseAttributes) {
    const other = back.caseAttributes.get(key)!;
    assert.equal(other.kind, column.kind);
    for (let c = 0; c < source.caseIds.length; c++) assert.deepEqual(columnValue(other, c), columnValue(column, c));
  }
});

test('CSV export and import preserve the log', () => {
  const back = importCsvText(toCsvString(source), { name: source.name }).log;
  assertSameCore(source, back);
  const value = back.caseAttributes.get('orderValue')!;
  assert.equal(value.kind, 'number');
  assert.equal(columnValue(value, 5), columnValue(source.caseAttributes.get('orderValue')!, 5));
});

test('special characters survive both formats', () => {
  const b = new LogBuilder('weird');
  b.addEvent({ caseId: 'c,1 "x"', activity: 'A & <B>', timestamp: 1000, attributes: { note: 'line1\nline2, "q"' } });
  b.addEvent({ caseId: 'c,1 "x"', activity: 'Ünïcödé ✓', timestamp: 2000 });
  const log = b.build();
  for (const back of [importXesText(toXesString(log)).log, importCsvText(toCsvString(log)).log]) {
    assertSameCore(log, back);
    assert.equal(columnValue(back.eventAttributes.get('note')!, 0), 'line1\nline2, "q"');
  }
});

test('file export round-trips through gzip for both formats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pravah-'));
  for (const file of ['log.xes', 'log.xes.gz', 'log.csv', 'log.csv.gz']) {
    const path = join(dir, file);
    await exportLog(source, path);
    const { log } = await importLog(path);
    assertSameCore(source, log);
  }
  await assert.rejects(exportLog(source, join(dir, 'log.json')), /unsupported/);
});

test('the SQLite store saves, lists, loads, replaces and deletes logs', () => {
  const store = new LogStore(':memory:');
  try {
    store.save(source, { source: 'test' });
    assert.throws(() => store.save(source), /already exists/);
    store.save(source, { replace: true });
    const list = store.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.cases, source.caseIds.length);
    assert.equal(list[0]!.events, source.activity.length);
    const loaded = store.load(source.name);
    assertSameCore(source, loaded);
    assert.deepEqual(loaded.activities, source.activities);
    assert.deepEqual([...loaded.caseAttributes.keys()], [...source.caseAttributes.keys()]);
    for (const [key, column] of source.caseAttributes) {
      const other = loaded.caseAttributes.get(key)!;
      for (let c = 0; c < source.caseIds.length; c++) assert.deepEqual(columnValue(other, c), columnValue(column, c));
    }
    assert.throws(() => store.load('nope'), /no log named/);
    assert.equal(store.delete(source.name), true);
    assert.equal(store.delete(source.name), false);
    assert.equal(store.list().length, 0);
  } finally {
    store.close();
  }
});

test('the store keeps every column kind', () => {
  const b = new LogBuilder('kinds');
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 1, lifecycle: 'start', attributes: { s: 'x', n: 1.5, d: new Date(5), f: true } });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 2, lifecycle: 'complete', attributes: { f: false } });
  const log = b.build();
  const store = new LogStore(':memory:');
  try {
    store.save(log);
    const back = store.load('kinds');
    for (const [key, column] of log.eventAttributes) {
      const other = back.eventAttributes.get(key)!;
      assert.equal(other.kind, column.kind);
      for (let i = 0; i < 2; i++) assert.deepEqual(columnValue(other, i), columnValue(column, i));
    }
    assert.equal(columnValue(back.lifecycle!, 0), 'start');
    assert.equal(columnValue(back.lifecycle!, 1), 'complete');
  } finally {
    store.close();
  }
});

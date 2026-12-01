import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LogBuilder } from '../src/log/builder.ts';
import { caseActivities, columnValue } from '../src/log/eventlog.ts';

test('groups events by case in order of first appearance and sorts by timestamp', () => {
  const b = new LogBuilder('t');
  b.addEvent({ caseId: 'c2', activity: 'B', timestamp: 20 });
  b.addEvent({ caseId: 'c1', activity: 'C', timestamp: 30 });
  b.addEvent({ caseId: 'c2', activity: 'A', timestamp: 10 });
  b.addEvent({ caseId: 'c1', activity: 'A', timestamp: 5 });
  const log = b.build();
  assert.deepEqual(log.caseIds, ['c2', 'c1']);
  assert.deepEqual([...log.caseOffsets], [0, 2, 4]);
  assert.deepEqual(caseActivities(log, 0), ['A', 'B']);
  assert.deepEqual(caseActivities(log, 1), ['A', 'C']);
  assert.deepEqual([...log.timestamp], [10, 20, 5, 30]);
});

test('keeps insertion order for equal timestamps', () => {
  const b = new LogBuilder('t');
  for (const a of ['X', 'Y', 'Z']) b.addEvent({ caseId: 'c', activity: a, timestamp: 100 });
  b.addEvent({ caseId: 'c', activity: 'W', timestamp: 50 });
  assert.deepEqual(caseActivities(b.build(), 0), ['W', 'X', 'Y', 'Z']);
});

test('keeps insertion order when a case has missing timestamps', () => {
  const b = new LogBuilder('t');
  b.addEvent({ caseId: 'c', activity: 'B', timestamp: 20 });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: NaN });
  b.addEvent({ caseId: 'c', activity: 'C', timestamp: 10 });
  assert.deepEqual(caseActivities(b.build(), 0), ['B', 'A', 'C']);
});

test('can skip sorting entirely', () => {
  const b = new LogBuilder('t', { sortByTimestamp: false });
  b.addEvent({ caseId: 'c', activity: 'B', timestamp: 20 });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 10 });
  assert.deepEqual(caseActivities(b.build(), 0), ['B', 'A']);
});

test('permutes optional columns together with events', () => {
  const b = new LogBuilder('t');
  b.addEvent({ caseId: 'c', activity: 'B', timestamp: 20, startTimestamp: 15, resource: 'bob', lifecycle: 'complete', attributes: { cost: 2 } });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 10, resource: 'ann', attributes: { cost: 1, note: 'x' } });
  const log = b.build();
  assert.deepEqual(caseActivities(log, 0), ['A', 'B']);
  assert.ok(Number.isNaN(log.startTimestamp![0]!));
  assert.equal(log.startTimestamp![1], 15);
  assert.equal(columnValue(log.resource!, 0), 'ann');
  assert.equal(columnValue(log.resource!, 1), 'bob');
  assert.equal(columnValue(log.lifecycle!, 0), null);
  assert.equal(columnValue(log.lifecycle!, 1), 'complete');
  const cost = log.eventAttributes.get('cost')!;
  assert.equal(cost.kind, 'number');
  assert.deepEqual([columnValue(cost, 0), columnValue(cost, 1)], [1, 2]);
  const note = log.eventAttributes.get('note')!;
  assert.deepEqual([columnValue(note, 0), columnValue(note, 1)], ['x', null]);
});

test('omits optional columns that were never set', () => {
  const b = new LogBuilder('t');
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 1 });
  const log = b.build();
  assert.equal(log.startTimestamp, null);
  assert.equal(log.resource, null);
  assert.equal(log.lifecycle, null);
  assert.equal(log.eventAttributes.size, 0);
});

test('stores typed case attributes and widens conflicting kinds to strings', () => {
  const b = new LogBuilder('t');
  b.addEvent({ caseId: 'c1', activity: 'A', timestamp: 1 });
  b.addEvent({ caseId: 'c2', activity: 'A', timestamp: 1 });
  b.addEvent({ caseId: 'c3', activity: 'A', timestamp: 1 });
  b.setCaseAttribute('c1', 'amount', 10);
  b.setCaseAttribute('c3', 'amount', 'unknown');
  b.setCaseAttribute('c1', 'due', new Date(Date.UTC(2026, 0, 2)));
  b.setCaseAttribute('c2', 'vip', true);
  const log = b.build();
  const amount = log.caseAttributes.get('amount')!;
  assert.equal(amount.kind, 'string');
  assert.deepEqual([0, 1, 2].map((c) => columnValue(amount, c)), ['10', null, 'unknown']);
  const due = log.caseAttributes.get('due')!;
  assert.equal(due.kind, 'date');
  assert.deepEqual(columnValue(due, 0), new Date(Date.UTC(2026, 0, 2)));
  assert.equal(columnValue(due, 2), null);
  const vip = log.caseAttributes.get('vip')!;
  assert.deepEqual([0, 1, 2].map((c) => columnValue(vip, c)), [null, true, null]);
});

test('infers numeric and boolean string columns when asked', () => {
  const b = new LogBuilder('t', { inferTypes: true });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 1, attributes: { n: '1.5', flag: 'TRUE', id: '007', mixed: '3' } });
  b.addEvent({ caseId: 'c', activity: 'B', timestamp: 2, attributes: { n: '-2e3', flag: 'false', id: '12', mixed: 'x' } });
  const log = b.build();
  assert.equal(log.eventAttributes.get('n')!.kind, 'number');
  assert.deepEqual([columnValue(log.eventAttributes.get('n')!, 0), columnValue(log.eventAttributes.get('n')!, 1)], [1.5, -2000]);
  assert.equal(log.eventAttributes.get('flag')!.kind, 'boolean');
  assert.equal(log.eventAttributes.get('id')!.kind, 'string');
  assert.equal(log.eventAttributes.get('mixed')!.kind, 'string');
});

test('handles many cases and events beyond initial buffer capacity', () => {
  const b = new LogBuilder('t');
  for (let i = 0; i < 5000; i++) b.addEvent({ caseId: `c${i % 700}`, activity: `A${i % 13}`, timestamp: 5000 - i });
  const log = b.build();
  assert.equal(log.caseIds.length, 700);
  assert.equal(log.activity.length, 5000);
  for (let c = 0; c < 700; c++) {
    for (let i = log.caseOffsets[c]!; i + 1 < log.caseOffsets[c + 1]!; i++) assert.ok(log.timestamp[i]! <= log.timestamp[i + 1]!);
  }
});

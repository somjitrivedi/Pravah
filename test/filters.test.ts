import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H, logFromTraces } from './helpers.ts';
import { LogBuilder } from '../src/log/builder.ts';
import { caseActivities, columnValue, type EventLog } from '../src/log/eventlog.ts';
import {
  filterActivities,
  filterCaseAttribute,
  filterCaseDuration,
  filterCaseSize,
  filterCasesWithActivities,
  filterDirectlyFollows,
  filterEndActivities,
  filterLifecycle,
  filterStartActivities,
  filterTimeframe,
  filterTopActivities,
  filterVariants,
  selectEvents,
} from '../src/analysis/filters.ts';

const LOG = logFromTraces([
  [['a', 0], ['b', 1], ['c', 2]],
  [['a', 10], ['c', 11]],
  [['a', 20], ['b', 21], ['c', 22]],
  [['x', 30], ['b', 40]],
  [['a', 50], ['b', 51], ['c', 52]],
]);

const traces = (log: EventLog) => log.caseIds.map((_, c) => caseActivities(log, c).join(''));

test('selecting events compacts activities and drops empty cases', () => {
  const mask = new Uint8Array(LOG.activity.length);
  mask[3] = 1;
  mask[4] = 1;
  mask[8] = 1;
  const out = selectEvents(LOG, mask);
  assert.deepEqual(out.caseIds, ['c2', 'c4']);
  assert.deepEqual(traces(out), ['ac', 'x']);
  assert.deepEqual(out.activities, ['a', 'c', 'x']);
  assert.deepEqual([...out.caseOffsets], [0, 2, 3]);
  assert.equal(selectEvents(LOG, new Uint8Array(LOG.activity.length).fill(1)), LOG);
});

test('filters by timeframe in every mode', () => {
  assert.deepEqual(filterTimeframe(LOG, 0, 21 * H, 'contained').caseIds, ['c1', 'c2']);
  assert.deepEqual(filterTimeframe(LOG, 21 * H, 35 * H, 'intersecting').caseIds, ['c3', 'c4']);
  assert.deepEqual(filterTimeframe(LOG, 10 * H, 30 * H, 'started').caseIds, ['c2', 'c3', 'c4']);
  assert.deepEqual(filterTimeframe(LOG, 10 * H, 30 * H, 'completed').caseIds, ['c2', 'c3']);
  const trimmed = filterTimeframe(LOG, 1 * H, 20 * H, 'trim');
  assert.deepEqual(traces(trimmed), ['bc', 'ac', 'a']);
});

test('filters variants by rank and coverage', () => {
  assert.deepEqual(traces(filterVariants(LOG, { top: 1 })), ['abc', 'abc', 'abc']);
  assert.deepEqual(filterVariants(LOG, { coverage: 0.7 }).caseIds, ['c1', 'c2', 'c3', 'c5']);
  assert.equal(filterVariants(LOG, { top: 0 }).caseIds.length, 0);
});

test('keeps or removes activities at event level', () => {
  assert.deepEqual(traces(filterActivities(LOG, ['a', 'c'])), ['ac', 'ac', 'ac', 'ac']);
  assert.deepEqual(traces(filterActivities(LOG, ['b'], 'remove')), ['ac', 'ac', 'ac', 'x', 'ac']);
  assert.deepEqual(traces(filterTopActivities(LOG, 0.5)), ['ab', 'a', 'ab', 'b', 'ab']);
  assert.equal(filterTopActivities(LOG, 1), LOG);
});

test('filters cases by contained, start and end activities', () => {
  assert.deepEqual(filterCasesWithActivities(LOG, ['x', 'nope'], 'any').caseIds, ['c4']);
  assert.deepEqual(filterCasesWithActivities(LOG, ['b', 'c'], 'all').caseIds, ['c1', 'c3', 'c5']);
  assert.deepEqual(filterCasesWithActivities(LOG, ['b'], 'none').caseIds, ['c2']);
  assert.deepEqual(filterStartActivities(LOG, ['x']).caseIds, ['c4']);
  assert.deepEqual(filterEndActivities(LOG, ['b']).caseIds, ['c4']);
});

test('filters cases by duration and size', () => {
  assert.deepEqual(filterCaseDuration(LOG, 0, 1 * H).caseIds, ['c2']);
  assert.deepEqual(filterCaseDuration(LOG, 5 * H).caseIds, ['c4']);
  assert.deepEqual(filterCaseSize(LOG, 3).caseIds, ['c1', 'c3', 'c5']);
  assert.deepEqual(filterCaseSize(LOG, 1, 2).caseIds, ['c2', 'c4']);
});

test('filters on directly-follows relations', () => {
  assert.deepEqual(filterDirectlyFollows(LOG, 'a', 'c').caseIds, ['c2']);
  assert.deepEqual(filterDirectlyFollows(LOG, 'a', 'b', 'exclude').caseIds, ['c2', 'c4']);
  assert.deepEqual(filterDirectlyFollows(LOG, 'a', 'zzz').caseIds, []);
});

test('filters on case attributes and keeps attributes aligned', () => {
  const b = new LogBuilder('attrs');
  for (const [id, region, amount] of [['o1', 'North', 1], ['o2', 'South', 2], ['o3', 'North', 3]] as const) {
    b.addEvent({ caseId: id, activity: 'A', timestamp: 0, attributes: { amount } });
    b.setCaseAttribute(id, 'region', region);
    b.setCaseAttribute(id, 'amount', amount);
  }
  const log = b.build();
  const north = filterCaseAttribute(log, 'region', ['North']);
  assert.deepEqual(north.caseIds, ['o1', 'o3']);
  assert.deepEqual([0, 1].map((c) => columnValue(north.caseAttributes.get('amount')!, c)), [1, 3]);
  assert.deepEqual([0, 1].map((i) => columnValue(north.eventAttributes.get('amount')!, i)), [1, 3]);
  assert.deepEqual(filterCaseAttribute(log, 'amount', [2], 'exclude').caseIds, ['o1', 'o3']);
  assert.throws(() => filterCaseAttribute(log, 'nope', ['x']), /unknown case attribute/);
});

test('filters lifecycle transitions case-insensitively', () => {
  const b = new LogBuilder('lc');
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 1, lifecycle: 'start' });
  b.addEvent({ caseId: 'c', activity: 'A', timestamp: 2, lifecycle: 'COMPLETE' });
  b.addEvent({ caseId: 'c', activity: 'B', timestamp: 3 });
  const log = b.build();
  const out = filterLifecycle(log, ['complete']);
  assert.deepEqual(caseActivities(out, 0), ['A', 'B']);
  assert.deepEqual([...out.timestamp], [2, 3]);
  assert.equal(filterLifecycle(LOG, ['complete']), LOG);
});

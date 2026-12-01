import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LogBuilder } from '../src/log/builder.ts';
import { H, logFromTraces } from './helpers.ts';
import { discoverDfg, dfgEdgeMap, simplifyDfg } from '../src/analysis/dfg.ts';
import { discoverVariants, variantLabels } from '../src/analysis/variants.ts';
import { caseDurations, summarize } from '../src/analysis/stats.ts';
import { describe, quantileSorted } from '../src/analysis/describe.ts';
import { simulate } from '../src/gen/simulate.ts';
import { orderToCash } from '../src/gen/models.ts';
import { caseActivities } from '../src/log/eventlog.ts';

const SAMPLE = logFromTraces([
  [['a', 0], ['b', 1], ['c', 3]],
  [['a', 0], ['c', 2], ['b', 6]],
  [['a', 0], ['b', 2], ['c', 3]],
  [['a', 0], ['d', 1]],
  [['a', 0], ['b', 1], ['b', 2], ['c', 4]],
]);

test('describe computes numpy-style quantiles and ignores NaN', () => {
  assert.equal(quantileSorted([1, 2, 3, 4], 0.5), 2.5);
  assert.equal(quantileSorted([1, 2, 3, 4, 5], 0.9), 4.6);
  const d = describe([4, NaN, 1, 3, 2]);
  assert.deepEqual(d, { count: 4, total: 10, mean: 2.5, median: 2.5, min: 1, max: 4, p90: 3.7 });
  assert.equal(describe([NaN]).count, 0);
});

test('discovers the directly-follows graph with counts and start/end activities', () => {
  const dfg = discoverDfg(SAMPLE);
  const edges = Object.fromEntries([...dfgEdgeMap(dfg)].map(([k, v]) => [k.replace('\u0000', '>'), v]));
  assert.deepEqual(edges, { 'a>b': 3, 'b>c': 3, 'a>c': 1, 'c>b': 1, 'a>d': 1, 'b>b': 1 });
  const byName = (arr: number[]) => Object.fromEntries(dfg.activities.map((a, i) => [a, arr[i]]));
  assert.deepEqual(byName(dfg.activityCounts), { a: 5, b: 5, c: 4, d: 1 });
  assert.deepEqual(byName(dfg.startCounts), { a: 5, b: 0, c: 0, d: 0 });
  assert.deepEqual(byName(dfg.endCounts), { a: 0, b: 1, c: 3, d: 1 });
  assert.equal(dfg.edges[0]!.count, 3);
  assert.equal(dfg.cases, 5);
});

test('computes performance on each directly-follows edge', () => {
  const dfg = discoverDfg(SAMPLE, { performance: true });
  const ab = dfg.edges.find((e) => dfg.activities[e.source] === 'a' && dfg.activities[e.target] === 'b')!;
  assert.deepEqual(ab.duration, { count: 3, total: 4 * H, mean: (4 / 3) * H, median: H, min: H, max: 2 * H, p90: 1.8 * H });
  const bc = dfg.edges.find((e) => dfg.activities[e.source] === 'b' && dfg.activities[e.target] === 'c')!;
  assert.equal(bc.duration!.median, 2 * H);
});

test('sparse and dense DFG paths agree on a large alphabet', () => {
  const b = new LogBuilder('wide');
  for (let c = 0; c < 400; c++) for (let k = 0; k < 8; k++) b.addEvent({ caseId: `c${c}`, activity: `act${(c * 7 + k * 13) % 2600}`, timestamp: k });
  const log = b.build();
  assert.ok(log.activities.length > 2048);
  const dfg = discoverDfg(log, { performance: true });
  const expected = new Map<string, number>();
  for (let c = 0; c < log.caseIds.length; c++) {
    const t = caseActivities(log, c);
    for (let i = 0; i + 1 < t.length; i++) {
      const key = `${t[i]}\u0000${t[i + 1]}`;
      expected.set(key, (expected.get(key) ?? 0) + 1);
    }
  }
  assert.deepEqual(new Map([...dfgEdgeMap(dfg)].sort()), new Map([...expected].sort()));
  assert.ok(dfg.edges.every((e) => e.duration!.mean === 1));
});

test('DFG on a simulated log matches a brute-force count', () => {
  const log = simulate(orderToCash, { cases: 2000, seed: 21, noise: 0.05 });
  const dfg = discoverDfg(log);
  const expected = new Map<string, number>();
  for (let c = 0; c < log.caseIds.length; c++) {
    const t = caseActivities(log, c);
    for (let i = 0; i + 1 < t.length; i++) {
      const key = `${t[i]}\u0000${t[i + 1]}`;
      expected.set(key, (expected.get(key) ?? 0) + 1);
    }
  }
  assert.deepEqual(new Map([...dfgEdgeMap(dfg)].sort()), new Map([...expected].sort()));
  const total = dfg.edges.reduce((s, e) => s + e.count, 0);
  assert.equal(total, log.activity.length - log.caseIds.length);
});

test('simplifying the DFG keeps the most frequent paths and every activity connected', () => {
  const log = simulate(orderToCash, { cases: 1000, seed: 4 });
  const dfg = discoverDfg(log);
  const full = simplifyDfg(dfg, 1);
  assert.equal(full.edges.length, dfg.edges.length);
  for (const fraction of [0, 0.2, 0.5]) {
    const simple = simplifyDfg(dfg, fraction);
    assert.ok(simple.edges.length <= dfg.edges.length);
    assert.ok(simple.edges.length >= Math.ceil(fraction * dfg.edges.length));
    for (let x = 0; x < dfg.activities.length; x++) {
      if (dfg.activityCounts[x] === 0) continue;
      const incoming = dfg.startCounts[x]! > 0 || simple.edges.some((e) => e.target === x && e.source !== x);
      const outgoing = dfg.endCounts[x]! > 0 || simple.edges.some((e) => e.source === x && e.target !== x);
      assert.ok(incoming && outgoing, `${dfg.activities[x]} connected at ${fraction}`);
    }
  }
  const top = simplifyDfg(dfg, 0.3).edges.slice(0, 3);
  assert.deepEqual(top, dfg.edges.slice(0, 3));
});

test('groups cases into variants sorted by frequency', () => {
  const log = logFromTraces([
    [['a', 0], ['b', 1]],
    [['a', 0], ['c', 5]],
    [['a', 0], ['b', 3]],
    [['a', 0], ['c', 1]],
    [['a', 0], ['b', 2]],
    [['x', 0]],
  ]);
  const { variants, caseVariant } = discoverVariants(log);
  assert.deepEqual(variants.map((v) => variantLabels(log, v).join('')), ['ab', 'ac', 'x']);
  assert.deepEqual(variants.map((v) => v.count), [3, 2, 1]);
  assert.deepEqual([...variants[0]!.cases], [0, 2, 4]);
  assert.deepEqual([...caseVariant], [0, 1, 0, 1, 0, 2]);
  assert.equal(variants[0]!.duration.median, 2 * H);
  assert.equal(variants[1]!.duration.mean, 3 * H);
  assert.equal(variants[2]!.duration.max, 0);
});

test('variant keys distinguish activity codes beyond 16 bits', () => {
  const b = new LogBuilder('big');
  for (let i = 0; i < 70000; i++) b.addEvent({ caseId: 'filler', activity: `f${i}`, timestamp: i });
  b.addEvent({ caseId: 'x', activity: 'f1', timestamp: 0 });
  b.addEvent({ caseId: 'y', activity: 'f65537', timestamp: 0 });
  const { variants } = discoverVariants(b.build());
  assert.equal(variants.length, 3);
});

test('summarizes the log', () => {
  const s = summarize(SAMPLE);
  assert.equal(s.cases, 5);
  assert.equal(s.events, 15);
  assert.equal(s.activities, 4);
  assert.equal(s.variants, 4);
  assert.equal(s.firstEvent, 0);
  assert.equal(s.lastEvent, 6 * H);
  assert.deepEqual([...caseDurations(SAMPLE)], [3 * H, 6 * H, 3 * H, H, 4 * H]);
  assert.equal(s.caseDuration.median, 3 * H);
  assert.equal(s.eventsPerCase.max, 4);
  assert.deepEqual(s.activityStats.find((a) => a.activity === 'b'), { activity: 'b', events: 5, cases: 4 });
  assert.deepEqual(s.startActivities, [{ activity: 'a', count: 5 }]);
  assert.deepEqual(s.endActivities, [
    { activity: 'c', count: 3 },
    { activity: 'b', count: 1 },
    { activity: 'd', count: 1 },
  ]);
});

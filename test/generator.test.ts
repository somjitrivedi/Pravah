import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulate } from '../src/gen/simulate.ts';
import { MODELS, runningExample } from '../src/gen/models.ts';
import { Rng } from '../src/gen/rng.ts';
import { act, and, formatTree, loop, seq, tau, xor } from '../src/model/process-tree.ts';
import { caseActivities } from '../src/log/eventlog.ts';

test('the RNG is deterministic and roughly uniform', () => {
  const a = new Rng(42);
  const b = new Rng(42);
  const xs = Array.from({ length: 1000 }, () => a.next());
  assert.deepEqual(xs, Array.from({ length: 1000 }, () => b.next()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  assert.ok(Math.abs(mean - 0.5) < 0.05);
  const r = new Rng(1);
  const counts = [0, 0];
  for (let i = 0; i < 10000; i++) counts[r.weighted([1, 3])]!++;
  assert.ok(counts[1]! / 10000 > 0.7 && counts[1]! / 10000 < 0.8);
});

test('formats trees like pm4py', () => {
  assert.equal(formatTree(seq(act('a'), xor(act('b'), tau()), and(act('c'), act('d')), loop(act('e'), act('f')))), "->( 'a', X( 'b', tau ), +( 'c', 'd' ), *( 'e', 'f' ) )");
});

test('same seed yields the same log, different seeds differ', () => {
  const a = simulate(runningExample, { cases: 200, seed: 3 });
  const b = simulate(runningExample, { cases: 200, seed: 3 });
  const c = simulate(runningExample, { cases: 200, seed: 4 });
  assert.deepEqual([...a.activity], [...b.activity]);
  assert.deepEqual([...a.timestamp], [...b.timestamp]);
  assert.notDeepEqual([...a.timestamp], [...c.timestamp]);
});

test('traces respect the operators of the tree', () => {
  const model = {
    name: 'ops',
    tree: seq(act('start'), xor(act('x1'), act('x2')), and(act('p1'), act('p2'), act('p3')), loop(act('body'), act('redo'), 0.5), act('end')),
  };
  const log = simulate(model, { cases: 500, seed: 9 });
  let sawLoop = false;
  const orders = new Set<string>();
  for (let c = 0; c < log.caseIds.length; c++) {
    const t = caseActivities(log, c);
    assert.equal(t[0], 'start');
    assert.equal(t.at(-1), 'end');
    assert.equal(t.filter((a) => a === 'x1' || a === 'x2').length, 1);
    for (const p of ['p1', 'p2', 'p3']) assert.equal(t.filter((a) => a === p).length, 1);
    const xIndex = t.findIndex((a) => a === 'x1' || a === 'x2');
    for (const p of ['p1', 'p2', 'p3']) assert.ok(t.indexOf(p) > xIndex);
    orders.add(t.filter((a) => a.startsWith('p')).join());
    const bodies = t.filter((a) => a === 'body').length;
    const redos = t.filter((a) => a === 'redo').length;
    assert.equal(bodies, redos + 1);
    if (redos > 0) sawLoop = true;
    for (let i = log.caseOffsets[c]!; i + 1 < log.caseOffsets[c + 1]!; i++) assert.ok(log.timestamp[i]! <= log.timestamp[i + 1]!);
    for (let i = log.caseOffsets[c]!; i < log.caseOffsets[c + 1]!; i++) assert.ok(log.startTimestamp![i]! < log.timestamp[i]!);
  }
  assert.ok(sawLoop);
  assert.ok(orders.size >= 4, `parallel branches interleave (${orders.size} orders)`);
});

test('xor weights steer branch frequencies', () => {
  const log = simulate({ name: 'w', tree: xor([act('rare'), 1], [act('common'), 9]) }, { cases: 2000, seed: 5 });
  const common = Array.from(log.activity).filter((x) => log.activities[x] === 'common').length;
  assert.ok(common > 1700 && common < 1900, String(common));
});

test('silent branches can produce empty traces, which are dropped', () => {
  const log = simulate({ name: 't', tree: xor(tau(), act('a')) }, { cases: 1000, seed: 2 });
  assert.ok(log.caseIds.length > 400 && log.caseIds.length < 600);
});

test('noise perturbs a share of traces', () => {
  const clean = simulate(runningExample, { cases: 1000, seed: 8 });
  const noisy = simulate(runningExample, { cases: 1000, seed: 8, noise: 0.3 });
  assert.equal(clean.caseIds.length, noisy.caseIds.length);
  assert.notDeepEqual([...clean.caseOffsets], [...noisy.caseOffsets]);
});

test('every built-in model generates attributes and resources', () => {
  for (const model of Object.values(MODELS)) {
    const log = simulate(model, { cases: 50, seed: 1 });
    assert.ok(log.caseIds.length > 0, model.name);
    assert.ok(log.resource, model.name);
    for (const spec of model.caseAttributes ?? []) assert.ok(log.caseAttributes.has(spec.key), `${model.name}.${spec.key}`);
  }
});

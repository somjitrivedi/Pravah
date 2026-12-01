import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { simulate } from '../src/gen/simulate.ts';
import { MODELS } from '../src/gen/models.ts';
import { exportLog } from '../src/io/export.ts';
import { importLog } from '../src/io/import.ts';
import { LogStore } from '../src/store/store.ts';
import { discoverDfg } from '../src/analysis/dfg.ts';
import { discoverVariants } from '../src/analysis/variants.ts';
import { summarize } from '../src/analysis/stats.ts';
import { filterCaseAttribute, filterVariants } from '../src/analysis/filters.ts';
import { formatCount, table } from '../src/format.ts';

const { values } = parseArgs({
  options: {
    cases: { type: 'string', default: '200000' },
    model: { type: 'string', default: 'order-to-cash' },
    xes: { type: 'boolean', default: false },
  },
});

const cases = Number(values.cases);
const model = MODELS[values.model]!;
const dir = mkdtempSync(join(tmpdir(), 'pravah-bench-'));
const rows: string[][] = [];
let events = 0;

async function step<T>(label: string, fn: () => T | Promise<T>, extra = ''): Promise<T> {
  const t0 = performance.now();
  const result = await fn();
  const ms = performance.now() - t0;
  rows.push([label, `${(ms / 1000).toFixed(2)}s`, events ? formatCount(Math.round(events / (ms / 1000))) : '-', extra]);
  return result;
}

try {
  const log = await step('simulate', () => simulate(model, { cases, seed: 1, noise: 0.05 }));
  events = log.activity.length;
  rows[0]![3] = `${formatCount(log.caseIds.length)} cases, ${formatCount(events)} events`;
  const csv = join(dir, 'log.csv');
  await step('export csv', () => exportLog(log, csv));
  rows.at(-1)![3] = `${(statSync(csv).size / 1e6).toFixed(0)} MB`;
  const imported = await step('import csv', () => importLog(csv));
  if (imported.log.activity.length !== events) throw new Error('csv import lost events');
  if (values.xes) {
    const xes = join(dir, 'log.xes');
    await step('export xes', () => exportLog(log, xes));
    rows.at(-1)![3] = `${(statSync(xes).size / 1e6).toFixed(0)} MB`;
    const fromXes = await step('import xes', () => importLog(xes));
    if (fromXes.log.activity.length !== events) throw new Error('xes import lost events');
  }
  const store = new LogStore(join(dir, 'bench.db'));
  await step('sqlite save', () => store.save(log));
  const loaded = await step('sqlite load', () => store.load(log.name));
  store.close();
  if (loaded.activity.length !== events) throw new Error('store lost events');
  const dfg = await step('dfg (frequency)', () => discoverDfg(log));
  rows.at(-1)![3] = `${dfg.edges.length} edges`;
  await step('dfg (performance)', () => discoverDfg(log, { performance: true }));
  const variants = await step('variants', () => discoverVariants(log));
  rows.at(-1)![3] = `${formatCount(variants.variants.length)} variants`;
  await step('summary', () => summarize(log, variants.variants.length));
  const top = await step('filter top-10 variants', () => filterVariants(log, { top: 10 }));
  rows.at(-1)![3] = `${formatCount(top.caseIds.length)} cases kept`;
  if (log.caseAttributes.size > 0) {
    const [key, column] = [...log.caseAttributes][0]!;
    const value = column.kind === 'string' ? column.dict[0]! : '';
    const kept = await step(`filter ${key}=${value}`, () => filterCaseAttribute(log, key, [value]));
    rows.at(-1)![3] = `${formatCount(kept.caseIds.length)} cases kept`;
  }
  console.log(`model ${model.name}, node ${process.version}\n`);
  console.log(table(['Step', 'Time', 'Events/s', 'Notes'], rows, ['l', 'r', 'r', 'l']));
  console.log(`\nheap used ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB, rss ${(process.memoryUsage().rss / 1e6).toFixed(0)} MB`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

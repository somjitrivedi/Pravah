import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseDuration, run } from '../src/cli.ts';

async function cli(...args: string[]): Promise<string> {
  let out = '';
  const code = await run(args, (t) => (out += t));
  assert.equal(code, 0, out);
  return out;
}

test('parses durations', () => {
  assert.equal(parseDuration('30m'), 1_800_000);
  assert.equal(parseDuration('1.5h'), 5_400_000);
  assert.equal(parseDuration('2d'), 172_800_000);
  assert.equal(parseDuration('0'), 0);
  assert.throws(() => parseDuration('soon'), /invalid duration/);
});

test('generate, import, inspect, filter and export through the CLI', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pravah-cli-'));
  const db = join(dir, 'p.db');
  const csv = join(dir, 'o2c.csv');
  assert.match(await cli('generate', 'order-to-cash', '--cases', '500', '--seed', '3', '--out', csv), /500 cases/);
  assert.match(await cli('import', csv, '--db', db), /imported "o2c": 500 cases/);
  await assert.rejects(run(['import', csv, '--db', db], () => {}), /already exists/);
  assert.match(await cli('import', csv, '--db', db, '--replace'), /imported/);
  assert.match(await cli('generate', 'helpdesk', '--cases', '200', '--db', db), /stored "helpdesk"/);

  const logs = await cli('logs', '--db', db);
  assert.match(logs, /o2c\s+500/);
  assert.match(logs, /helpdesk\s+200/);

  const stats = await cli('stats', 'o2c', '--db', db);
  assert.match(stats, /Cases\s+500/);
  assert.match(stats, /Create Sales Order\s+500\s+500\s+100\.0%/);
  assert.match(stats, /Case attributes:\s+region, channel, orderValue/);

  const filtered = await cli('stats', 'o2c', '--db', db, '--case-attr', 'region=North', '--with-activity', 'Send Dunning Letter');
  const filteredCases = Number(/Cases\s+([\d,]+)/.exec(filtered)![1]!.replace(/,/g, ''));
  assert.ok(filteredCases > 0 && filteredCases < 200, String(filteredCases));

  const variants = await cli('variants', 'o2c', '--db', db, '--top', '3');
  assert.match(variants, /variants over 500 cases/);
  assert.equal(variants.trim().split('\n').length, 2 + 2 + 3);

  const dfgJson = JSON.parse(await cli('dfg', 'o2c', '--db', db, '--format', 'json'));
  assert.equal(dfgJson.cases, 500);
  assert.ok(dfgJson.edges.some((e: { source: string; target: string }) => e.source === 'Create Sales Order'));
  const simplified = JSON.parse(await cli('dfg', 'o2c', '--db', db, '--format', 'json', '--paths', '0', '--activities', '0.5'));
  assert.ok(simplified.edges.length < dfgJson.edges.length);
  assert.ok(simplified.activities.length < dfgJson.activities.length);

  const dot = join(dir, 'o2c.dot');
  await cli('dfg', 'o2c', '--db', db, '--format', 'dot', '--metric', 'performance', '--out', dot);
  assert.match(readFileSync(dot, 'utf8'), /^digraph dfg \{/);
  assert.match(await cli('dfg', 'o2c', '--db', db, '--metric', 'performance'), /directly-follows relations/);

  const xes = join(dir, 'slow.xes');
  assert.match(await cli('export', 'o2c', xes, '--db', db, '--min-duration', '20d'), /wrote/);
  assert.match(await cli('import', xes, '--db', db), /imported "slow"/);
  assert.match(await cli('stats', 'slow', '--db', db), /Case duration \(min|Case duration \(mean\)/);

  assert.match(await cli('models'), /order-to-cash\n {2}->\( 'Create Sales Order'/);
  assert.match(await cli('delete', 'slow', '--db', db), /deleted/);
  await assert.rejects(run(['stats', 'slow', '--db', db], () => {}), /no log named/);
  await assert.rejects(run(['dfg', 'o2c', '--db', db, '--format', 'svg'], () => {}), /invalid --format/);
  await assert.rejects(run(['generate', 'nope'], () => {}), /unknown model/);
});

test('imports CSV with explicit column mapping', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pravah-cli-'));
  const db = join(dir, 'p.db');
  const file = join(dir, 'tickets.csv');
  writeFileSync(file, 'ticket;step;when\nT1;open;01.02.2026 08:00\nT1;close;01.02.2026 09:00\nT2;open;bad\n');
  const out = await cli('import', file, '--db', db, '--case', 'ticket', '--activity', 'step', '--timestamp', 'when', '--timestamp-format', 'DD.MM.YYYY HH:mm', '--skip-invalid');
  assert.match(out, /1 cases, 2 events/);
  assert.match(out, /skipped 1 invalid record/);
});

test('the executable reports errors on stderr with a non-zero exit code', () => {
  const result = spawnSync(process.execPath, ['src/cli.ts', 'stats', 'missing', '--db', ':memory:'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /error: no log named "missing"/);
  const help = spawnSync(process.execPath, ['src/cli.ts', '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /pravah - process mining toolkit/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectMapping, importCsv, importCsvText } from '../src/io/csv-import.ts';
import { importXes, importXesText, XesLogReader } from '../src/io/xes.ts';
import { importLog } from '../src/io/import.ts';
import { caseActivities, columnValue } from '../src/log/eventlog.ts';

const CSV = `Case ID,Activity,Complete Timestamp,Resource,case:region,amount
o1,Create,2026-01-01 09:00:00,ann,North,100
o2,Create,2026-01-01 10:00:00,bob,South,250
o1,Approve,2026-01-02 09:00:00,carl,North,
o1,Ship,2026-01-01 12:00:00,dan,North,100
`;

test('detects common column names', () => {
  const m = detectMapping(['Case ID', 'Activity', 'Start Timestamp', 'Complete Timestamp', 'Resource', 'lifecycle:transition', 'case:x', 'y']);
  assert.equal(m.caseId, 'Case ID');
  assert.equal(m.activity, 'Activity');
  assert.equal(m.startTimestamp, 'Start Timestamp');
  assert.equal(m.timestamp, 'Complete Timestamp');
  assert.equal(m.resource, 'Resource');
  assert.equal(m.lifecycle, 'lifecycle:transition');
  assert.deepEqual(m.caseAttributes, ['case:x']);
  const pm4py = detectMapping(['case:concept:name', 'concept:name', 'time:timestamp', 'org:resource']);
  assert.deepEqual([pm4py.caseId, pm4py.activity, pm4py.timestamp, pm4py.resource], ['case:concept:name', 'concept:name', 'time:timestamp', 'org:resource']);
});

test('reports missing required columns', () => {
  assert.throws(() => detectMapping(['foo', 'bar']), /caseId/);
  assert.throws(() => detectMapping(['case', 'activity', 'timestamp'], { resource: 'who' }), /"who"/);
});

test('imports a CSV log with case and event attributes', () => {
  const { log, skipped } = importCsvText(CSV, { name: 'orders' });
  assert.equal(skipped, 0);
  assert.equal(log.name, 'orders');
  assert.deepEqual(log.caseIds, ['o1', 'o2']);
  assert.deepEqual(caseActivities(log, 0), ['Create', 'Ship', 'Approve']);
  assert.equal(columnValue(log.resource!, 1), 'dan');
  const region = log.caseAttributes.get('region')!;
  assert.deepEqual([columnValue(region, 0), columnValue(region, 1)], ['North', 'South']);
  const amount = log.eventAttributes.get('amount')!;
  assert.equal(amount.kind, 'number');
  assert.equal(columnValue(amount, 2), null);
});

test('accepts explicit mappings, delimiters and timestamp formats', () => {
  const text = 'ticket;step;when\nT1;open;31/12/2025 08:00\nT1;close;01/01/2026 09:30\n';
  const { log } = importCsvText(text, {
    mapping: { caseId: 'ticket', activity: 'step', timestamp: 'when' },
    timestampFormat: 'DD/MM/YYYY HH:mm',
  });
  assert.deepEqual(caseActivities(log, 0), ['open', 'close']);
  assert.equal(log.timestamp[1], Date.UTC(2026, 0, 1, 9, 30));
});

test('fails on invalid rows unless asked to skip them', () => {
  const text = 'case,activity,timestamp\n1,A,2026-01-01\n2,,2026-01-01\n3,C,not a date\n4,D,2026-01-02\n';
  assert.throws(() => importCsvText(text), /record 3: missing activity/);
  const { log, skipped, warnings } = importCsvText(text, { skipInvalid: true });
  assert.equal(skipped, 2);
  assert.equal(warnings.length, 2);
  assert.deepEqual(log.caseIds, ['1', '4']);
});

test('imports start timestamps', () => {
  const text = 'case,activity,start_timestamp,time:timestamp\n1,A,2026-01-01T08:00:00Z,2026-01-01T09:00:00Z\n';
  const { log } = importCsvText(text);
  assert.equal(log.startTimestamp![0], Date.UTC(2026, 0, 1, 8));
  assert.equal(log.timestamp[0], Date.UTC(2026, 0, 1, 9));
});

test('streams CSV files, including gzip-compressed ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pravah-'));
  const plain = join(dir, 'orders.csv');
  const gz = join(dir, 'orders.csv.gz');
  writeFileSync(plain, CSV);
  writeFileSync(gz, gzipSync(CSV));
  const a = await importCsv(plain);
  const b = await importLog(gz);
  assert.equal(a.log.name, 'orders');
  assert.equal(b.log.name, 'orders');
  assert.deepEqual([...a.log.activity], [...b.log.activity]);
  assert.deepEqual([...a.log.timestamp], [...b.log.timestamp]);
});

const XES = `<?xml version="1.0" encoding="UTF-8" ?>
<!-- exported by a tool -->
<log xes.version="1.0" xmlns="http://www.xes-standard.org/">
  <extension name="Concept" prefix="concept" uri="http://www.xes-standard.org/concept.xesext"/>
  <global scope="event">
    <string key="concept:name" value="__INVALID__"/>
    <date key="time:timestamp" value="1970-01-01T00:00:00.000+01:00"/>
  </global>
  <classifier name="Activity" keys="concept:name"/>
  <string key="concept:name" value="sample"/>
  <trace>
    <string key="concept:name" value="T1"/>
    <float key="amount" value="12.5"/>
    <boolean key="urgent" value="true"/>
    <event>
      <string key="concept:name" value="B &amp; C"/>
      <date key="time:timestamp" value="2026-01-01T10:00:00.000+01:00"/>
      <string key="org:resource" value="ann"/>
      <string key="lifecycle:transition" value="complete"/>
      <int key="cost" value="7"/>
      <list key="tags">
        <values>
          <string key="tag" value="a"/>
          <string key="concept:name" value="nested should be ignored"/>
        </values>
      </list>
    </event>
    <event>
      <string key="concept:name" value="A"/>
      <date key="time:timestamp" value="2026-01-01T08:00:00.000+01:00"/>
    </event>
  </trace>
  <trace>
    <event>
      <string key="concept:name" value="A"/>
      <date key="time:timestamp" value="2026-01-02T08:00:00Z"/>
    </event>
    <event>
      <date key="time:timestamp" value="2026-01-02T09:00:00Z"/>
    </event>
  </trace>
  <trace>
    <string key="concept:name" value="T1"/>
    <event><string key="concept:name" value="Z"/><date key="time:timestamp" value="2026-01-03T00:00:00Z"/></event>
  </trace>
  <trace><string key="concept:name" value="empty"/></trace>
</log>
`;

test('imports XES with globals, nested attributes, entities and odd traces', () => {
  const { log, skipped, warnings } = importXesText(XES, { name: 'sample' });
  assert.deepEqual(log.caseIds, ['T1', 'trace-2', 'T1#2']);
  assert.deepEqual(caseActivities(log, 0), ['A', 'B & C']);
  assert.equal(log.timestamp[0], Date.UTC(2026, 0, 1, 7));
  assert.equal(columnValue(log.resource!, 1), 'ann');
  assert.equal(columnValue(log.lifecycle!, 1), 'complete');
  assert.equal(columnValue(log.eventAttributes.get('cost')!, 1), 7);
  assert.equal(log.eventAttributes.has('tag'), false);
  assert.equal(columnValue(log.caseAttributes.get('amount')!, 0), 12.5);
  assert.equal(columnValue(log.caseAttributes.get('urgent')!, 0), true);
  assert.equal(skipped, 1);
  assert.ok(warnings.some((w) => w.includes('without events')));
  assert.ok(warnings.some((w) => w.includes('duplicate trace name')));
});

test('XES parsing is independent of chunk boundaries', () => {
  const whole = importXesText(XES).log;
  for (const size of [1, 2, 3, 7, 16, 61, 255]) {
    const reader = new XesLogReader('log');
    for (let i = 0; i < XES.length; i += size) reader.push(XES.slice(i, i + size));
    const { log } = reader.finish();
    assert.deepEqual(log.caseIds, whole.caseIds, `chunk ${size}`);
    assert.deepEqual([...log.activity], [...whole.activity], `chunk ${size}`);
    assert.deepEqual([...log.timestamp], [...whole.timestamp], `chunk ${size}`);
    assert.deepEqual(log.activities, whole.activities, `chunk ${size}`);
  }
});

test('rejects truncated XES', () => {
  assert.throws(() => importXesText(XES.slice(0, XES.indexOf('</log>'))), /truncated/);
});

test('streams gzip-compressed XES files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pravah-'));
  const path = join(dir, 'sample.xes.gz');
  writeFileSync(path, gzipSync(XES));
  const { log } = await importXes(path);
  assert.equal(log.name, 'sample');
  assert.equal(log.caseIds.length, 3);
});

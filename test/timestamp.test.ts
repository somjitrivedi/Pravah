import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePattern, parseIsoTimestamp, timestampParser } from '../src/log/timestamp.ts';

test('parses ISO 8601 timestamps with offsets and fractions', () => {
  assert.equal(parseIsoTimestamp('2011-10-01T00:38:44.546+02:00'), Date.UTC(2011, 9, 0 + 1, 0, 38, 44, 546) - 2 * 3600000);
  assert.equal(parseIsoTimestamp('2011-10-01T00:38:44Z'), Date.UTC(2011, 9, 1, 0, 38, 44));
  assert.equal(parseIsoTimestamp('2011-10-01 00:38:44'), Date.UTC(2011, 9, 1, 0, 38, 44));
  assert.equal(parseIsoTimestamp('2011-10-01'), Date.UTC(2011, 9, 1));
  assert.equal(parseIsoTimestamp('2011-10-01T00:38'), Date.UTC(2011, 9, 1, 0, 38));
  assert.equal(parseIsoTimestamp('2011/10/01 08:00:00'), Date.UTC(2011, 9, 1, 8));
  assert.equal(parseIsoTimestamp('2011-10-01T00:00:00-0530'), Date.UTC(2011, 9, 1, 5, 30));
  assert.equal(parseIsoTimestamp('2011-10-01T00:00:00.5Z'), Date.UTC(2011, 9, 1, 0, 0, 0, 500));
  assert.equal(parseIsoTimestamp('2011-10-01T00:00:00.123456Z'), Date.UTC(2011, 9, 1) + 123.456);
});

test('matches Date.parse for offset timestamps', () => {
  for (const s of ['2016-01-01T09:51:15.304+01:00', '2010-12-30T14:32:00.000-05:00', '2020-02-29T23:59:59.999Z']) {
    assert.equal(parseIsoTimestamp(s), Date.parse(s));
  }
});

test('rejects malformed or impossible dates', () => {
  for (const s of ['', 'yesterday', '2011-13-01', '2011-02-30', '2011-10-01T25:00:00', '01-10-2011']) {
    assert.ok(Number.isNaN(parseIsoTimestamp(s)), s);
  }
});

test('compiles custom patterns', () => {
  const dmy = compilePattern('DD-MM-YYYY HH:mm:ss');
  assert.equal(dmy('31-12-2020 23:59:58'), Date.UTC(2020, 11, 31, 23, 59, 58));
  assert.ok(Number.isNaN(dmy('2020-12-31 23:59:58')));
  const us = compilePattern('M/D/YYYY H:mm');
  assert.equal(us('3/7/2021 9:05'), Date.UTC(2021, 2, 7, 9, 5));
  const short = compilePattern('DD.MM.YY');
  assert.equal(short('05.06.21'), Date.UTC(2021, 5, 5));
  const zoned = compilePattern('YYYY-MM-DD HH:mm:ss.SSS Z');
  assert.equal(zoned('2021-01-01 10:00:00.250 +01:00'), Date.UTC(2021, 0, 1, 9, 0, 0, 250));
  assert.throws(() => compilePattern('HH:mm'), /no year/);
});

test('supports epoch formats', () => {
  assert.equal(timestampParser('epoch-ms')('1700000000000'), 1700000000000);
  assert.equal(timestampParser('epoch-s')('1700000000'), 1700000000000);
  assert.ok(Number.isNaN(timestampParser('epoch-s')('')));
});

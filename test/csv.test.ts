import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CsvParser, detectDelimiter, escapeCsv, parseCsv } from '../src/io/csv.ts';

function parseChunked(text: string, size: number, delimiter = ','): string[][] {
  const rows: string[][] = [];
  const parser = new CsvParser(delimiter, (r) => rows.push(r));
  for (let i = 0; i < text.length; i += size) parser.push(text.slice(i, i + size));
  parser.end();
  return rows;
}

test('parses plain rows with LF, CRLF and CR endings', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\r1,2'), [['a', 'b'], ['1', '2']]);
});

test('handles quoted fields with delimiters, quotes and newlines', () => {
  const text = 'id,text\n1,"a, b"\n2,"say ""hi"""\n3,"line1\nline2"\n4,""\n';
  assert.deepEqual(parseCsv(text), [
    ['id', 'text'],
    ['1', 'a, b'],
    ['2', 'say "hi"'],
    ['3', 'line1\nline2'],
    ['4', ''],
  ]);
});

test('keeps empty fields and skips blank lines', () => {
  assert.deepEqual(parseCsv('a,,c\n\n,,\n'), [['a', '', 'c'], ['', '', '']]);
});

test('strips a UTF-8 byte order mark', () => {
  assert.deepEqual(parseCsv('﻿case,activity\n1,A\n'), [['case', 'activity'], ['1', 'A']]);
});

test('produces identical rows regardless of chunk boundaries', () => {
  const text = 'c,a,t\r\n"x,1","q""uote",2026-01-01\r\n"multi\r\nline",b,"" \n last,row,"end"';
  const expected = parseCsv(text);
  for (let size = 1; size <= text.length; size++) assert.deepEqual(parseChunked(text, size), expected, `chunk size ${size}`);
});

test('rejects an unterminated quoted field', () => {
  assert.throws(() => parseCsv('a,"open\n'), /unterminated/);
});

test('supports other delimiters', () => {
  assert.deepEqual(parseCsv('a;b\n"1;2";3\n', ';'), [['a', 'b'], ['1;2', '3']]);
  assert.deepEqual(parseCsv('a\tb\n1\t2\n', '\t'), [['a', 'b'], ['1', '2']]);
});

test('detects the delimiter from the header line', () => {
  assert.equal(detectDelimiter('case;activity;timestamp\n1;A;x'), ';');
  assert.equal(detectDelimiter('case\tactivity\ttimestamp\n'), '\t');
  assert.equal(detectDelimiter('"a;b",c,d\n'), ',');
  assert.equal(detectDelimiter('case|activity\n'), '|');
});

test('escapes values that need quoting', () => {
  assert.equal(escapeCsv('plain'), 'plain');
  assert.equal(escapeCsv('a,b'), '"a,b"');
  assert.equal(escapeCsv('say "hi"'), '"say ""hi"""');
  assert.deepEqual(parseCsv(['x', 'a,b', 'say "hi"', 'l1\nl2'].map((v) => escapeCsv(v)).join(',')), [['x', 'a,b', 'say "hi"', 'l1\nl2']]);
});

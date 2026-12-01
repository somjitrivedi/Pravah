export type TimestampParser = (value: string) => number;

const ISO =
  /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|z|[+-]\d{2}(?::?\d{2})?)?$/;

function fractionToMs(fraction: string | undefined): number {
  if (!fraction) return 0;
  return Number((fraction + '00').slice(0, 3)) + (fraction.length > 3 ? Number('0.' + fraction.slice(3)) : 0);
}

function offsetMinutes(zone: string | undefined): number {
  if (!zone || zone === 'Z' || zone === 'z') return 0;
  const sign = zone[0] === '-' ? -1 : 1;
  const digits = zone.slice(1).replace(':', '');
  const hours = Number(digits.slice(0, 2));
  const minutes = digits.length > 2 ? Number(digits.slice(2, 4)) : 0;
  return sign * (hours * 60 + minutes);
}

const DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(year: number, month: number): number {
  if (month === 2 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) return 29;
  return DAYS[month - 1]!;
}

function utc(year: number, month: number, day: number, hour: number, minute: number, second: number, ms: number): number {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) || hour > 24 || minute > 59 || second > 60) return NaN;
  return Date.UTC(year, month - 1, day, hour, minute, second) + ms;
}

function digit(s: string, i: number): number {
  const c = s.charCodeAt(i) - 48;
  return c >= 0 && c <= 9 ? c : -1;
}

function two(s: string, i: number): number {
  const a = digit(s, i);
  const b = digit(s, i + 1);
  return a < 0 || b < 0 ? -1 : a * 10 + b;
}

function fastIso(s: string): number | undefined {
  const n = s.length;
  if (n < 10) return undefined;
  const y1 = two(s, 0);
  const y2 = two(s, 2);
  const sep = s.charCodeAt(4);
  if (y1 < 0 || y2 < 0 || (sep !== 45 && sep !== 47) || s.charCodeAt(7) !== sep) return undefined;
  const month = two(s, 5);
  const day = two(s, 8);
  if (month < 0 || day < 0) return undefined;
  const year = y1 * 100 + y2;
  if (n === 10) return utc(year, month, day, 0, 0, 0, 0);
  const t = s.charCodeAt(10);
  if ((t !== 84 && t !== 32) || n < 16 || s.charCodeAt(13) !== 58) return undefined;
  const hour = two(s, 11);
  const minute = two(s, 14);
  if (hour < 0 || minute < 0) return undefined;
  let pos = 16;
  let second = 0;
  let ms = 0;
  if (pos < n && s.charCodeAt(pos) === 58) {
    second = two(s, pos + 1);
    if (second < 0) return undefined;
    pos += 3;
    const dot = s.charCodeAt(pos);
    if (pos < n && (dot === 46 || dot === 44)) {
      pos++;
      const startFraction = pos;
      let scale = 100;
      while (pos < n && digit(s, pos) >= 0) {
        ms += digit(s, pos) * scale;
        scale /= 10;
        pos++;
      }
      if (pos === startFraction) return undefined;
    }
  }
  let offset = 0;
  if (pos < n) {
    const z = s.charCodeAt(pos);
    if (z === 90 || z === 122) {
      pos++;
    } else if (z === 43 || z === 45) {
      const oh = two(s, pos + 1);
      if (oh < 0) return undefined;
      pos += 3;
      let om = 0;
      if (pos < n) {
        if (s.charCodeAt(pos) === 58) pos++;
        om = two(s, pos);
        if (om < 0) return undefined;
        pos += 2;
      }
      offset = (z === 45 ? -1 : 1) * (oh * 60 + om);
    } else {
      return undefined;
    }
  }
  if (pos !== n) return undefined;
  return utc(year, month, day, hour, minute, second, ms) - offset * 60000;
}

export function parseIsoTimestamp(value: string): number {
  const fast = fastIso(value);
  if (fast !== undefined) return fast;
  const m = ISO.exec(value.trim());
  if (!m) return NaN;
  const t = utc(
    Number(m[1]),
    Number(m[2]),
    Number(m[3]),
    m[4] ? Number(m[4]) : 0,
    m[5] ? Number(m[5]) : 0,
    m[6] ? Number(m[6]) : 0,
    fractionToMs(m[7]),
  );
  return t - offsetMinutes(m[8]) * 60000;
}

const TOKENS: Record<string, { pattern: string; field: string }> = {
  YYYY: { pattern: '(\\d{4})', field: 'year' },
  YY: { pattern: '(\\d{2})', field: 'year2' },
  MM: { pattern: '(\\d{2})', field: 'month' },
  M: { pattern: '(\\d{1,2})', field: 'month' },
  DD: { pattern: '(\\d{2})', field: 'day' },
  D: { pattern: '(\\d{1,2})', field: 'day' },
  HH: { pattern: '(\\d{2})', field: 'hour' },
  H: { pattern: '(\\d{1,2})', field: 'hour' },
  mm: { pattern: '(\\d{2})', field: 'minute' },
  ss: { pattern: '(\\d{2})', field: 'second' },
  SSS: { pattern: '(\\d{1,9})', field: 'fraction' },
  Z: { pattern: '(Z|[+-]\\d{2}(?::?\\d{2})?)', field: 'zone' },
};

const TOKEN_ORDER = ['YYYY', 'SSS', 'YY', 'MM', 'DD', 'HH', 'mm', 'ss', 'M', 'D', 'H', 'Z'];

export function compilePattern(format: string): TimestampParser {
  let source = '^';
  const fields: string[] = [];
  let i = 0;
  while (i < format.length) {
    const token = TOKEN_ORDER.find((t) => format.startsWith(t, i));
    if (token) {
      source += TOKENS[token]!.pattern;
      fields.push(TOKENS[token]!.field);
      i += token.length;
    } else {
      source += format[i]!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    }
  }
  if (!fields.includes('year') && !fields.includes('year2')) throw new Error(`timestamp format "${format}" has no year`);
  const regex = new RegExp(source + '$');
  return (value: string) => {
    const m = regex.exec(value.trim());
    if (!m) return NaN;
    const parts: Record<string, string> = {};
    fields.forEach((f, k) => (parts[f] = m[k + 1]!));
    const year = parts.year ? Number(parts.year) : 2000 + Number(parts.year2);
    const t = utc(
      year,
      parts.month ? Number(parts.month) : 1,
      parts.day ? Number(parts.day) : 1,
      parts.hour ? Number(parts.hour) : 0,
      parts.minute ? Number(parts.minute) : 0,
      parts.second ? Number(parts.second) : 0,
      fractionToMs(parts.fraction),
    );
    return t - offsetMinutes(parts.zone) * 60000;
  };
}

export function timestampParser(format = 'auto'): TimestampParser {
  switch (format) {
    case 'auto':
    case 'iso':
      return parseIsoTimestamp;
    case 'epoch-ms':
      return (v) => (v.trim() === '' ? NaN : Number(v));
    case 'epoch-s':
      return (v) => (v.trim() === '' ? NaN : Number(v) * 1000);
    default:
      return compilePattern(format);
  }
}

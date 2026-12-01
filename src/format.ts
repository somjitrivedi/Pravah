import type { Dfg } from './analysis/dfg.ts';

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '-';
  const sign = ms < 0 ? '-' : '';
  let s = Math.abs(ms) / 1000;
  if (s < 1) return `${sign}${Math.round(Math.abs(ms))}ms`;
  if (s < 60) return `${sign}${s.toFixed(s < 10 ? 1 : 0)}s`;
  const units: Array<[string, number]> = [
    ['d', 86400],
    ['h', 3600],
    ['m', 60],
  ];
  const parts: string[] = [];
  for (const [label, size] of units) {
    if (s >= size) {
      parts.push(`${Math.floor(s / size)}${label}`);
      s %= size;
    }
    if (parts.length === 2) break;
  }
  return sign + parts.join(' ');
}

export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

export function formatPercent(part: number, whole: number): string {
  return whole === 0 ? '-' : `${((100 * part) / whole).toFixed(1)}%`;
}

export function table(headers: string[], rows: string[][], align: Array<'l' | 'r'> = []): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)));
  const line = (cells: string[]) =>
    cells
      .map((cell, i) => (align[i] === 'r' ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!)))
      .join('  ')
      .trimEnd();
  return [line(headers), widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n');
}

function dotString(s: string): string {
  return '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

export function dfgToDot(dfg: Dfg, metric: 'frequency' | 'performance' = 'frequency'): string {
  const lines = ['digraph dfg {', '  rankdir=LR;', '  node [shape=box, style="rounded,filled", fillcolor="#f2f2f2", fontname="Helvetica"];'];
  lines.push('  "__start" [label="", shape=circle, width=0.3, fillcolor="#4caf50"];');
  lines.push('  "__end" [label="", shape=doublecircle, width=0.3, fillcolor="#e57373"];');
  const max = dfg.edges.reduce((m, e) => Math.max(m, e.count), 1);
  dfg.activities.forEach((name, code) => {
    if (dfg.activityCounts[code] === 0) return;
    lines.push(`  n${code} [label=${dotString(`${name}\n${formatCount(dfg.activityCounts[code]!)}`)}];`);
  });
  dfg.startCounts.forEach((n, code) => {
    if (n > 0) lines.push(`  "__start" -> n${code} [label=${dotString(formatCount(n))}, style=dashed];`);
  });
  dfg.endCounts.forEach((n, code) => {
    if (n > 0) lines.push(`  n${code} -> "__end" [label=${dotString(formatCount(n))}, style=dashed];`);
  });
  for (const e of dfg.edges) {
    const label = metric === 'performance' && e.duration ? formatDuration(e.duration.mean) : formatCount(e.count);
    const width = (1 + (4 * e.count) / max).toFixed(2);
    lines.push(`  n${e.source} -> n${e.target} [label=${dotString(label)}, penwidth=${width}];`);
  }
  lines.push('}');
  return lines.join('\n') + '\n';
}

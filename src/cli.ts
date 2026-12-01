#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LogStore } from './store/store.ts';
import { importLog } from './io/import.ts';
import { logNameFromPath, type CsvMapping } from './io/csv-import.ts';
import { exportLog } from './io/export.ts';
import { MODELS } from './gen/models.ts';
import { simulate } from './gen/simulate.ts';
import { formatTree } from './model/process-tree.ts';
import { summarize } from './analysis/stats.ts';
import { discoverVariants, variantLabels } from './analysis/variants.ts';
import { discoverDfg, simplifyDfg } from './analysis/dfg.ts';
import {
  filterActivities,
  filterCaseAttribute,
  filterCaseDuration,
  filterCaseSize,
  filterCasesWithActivities,
  filterEndActivities,
  filterLifecycle,
  filterStartActivities,
  filterTimeframe,
  filterTopActivities,
  filterVariants,
  type TimeframeMode,
} from './analysis/filters.ts';
import { dfgToDot, formatCount, formatDuration, formatPercent, table } from './format.ts';
import { parseIsoTimestamp } from './log/timestamp.ts';
import type { EventLog } from './log/eventlog.ts';

export type Writer = (text: string) => void;

const USAGE = `pravah - process mining toolkit

Usage:
  pravah import <file> [--name N] [--replace] [--case COL] [--activity COL] [--timestamp COL]
                [--start COL] [--resource COL] [--lifecycle COL] [--delimiter D]
                [--timestamp-format FMT] [--skip-invalid]
  pravah generate <model> --cases N [--seed S] [--noise P] [--out FILE] [--name N] [--replace]
  pravah models
  pravah logs
  pravah delete <name>
  pravah stats <name> [filters]
  pravah variants <name> [--top N] [filters]
  pravah dfg <name> [--format text|json|dot] [--metric frequency|performance]
                [--activities F] [--paths F] [--out FILE] [filters]
  pravah export <name> <file.csv|file.xes[.gz]> [filters]

Common options:
  --db FILE                 SQLite database (default: $PRAVAH_DB or ./pravah.db)

Filters:
  --from ISO --to ISO       time window; --timeframe-mode contained|intersecting|started|completed|trim
  --variants-top N          keep the N most frequent variants
  --variants-coverage F     keep the most frequent variants covering fraction F of cases
  --keep-activity A         keep only events of activity A (repeatable)
  --remove-activity A       drop events of activity A (repeatable)
  --with-activity A         keep cases containing A (repeatable, any)
  --without-activity A      drop cases containing A (repeatable)
  --starts-with A           keep cases starting with A (repeatable)
  --ends-with A             keep cases ending with A (repeatable)
  --min-duration D          e.g. 30m, 4h, 2d, 1w
  --max-duration D
  --min-events N --max-events N
  --case-attr KEY=V1,V2     keep cases whose attribute KEY is one of the values
  --keep-lifecycle T        keep events with lifecycle transition T (repeatable)
`;

const OPTIONS = {
  db: { type: 'string' },
  name: { type: 'string' },
  replace: { type: 'boolean' },
  case: { type: 'string' },
  activity: { type: 'string' },
  timestamp: { type: 'string' },
  start: { type: 'string' },
  resource: { type: 'string' },
  lifecycle: { type: 'string' },
  'keep-lifecycle': { type: 'string', multiple: true },
  delimiter: { type: 'string' },
  'timestamp-format': { type: 'string' },
  'skip-invalid': { type: 'boolean' },
  cases: { type: 'string' },
  seed: { type: 'string' },
  noise: { type: 'string' },
  out: { type: 'string' },
  top: { type: 'string' },
  format: { type: 'string' },
  metric: { type: 'string' },
  activities: { type: 'string' },
  paths: { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  'timeframe-mode': { type: 'string' },
  'variants-top': { type: 'string' },
  'variants-coverage': { type: 'string' },
  'keep-activity': { type: 'string', multiple: true },
  'remove-activity': { type: 'string', multiple: true },
  'with-activity': { type: 'string', multiple: true },
  'without-activity': { type: 'string', multiple: true },
  'starts-with': { type: 'string', multiple: true },
  'ends-with': { type: 'string', multiple: true },
  'min-duration': { type: 'string' },
  'max-duration': { type: 'string' },
  'min-events': { type: 'string' },
  'max-events': { type: 'string' },
  'case-attr': { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

type Values = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>['values'];

const UNIT_MS: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };

export function parseDuration(text: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/.exec(text.trim());
  if (!m) {
    if (text.trim() === '0') return 0;
    throw new Error(`invalid duration "${text}"; use e.g. 30m, 4h, 2d`);
  }
  return Number(m[1]) * UNIT_MS[m[2]!]!;
}

function number(text: string | undefined, label: string): number | undefined {
  if (text === undefined) return undefined;
  const v = Number(text);
  if (!Number.isFinite(v)) throw new Error(`invalid ${label} "${text}"`);
  return v;
}

function fraction(text: string | undefined, label: string): number | undefined {
  const v = number(text, label);
  if (v !== undefined && (v < 0 || v > 1)) throw new Error(`${label} must be between 0 and 1`);
  return v;
}

function timestamp(text: string, label: string): number {
  const t = parseIsoTimestamp(text);
  if (Number.isNaN(t)) throw new Error(`invalid ${label} timestamp "${text}"`);
  return t;
}

export function applyFilters(log: EventLog, v: Values): EventLog {
  let out = log;
  if (v['keep-lifecycle']) out = filterLifecycle(out, v['keep-lifecycle']);
  if (v.from !== undefined || v.to !== undefined) {
    const from = v.from !== undefined ? timestamp(v.from, '--from') : -Infinity;
    const to = v.to !== undefined ? timestamp(v.to, '--to') : Infinity;
    const mode = (v['timeframe-mode'] ?? 'contained') as TimeframeMode;
    if (!['contained', 'intersecting', 'started', 'completed', 'trim'].includes(mode)) throw new Error(`invalid --timeframe-mode ${mode}`);
    out = filterTimeframe(out, from, to, mode);
  }
  if (v['keep-activity']) out = filterActivities(out, v['keep-activity'], 'keep');
  if (v['remove-activity']) out = filterActivities(out, v['remove-activity'], 'remove');
  if (v['with-activity']) out = filterCasesWithActivities(out, v['with-activity'], 'any');
  if (v['without-activity']) out = filterCasesWithActivities(out, v['without-activity'], 'none');
  if (v['starts-with']) out = filterStartActivities(out, v['starts-with']);
  if (v['ends-with']) out = filterEndActivities(out, v['ends-with']);
  if (v['min-duration'] !== undefined || v['max-duration'] !== undefined) {
    out = filterCaseDuration(
      out,
      v['min-duration'] !== undefined ? parseDuration(v['min-duration']) : 0,
      v['max-duration'] !== undefined ? parseDuration(v['max-duration']) : Infinity,
    );
  }
  if (v['min-events'] !== undefined || v['max-events'] !== undefined) {
    out = filterCaseSize(out, number(v['min-events'], '--min-events') ?? 1, number(v['max-events'], '--max-events') ?? Infinity);
  }
  if (v['case-attr'] !== undefined) {
    const eq = v['case-attr'].indexOf('=');
    if (eq <= 0) throw new Error('--case-attr expects KEY=V1,V2');
    out = filterCaseAttribute(out, v['case-attr'].slice(0, eq), v['case-attr'].slice(eq + 1).split(','));
  }
  const top = number(v['variants-top'], '--variants-top');
  const coverage = fraction(v['variants-coverage'], '--variants-coverage');
  if (top !== undefined || coverage !== undefined) {
    out = filterVariants(out, {
      ...(top !== undefined ? { top } : {}),
      ...(coverage !== undefined ? { coverage } : {}),
    });
  }
  return out;
}

function date(ms: number): string {
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) : '-';
}

function renderStats(log: EventLog, write: Writer): void {
  const s = summarize(log);
  write(`Log: ${s.name}\n\n`);
  write(
    table(
      ['Metric', 'Value'],
      [
        ['Cases', formatCount(s.cases)],
        ['Events', formatCount(s.events)],
        ['Activities', formatCount(s.activities)],
        ['Variants', formatCount(s.variants)],
        ['Resources', formatCount(s.resources)],
        ['First event', date(s.firstEvent)],
        ['Last event', date(s.lastEvent)],
        ['Events per case (mean)', Number.isNaN(s.eventsPerCase.mean) ? '-' : s.eventsPerCase.mean.toFixed(2)],
        ['Events per case (min / max)', `${s.eventsPerCase.min} / ${s.eventsPerCase.max}`],
        ['Case duration (mean)', formatDuration(s.caseDuration.mean)],
        ['Case duration (median)', formatDuration(s.caseDuration.median)],
        ['Case duration (p90)', formatDuration(s.caseDuration.p90)],
        ['Case duration (max)', formatDuration(s.caseDuration.max)],
      ],
      ['l', 'r'],
    ) + '\n\n',
  );
  write(
    table(
      ['Activity', 'Events', 'Cases', '% of cases'],
      s.activityStats.map((a) => [a.activity, formatCount(a.events), formatCount(a.cases), formatPercent(a.cases, s.cases)]),
      ['l', 'r', 'r', 'r'],
    ) + '\n\n',
  );
  write(`Start activities: ${s.startActivities.map((x) => `${x.activity} (${formatCount(x.count)})`).join(', ')}\n`);
  write(`End activities:   ${s.endActivities.map((x) => `${x.activity} (${formatCount(x.count)})`).join(', ')}\n`);
  if (s.caseAttributes.length) write(`Case attributes:  ${s.caseAttributes.join(', ')}\n`);
  if (s.eventAttributes.length) write(`Event attributes: ${s.eventAttributes.join(', ')}\n`);
}

function renderVariants(log: EventLog, top: number, write: Writer): void {
  const { variants } = discoverVariants(log);
  const total = log.caseIds.length;
  let cumulative = 0;
  const rows = variants.slice(0, top).map((variant, i) => {
    cumulative += variant.count;
    let path = variantLabels(log, variant).join(' > ');
    if (path.length > 160) path = path.slice(0, 157) + '...';
    return [
      String(i + 1),
      formatCount(variant.count),
      formatPercent(variant.count, total),
      formatPercent(cumulative, total),
      String(variant.activities.length),
      formatDuration(variant.duration.median),
      path,
    ];
  });
  write(`${formatCount(variants.length)} variants over ${formatCount(total)} cases\n\n`);
  write(table(['#', 'Cases', '%', 'Cum %', 'Events', 'Median', 'Path'], rows, ['r', 'r', 'r', 'r', 'r', 'r', 'l']) + '\n');
}

function renderDfg(log: EventLog, v: Values, write: Writer): void {
  const activitiesFraction = fraction(v.activities, '--activities') ?? 1;
  const pathsFraction = fraction(v.paths, '--paths') ?? 1;
  const reduced = filterTopActivities(log, activitiesFraction);
  const dfg = simplifyDfg(discoverDfg(reduced, { performance: true }), pathsFraction);
  const format = v.format ?? 'text';
  const metric = (v.metric ?? 'frequency') as 'frequency' | 'performance';
  if (metric !== 'frequency' && metric !== 'performance') throw new Error(`invalid --metric ${metric}`);
  let text: string;
  if (format === 'dot') {
    text = dfgToDot(dfg, metric);
  } else if (format === 'json') {
    text =
      JSON.stringify(
        {
          cases: dfg.cases,
          activities: dfg.activities
            .map((name, code) => ({ name, count: dfg.activityCounts[code]!, start: dfg.startCounts[code]!, end: dfg.endCounts[code]! }))
            .filter((x) => x.count > 0),
          edges: dfg.edges.map((e) => ({
            source: dfg.activities[e.source],
            target: dfg.activities[e.target],
            count: e.count,
            duration: e.duration,
          })),
        },
        null,
        2,
      ) + '\n';
  } else if (format === 'text') {
    const rows = dfg.edges.map((e) => [
      dfg.activities[e.source]!,
      dfg.activities[e.target]!,
      formatCount(e.count),
      formatDuration(e.duration?.mean ?? NaN),
      formatDuration(e.duration?.median ?? NaN),
      formatDuration(e.duration?.max ?? NaN),
    ]);
    const ordered =
      metric === 'performance'
        ? dfg.edges
            .map((e, i) => ({ mean: e.duration?.mean ?? -Infinity, row: rows[i]! }))
            .sort((x, y) => y.mean - x.mean)
            .map((x) => x.row)
        : rows;
    text =
      `${formatCount(dfg.edges.length)} directly-follows relations over ${formatCount(dfg.cases)} cases\n\n` +
      table(['From', 'To', 'Count', 'Mean', 'Median', 'Max'], ordered, ['l', 'l', 'r', 'r', 'r', 'r']) +
      '\n';
  } else {
    throw new Error(`invalid --format ${format}`);
  }
  if (v.out) {
    writeFileSync(v.out, text);
    write(`wrote ${v.out}\n`);
  } else {
    write(text);
  }
}

export async function run(argv: string[], write: Writer = (t) => process.stdout.write(t)): Promise<number> {
  const { values: v, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  const [command, ...rest] = positionals;
  if (!command || v.help) {
    write(USAGE);
    return command || v.help ? 0 : 1;
  }
  const dbPath = v.db ?? process.env.PRAVAH_DB ?? 'pravah.db';
  const withStore = <T>(fn: (store: LogStore) => T): T => {
    const store = new LogStore(dbPath);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };
  const loadFiltered = (name: string | undefined): EventLog => {
    if (!name) throw new Error(`${command} needs a log name; see "pravah logs"`);
    return applyFilters(withStore((s) => s.load(name)), v);
  };

  switch (command) {
    case 'import': {
      const file = rest[0];
      if (!file) throw new Error('import needs a file');
      const mapping: Partial<CsvMapping> = {
        ...(v.case !== undefined ? { caseId: v.case } : {}),
        ...(v.activity !== undefined ? { activity: v.activity } : {}),
        ...(v.timestamp !== undefined ? { timestamp: v.timestamp } : {}),
        ...(v.start !== undefined ? { startTimestamp: v.start } : {}),
        ...(v.resource !== undefined ? { resource: v.resource } : {}),
        ...(v.lifecycle !== undefined ? { lifecycle: v.lifecycle } : {}),
      };
      const started = performance.now();
      const result = await importLog(file, {
        name: v.name ?? logNameFromPath(file),
        mapping,
        ...(v.delimiter !== undefined ? { delimiter: v.delimiter === '\\t' ? '\t' : v.delimiter } : {}),
        ...(v['timestamp-format'] !== undefined ? { timestampFormat: v['timestamp-format'] } : {}),
        skipInvalid: v['skip-invalid'] ?? false,
      });
      const parsedMs = performance.now() - started;
      withStore((s) => s.save(result.log, { source: resolve(file), replace: v.replace ?? false }));
      const totalMs = performance.now() - started;
      write(
        `imported "${result.log.name}": ${formatCount(result.log.caseIds.length)} cases, ${formatCount(result.log.activity.length)} events, ` +
          `${formatCount(result.log.activities.length)} activities in ${(totalMs / 1000).toFixed(2)}s (parse ${(parsedMs / 1000).toFixed(2)}s)\n`,
      );
      if (result.skipped > 0) write(`skipped ${formatCount(result.skipped)} invalid record(s)\n`);
      for (const w of result.warnings) write(`warning: ${w}\n`);
      return 0;
    }
    case 'generate': {
      const modelName = rest[0];
      const model = modelName ? MODELS[modelName] : undefined;
      if (!model) throw new Error(`unknown model "${modelName ?? ''}"; available: ${Object.keys(MODELS).join(', ')}`);
      const cases = number(v.cases, '--cases') ?? 1000;
      const log = simulate(model, {
        cases,
        seed: number(v.seed, '--seed') ?? 1,
        noise: fraction(v.noise, '--noise') ?? 0,
        name: v.name ?? model.name,
      });
      if (v.out) {
        await exportLog(log, v.out);
        write(`wrote ${v.out}: ${formatCount(log.caseIds.length)} cases, ${formatCount(log.activity.length)} events\n`);
      } else {
        withStore((s) => s.save(log, { source: `generated:${model.name}`, replace: v.replace ?? false }));
        write(`stored "${log.name}": ${formatCount(log.caseIds.length)} cases, ${formatCount(log.activity.length)} events\n`);
      }
      return 0;
    }
    case 'models': {
      for (const [name, model] of Object.entries(MODELS)) write(`${name}\n  ${formatTree(model.tree)}\n`);
      return 0;
    }
    case 'logs': {
      const logs = withStore((s) => s.list());
      if (logs.length === 0) {
        write(`no logs in ${dbPath}\n`);
        return 0;
      }
      write(
        table(
          ['Name', 'Cases', 'Events', 'Activities', 'Imported', 'Source'],
          logs.map((l) => [l.name, formatCount(l.cases), formatCount(l.events), formatCount(l.activities), l.importedAt.slice(0, 19), l.source ?? '']),
          ['l', 'r', 'r', 'r', 'l', 'l'],
        ) + '\n',
      );
      return 0;
    }
    case 'delete': {
      const name = rest[0];
      if (!name) throw new Error('delete needs a log name');
      const removed = withStore((s) => s.delete(name));
      write(removed ? `deleted "${name}"\n` : `no log named "${name}"\n`);
      return removed ? 0 : 1;
    }
    case 'stats':
      renderStats(loadFiltered(rest[0]), write);
      return 0;
    case 'variants':
      renderVariants(loadFiltered(rest[0]), number(v.top, '--top') ?? 10, write);
      return 0;
    case 'dfg':
      renderDfg(loadFiltered(rest[0]), v, write);
      return 0;
    case 'export': {
      const file = rest[1];
      if (!file) throw new Error('export needs a log name and an output file');
      const log = loadFiltered(rest[0]);
      await exportLog(log, file);
      write(`wrote ${file}: ${formatCount(log.caseIds.length)} cases, ${formatCount(log.activity.length)} events\n`);
      return 0;
    }
    default:
      throw new Error(`unknown command "${command}"\n\n${USAGE}`);
  }
}

const invokedDirectly = process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (invokedDirectly) {
  run(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    },
  );
}

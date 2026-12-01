# Pravah

Pravah (प्रवाह, "flow") is a process mining platform. It reads event logs exported from business systems (orders, approvals, tickets) and reconstructs how work actually flows: which paths cases take, how often, and how long each step waits.

Status: ingestion, storage, synthetic logs, directly-follows graphs, variants, statistics and filters are done. Discovery algorithms (Alpha and Inductive miners), conformance checking, bottleneck analysis and a web UI are next.

## Requirements

- Node.js 22.18 or newer (runs TypeScript natively; uses the built-in `node:sqlite`)
- No runtime dependencies. `typescript` and `@types/node` are dev-only.

```sh
npm install
npm run check      # typecheck + tests
```

## Quick start

```sh
# generate a synthetic order-to-cash log (seeded, reproducible) and store it
node src/cli.ts generate order-to-cash --cases 10000 --noise 0.05

# or import your own log (CSV, TSV or XES, optionally .gz)
node src/cli.ts import exports/orders.csv --name orders

node src/cli.ts logs
node src/cli.ts stats order-to-cash
node src/cli.ts variants order-to-cash --top 10
node src/cli.ts dfg order-to-cash --metric performance
node src/cli.ts dfg order-to-cash --format dot --paths 0.3 --out o2c.dot   # render with Graphviz
```

Logs are stored in `./pravah.db` by default; override with `--db FILE` or `PRAVAH_DB`.

## Importing logs

**CSV.** The delimiter (`,` `;` tab `|`) and the core columns are detected from the header. Recognised names include `case:concept:name` / `Case ID`, `concept:name` / `Activity`, `time:timestamp` / `Timestamp` / `Complete Timestamp`, `Start Timestamp`, `org:resource` / `Resource`, and `lifecycle:transition`. Override any of them with `--case`, `--activity`, `--timestamp`, `--start`, `--resource` and `--lifecycle`. Columns prefixed `case:` become case attributes; all other columns become event attributes, typed as numbers or booleans when every value parses.

**Timestamps.** ISO 8601 is the default, with or without a time zone offset. Timestamps without an offset are read as UTC. Other layouts use `--timestamp-format`, for example `DD/MM/YYYY HH:mm:ss`, or `epoch-ms` / `epoch-s`. Rows that are invalid stop the import with their record number, unless you pass `--skip-invalid`.

**XES.** XES files follow the IEEE 1849 standard and are streamed. The importer ignores `<global>` defaults and nested list/container values, and keeps typed trace and event attributes. Traces with duplicate names are kept as separate cases and renamed `name#2`, and so on.

Events within a case are ordered by timestamp. Events with equal timestamps keep their order in the file.

## Commands

| Command | Purpose |
|---|---|
| `import <file>` | Stream a CSV/XES file into the store |
| `generate <model>` | Simulate a log from a built-in process model (`models` lists them) |
| `logs`, `delete <name>` | Manage stored logs |
| `stats <name>` | Cases, events, variants, case durations, activity frequencies, start/end activities |
| `variants <name>` | Variants ranked by frequency, with coverage and median duration |
| `dfg <name>` | Directly-follows graph as a table, JSON or Graphviz DOT; `--activities` and `--paths` (0–1) simplify it |
| `export <name> <file>` | Write a (filtered) log as CSV or XES |

All analysis commands accept filters: time window (`--from/--to` with five modes), variant top-N or coverage, activity keep/remove, cases with or without activities, start and end activities, case duration (`--min-duration 2d`), case size, case attribute values and lifecycle transitions. Run `node src/cli.ts --help` for the full list.

## Design

An event log is held in columns. Activities, resources and string attributes are interned into dictionaries and stored as integer codes in typed arrays. Events are grouped by case through an offsets array, as in a CSR matrix, so a case's events sit next to each other in memory. Every analysis is a linear scan over these arrays. The SQLite store keeps each column as one BLOB, so saving and loading a log is a bulk copy.

```
src/
  log/        columnar EventLog, LogBuilder, timestamp parsing
  io/         streaming CSV parser, XML tokenizer, CSV/XES import and export
  store/      SQLite persistence (node:sqlite)
  gen/        seeded simulator and built-in models
  model/      process trees
  analysis/   DFG, variants, statistics, filters
  cli.ts
```

## Performance

Measured with `npm run bench -- --cases 1000000` on the order-to-cash model (7.8M events), Node 24, one thread:

| Step | Throughput |
|---|---|
| CSV import | ~750k events/s |
| XES import | ~240k events/s |
| SQLite save / load | ~5.5M / ~6.9M events/s |
| Directly-follows graph (frequency) | ~180M events/s |
| Directly-follows graph (with performance) | ~7.8M events/s |
| Variants | ~16M events/s |

Heap usage at 7.8M events is about 155 MB.

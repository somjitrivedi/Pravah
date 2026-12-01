import { Rng } from './rng.ts';
import { LogBuilder } from '../log/builder.ts';
import type { EventLog } from '../log/eventlog.ts';
import { treeActivities, type ProcessTree } from '../model/process-tree.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export interface ActivityProfile {
  meanDuration?: number;
  meanWait?: number;
  resources?: string[];
}

export interface CaseAttributeSpec {
  key: string;
  values: Array<string | number>;
  weights?: number[];
}

export interface SimulationModel {
  name: string;
  tree: ProcessTree;
  activities?: Record<string, ActivityProfile>;
  caseAttributes?: CaseAttributeSpec[];
}

export interface SimulationOptions {
  cases: number;
  seed?: number;
  start?: number;
  meanInterarrival?: number;
  meanDuration?: number;
  meanWait?: number;
  loopRepeat?: number;
  noise?: number;
  recordStart?: boolean;
  name?: string;
  casePrefix?: string;
}

interface SimEvent {
  label: string;
  start: number;
  end: number;
  resource: string;
}

const DEFAULT_RESOURCES = Array.from({ length: 12 }, (_, i) => `R${String(i + 1).padStart(2, '0')}`);
const MAX_LOOP_ITERATIONS = 50;

class Simulator {
  private readonly rng: Rng;
  private readonly model: SimulationModel;
  private readonly options: SimulationOptions;

  constructor(model: SimulationModel, options: SimulationOptions) {
    this.model = model;
    this.options = options;
    this.rng = new Rng(options.seed ?? 1);
  }

  private profile(label: string): Required<ActivityProfile> {
    const p = this.model.activities?.[label] ?? {};
    return {
      meanDuration: p.meanDuration ?? this.options.meanDuration ?? 20 * MINUTE,
      meanWait: p.meanWait ?? this.options.meanWait ?? HOUR,
      resources: p.resources ?? DEFAULT_RESOURCES,
    };
  }

  walk(node: ProcessTree, ready: number, out: SimEvent[]): number {
    switch (node.type) {
      case 'tau':
        return ready;
      case 'activity': {
        const p = this.profile(node.label);
        const start = Math.round(ready + this.rng.exponential(p.meanWait));
        const end = Math.max(start + 1, Math.round(start + this.rng.exponential(p.meanDuration)));
        out.push({ label: node.label, start, end, resource: this.rng.pick(p.resources) });
        return end;
      }
      case 'seq': {
        let t = ready;
        for (const child of node.children) t = this.walk(child, t, out);
        return t;
      }
      case 'xor': {
        const k = node.weights ? this.rng.weighted(node.weights) : this.rng.int(node.children.length);
        return this.walk(node.children[k]!, ready, out);
      }
      case 'and': {
        let end = ready;
        for (const child of node.children) end = Math.max(end, this.walk(child, ready, out));
        return end;
      }
      case 'loop': {
        const [body, ...redo] = node.children;
        const repeat = node.repeat ?? this.options.loopRepeat ?? 0.3;
        let t = this.walk(body!, ready, out);
        for (let i = 0; i < MAX_LOOP_ITERATIONS && redo.length > 0 && this.rng.next() < repeat; i++) {
          t = this.walk(this.rng.pick(redo), t, out);
          t = this.walk(body!, t, out);
        }
        return t;
      }
    }
  }

  private injectNoise(events: SimEvent[], labels: string[]): void {
    const kind = this.rng.int(3);
    if (kind === 0 && events.length > 1) {
      events.splice(this.rng.int(events.length), 1);
    } else if (kind === 1 && events.length > 1) {
      const i = this.rng.int(events.length - 1);
      const a = events[i]!;
      const b = events[i + 1]!;
      [a.label, b.label] = [b.label, a.label];
    } else {
      const i = this.rng.int(events.length);
      const base = events[i]!;
      const end = base.end + 1 + this.rng.int(10 * MINUTE);
      events.splice(i + 1, 0, { label: this.rng.pick(labels), start: base.end, end, resource: base.resource });
    }
  }

  run(): EventLog {
    const o = this.options;
    const builder = new LogBuilder(o.name ?? this.model.name);
    const labels = [...treeActivities(this.model.tree)];
    const prefix = o.casePrefix ?? 'case-';
    const width = Math.max(6, String(o.cases).length);
    let arrival = o.start ?? Date.UTC(2026, 0, 1);
    const recordStart = o.recordStart ?? true;
    for (let c = 0; c < o.cases; c++) {
      arrival += Math.round(this.rng.exponential(o.meanInterarrival ?? 30 * MINUTE));
      const events: SimEvent[] = [];
      this.walk(this.model.tree, arrival, events);
      events.sort((a, b) => a.end - b.end);
      if (o.noise && events.length > 0 && this.rng.next() < o.noise) this.injectNoise(events, labels);
      if (events.length === 0) continue;
      const caseId = prefix + String(c + 1).padStart(width, '0');
      for (const e of events) {
        builder.addEvent({
          caseId,
          activity: e.label,
          timestamp: e.end,
          ...(recordStart ? { startTimestamp: e.start } : {}),
          resource: e.resource,
        });
      }
      for (const spec of this.model.caseAttributes ?? []) {
        const k = spec.weights ? this.rng.weighted(spec.weights) : this.rng.int(spec.values.length);
        builder.setCaseAttribute(caseId, spec.key, spec.values[k]!);
      }
    }
    return builder.build();
  }
}

export function simulate(model: SimulationModel, options: SimulationOptions): EventLog {
  return new Simulator(model, options).run();
}

export const TIME = { MINUTE, HOUR, DAY: 24 * HOUR };

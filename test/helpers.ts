import { LogBuilder } from '../src/log/builder.ts';
import type { EventLog } from '../src/log/eventlog.ts';

export const H = 3_600_000;

export function logFromTraces(traces: Array<Array<[string, number]>>, name = 'test'): EventLog {
  const b = new LogBuilder(name);
  traces.forEach((t, c) => t.forEach(([activity, hours]) => b.addEvent({ caseId: `c${c + 1}`, activity, timestamp: hours * H })));
  return b.build();
}

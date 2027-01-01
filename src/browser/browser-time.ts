import type { Stamped } from '../core/events.js';
import { isObject } from '../core/schema.js';

type Span = { readonly start: number; readonly end: number };
type PageTime = Extract<Stamped, { type: 'browser.actionTime' }>;
type ModelTime = Extract<Stamped, { type: 'worker.modelTime' }>;
export type BrowserTime = {
  readonly calls: number; readonly pageMs: number; readonly permissionMs: number;
  readonly handoffMs: number | null; readonly handoffCalls: number;
  readonly reportedApiMs: number | null; readonly responseItemsMs: number | null;
};

const browserTool = (name: string, input: unknown): boolean => {
  if (name === 'browser' || /(?:__|:|\/)briefy(?:__|[:/])browser$/u.test(name)) return true;
  if (!['Bash', 'command', 'shell', 'exec_command', 'functions.exec_command'].includes(name)) return false;
  const command = isObject(input) ? input['command'] ?? input['cmd'] : input;
  return typeof command === 'string' && /\bbriefy['"]?\s+browser\s+act\b/u.test(command) && !command.includes('--stdio');
};

const startOf = (page: PageTime | undefined): number => page?.startedAt ?? Infinity;
const inside = (page: PageTime | undefined, next: PageTime | undefined, call: Span): page is PageTime =>
  page !== undefined && page.startedAt <= page.endedAt && page.endedAt <= call.end && startOf(next) > call.end;

/** Measure only calls that bracket exactly one service action, with no overlapping browser calls. */
const handoffs = (calls: Span[], pages: readonly PageTime[]): { readonly ms: number | null; readonly matched: number } => {
  const actions = [...pages].sort((a, b) => a.startedAt - b.startedAt);
  calls.sort((a, b) => a.start - b.start);
  let index = 0, matched = 0, ms = 0, priorEnd = -Infinity;
  for (const [position, call] of calls.entries()) {
    const overlap = priorEnd > call.start || (calls[position + 1]?.start ?? Infinity) < call.end;
    priorEnd = Math.max(priorEnd, call.end);
    if (overlap) continue;
    while (startOf(actions[index]) < call.start) index++;
    const page = actions[index];
    if (!inside(page, actions[index + 1], call)) continue;
    matched++;
    ms += page.startedAt - call.start + call.end - page.endedAt;
    index++;
  }
  return { matched, ms: matched ? ms : null };
};

const modelSpans = (samples: readonly ModelTime[]): number | null => {
  const spans = samples.flatMap((sample) => sample.source === 'response-item' && sample.startedAt !== undefined ? [{ start: sample.startedAt, end: sample.startedAt + sample.ms }] : []);
  if (!spans.length) return null;
  let previous = -Infinity, elapsed = 0;
  for (const { start, end } of spans.sort((a, b) => a.start - b.start)) {
    elapsed += Math.max(0, end - Math.max(previous, start));
    previous = Math.max(previous, end);
  }
  return elapsed;
};

const toolCalls = (events: readonly Stamped[]): Span[] => {
  const starts = new Map<string, number>();
  const calls: Span[] = [];
  for (const e of events) {
    if (e.type !== 'worker.tool' && e.type !== 'worker.result') continue;
    if (!e.id) continue;
    const key = JSON.stringify([e.workerId, e.id]);
    if (e.type === 'worker.tool') {
      if (browserTool(e.name, e.input)) starts.set(key, e.at);
    } else {
      const start = starts.get(key);
      if (start !== undefined && start <= e.at) calls.push({ start, end: e.at });
      starts.delete(key);
    }
  }
  return calls;
};

export const browserTime = (events: readonly Stamped[]): { readonly browser?: BrowserTime } => {
  const pages = events.filter((e): e is PageTime => e.type === 'browser.actionTime');
  if (!pages.length) return {};
  const samples = events.filter((e): e is ModelTime => e.type === 'worker.modelTime');
  const model = [...new Map(samples.map((e) => [JSON.stringify([e.workerId, e.source, e.sampleId]), e])).values()];
  const api = model.filter((s) => s.source === 'api');
  const transport = handoffs(toolCalls(events), pages);
  return { browser: {
    calls: pages.length, pageMs: pages.reduce((n, e) => n + e.pageMs, 0), permissionMs: pages.reduce((n, e) => n + e.permissionMs, 0),
    handoffMs: transport.ms, handoffCalls: transport.matched,
    reportedApiMs: api.length ? api.reduce((n, s) => n + s.ms, 0) : null, responseItemsMs: modelSpans(model),
  } };
};

// Structured report and checkpoint deliveries keep their identity; narration is never searched for summary substrings.
import { fields, parsed } from '../../core/json.js';
import { parseWorkerOutput, type Checkpoint, type Report, type WorkerOutput } from '../../workers/report.js';
import type { Seen, Watched } from './live-worker.js';
import type { TaskNode } from '../tree.js';
import { handedPlan } from '../../core/worker-plan.js';

const reportSubject = (report: Report): string => `Report\n${report.summary}`;
export const opensObject = (text: string): boolean => /^\s*\{\s*(?:"|$)/u.test(text);

export const reportReady = (task: TaskNode | undefined): task is TaskNode =>
  task !== undefined && task.state !== 'running' && task.state !== 'queued';

const EMPTY: readonly Seen[] = [];
const canonical = new WeakMap<readonly Seen[], { readonly task: TaskNode; readonly seen: readonly Seen[] }>();

/** The saved body and the stream use the same worker identity and report parser. */
export const canonicalNote = (task: TaskNode, raw: unknown): ReturnType<typeof reportNote> =>
  reportNote({ taskId: task.taskId, workerId: task.workers.at(-1) ?? '', at: task.endedAt ?? task.startedAt }, raw);

/** Streamed and canonical deliveries share one row per worker and its original timestamp: a report's fields merge,
 *  and a checkpoint said again (as a tool call and as text) is the same checkpoint. */
export const withDelivery = (calls: readonly Seen[], note: Seen & { readonly id: string }): readonly Seen[] => {
  const old = calls.findIndex((s) => s.verb === '' && s.id === note.id);
  if (old < 0) return [...calls, note];
  return calls.map((s, i) => {
    if (i !== old) return s;
    if (note.report === undefined) return { ...note, at: s.at };
    const report = mergedReport(s.report, note.report);
    return { ...note, at: s.at, report, subject: reportSubject(report) };
  });
};

/** Canonical data replaces only this worker's structured closing entry; prose and earlier runs stay intact. */
export const reportSeen = (calls: readonly Seen[] | undefined, task: TaskNode | undefined): readonly Seen[] => {
  const seen = calls ?? EMPTY;
  if (!reportReady(task) || !task.report) return seen;
  const held = canonical.get(seen);
  if (held?.task === task) return held.seen;
  const note = canonicalNote(task, task.report);
  if (note?.report === undefined || note.id === undefined) return seen;
  const result = withDelivery(seen, { ...note, id: note.id });
  canonical.set(seen, { task, seen: result });
  return result;
};

/** A summary-only echo's schema defaults cannot erase fields delivered earlier. */
const mergedReport = (before: Report | undefined, after: Report): Report => {
  const incoming = fields(after);
  const retained = Object.fromEntries(Object.entries(before ?? {}).filter(([key]) => {
    const value = incoming[key];
    return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
  }));
  const changes = new Map(before?.changes.map((change) => [change.path, change]));
  for (const change of after.changes) {
    const old = changes.get(change.path);
    changes.set(change.path, { ...old, ...change, added: change.added ?? old?.added, removed: change.removed ?? old?.removed });
  }
  return { ...before, ...after, ...retained, changes: [...changes.values()], decisions: [...new Set([...(before?.decisions ?? []), ...after.decisions])] };
};

type From = { readonly taskId: string; readonly workerId: string; readonly at: number };
type Note = (Seen & { readonly taskId: string }) | null;

/** The existing report schema owns validation, including adapters that omit the report's kind. Undefined for words
 *  that open no object; null for a closed object that is neither a report nor a checkpoint. */
const outputOf = (input: unknown): WorkerOutput | null | undefined => {
  if (input === null || (typeof input === 'string' && !opensObject(input))) return undefined;
  return parseWorkerOutput({ kind: 'report', ...fields(typeof input === 'string' ? parsed(input) : input) });
};

const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** A leg's hand-over in its own words, on one line (S265): the goal it was after and the step it hands on — the first
 *  of what remains, or its hypothesis where it lists nothing. */
const checkpointSubject = (cp: Checkpoint): string => {
  const next = oneLine(cp.remaining[0] ?? cp.hypothesis);
  return ['Checkpoint', oneLine(cp.goal), next === '' ? '' : `next: ${next}`].filter((part) => part !== '').join(' · ');
};

/** A structured delivery as its row, in the notes' ink: the closing report, the leg's checkpoint — each one row per
 *  worker by its id (`withDelivery`) — or, for a closed object that is neither, the error. */
const deliveredOf = (e: From, output: WorkerOutput | null | undefined): Note => {
  if (output === undefined) return null;
  const base = { taskId: e.taskId, at: e.at, verb: '', fact: { kind: 'none' } as const, ink: 't2' as const };
  if (output === null) return { ...base, subject: 'Report could not be read.' };
  return output.kind === 'report' ? { ...base, id: `report:${e.workerId}`, report: output, subject: reportSubject(output) } : { ...base, id: `checkpoint:${e.workerId}`, subject: checkpointSubject(output), handover: { done: oneLine(output.done.at(-1) ?? ''), next: oneLine(output.remaining[0] ?? output.hypothesis), items: handedPlan(output.done.map(oneLine), output.remaining.map(oneLine)) } };
};

/** What a worker delivered, parsed once: its report, its checkpoint, or the report that could not be read. */
export const deliveryNote = (e: From, input: unknown): Note => deliveredOf(e, outputOf(input));

/** A closing report's row. A checkpoint is no report, and no failed one either. */
export const reportNote = (e: From, input: unknown): Note => {
  const output = outputOf(input);
  return output?.kind === 'checkpoint' ? null : deliveredOf(e, output);
};

/** Braces inside JSON strings do not close an object; a closed invalid object must release the next note. */
const closedObject = (raw: string): boolean => {
  let depth = 0;
  for (const [token] of raw.matchAll(/"(?:\\[\s\S]|[^"\\])*"?|[{}]/gu)) {
    if (token === '{') depth += 1;
    if (token === '}') {
      depth -= 1;
      if (depth === 0) return true;
    }
  }
  return false;
};

const buffered = (watched: Watched, e: { readonly workerId: string; readonly taskId: string; readonly at: number }, raw: string): Watched => {
  const reportChunks = Object.fromEntries(Object.entries(watched.reportChunks ?? {}).filter(([id]) => id !== e.workerId));
  const at = watched.reportChunks?.[e.workerId]?.at ?? e.at;
  if (raw !== '') reportChunks[e.workerId] = { taskId: e.taskId, at, text: raw };
  return { ...watched, reportChunks };
};

/** Keep raw stream bytes until the report parser can read an entire object, or the run ends. */
export const reportChunk = (watched: Watched, e: { readonly taskId: string; readonly at: number; readonly workerId: string; readonly text: string }): { readonly watched: Watched; readonly input: unknown } => {
  const held = watched.reportChunks?.[e.workerId]?.text ?? '';
  if (held === '' && !opensObject(e.text)) return { watched, input: e.text };
  const raw = held + e.text;
  const value = parsed(raw);
  const pending = value === null && !closedObject(raw);
  return { watched: buffered(watched, e, pending ? raw : ''), input: pending ? null : value ?? raw };
};

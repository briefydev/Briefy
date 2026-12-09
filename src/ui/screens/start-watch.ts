// What a client keeps of a task's start (S205): when each step of the wait between filing and the worker's first
// call began, and what each one said. The pane drew `nothing yet` for that wait — 24 s on average — while every
// fact below had already crossed the wire. The start card (`start-card.ts`) is drawn from this and nothing else
// the daemon would have to send again.
import type { Stamped } from '../../core/events.js';
import { QUEUED } from '../../core/limits.js';
import { afterOf, SPEC_ROW, specPhaseOf, STARTING_ROW, stepSaidOf, type SpecPhase } from '../../core/words.js';
import { WARMING } from '../../workers/pool.js';

/** One task's start, each step by the `at` of the event that began it. Absent, that step has not been seen. */
export type Start = {
  readonly filed?: number;
  /** The plan's files (`task.created`), drawn in the diff pane until the first change. */
  readonly files?: readonly string[];
  readonly queued?: number;
  /** What the queued row last said holds it, after `queued · ` — its rank and why. */
  readonly why?: string;
  /** Its slot was taken (`gate.ts`): the queue's step is over. */
  readonly slot?: number;
  readonly spec?: number;
  /** When each part of the spec began. */
  readonly phases?: Readonly<Partial<Record<SpecPhase, number>>>;
  readonly worker?: number;
  /** What the worker's step says of itself while it waits — a check of a CLI version new here — drawn under it. */
  readonly workerSaid?: string;
  readonly compiled?: number;
  /** The brief as compiled, its spec in it: the card's acceptance lines. */
  readonly brief?: string;
  readonly started?: number;
  /** The commit its branch forked from. */
  readonly base?: string;
};

export type Starts = Readonly<Record<string, Start>>;

/** The queued row's words, as the step says them: its why, with the `queued · ` every such row opens with dropped. */
const queuedWhy = (line: string): string | null => (line.startsWith(QUEUED) ? line.slice(QUEUED.length) : afterOf(line).length > 0 ? line : null);

/** A spec row's facts: the step's first moment, and each part from the moment it was first said. */
const specced = (s: Start, line: string, at: number): Start => {
  const phase = specPhaseOf(line);
  if (phase === '') return { ...s, spec: s.spec ?? at };
  return { ...s, spec: s.spec ?? at, phases: { ...s.phases, [phase]: s.phases?.[phase] ?? at } };
};

/** What a row's line says of the start, each step kept at the first moment it was said. */
const said = (s: Start, line: string, at: number): Start | null => {
  const why = queuedWhy(line);
  if (why !== null) return { ...s, queued: s.queued ?? at, why };
  if (line === STARTING_ROW) return { ...s, slot: s.slot ?? at };
  if (line.startsWith(SPEC_ROW)) return specced(s, line, at);
  if (line === WARMING) return { ...s, worker: s.worker ?? at };
  // Any other step of the start is the worker's being made, and says what it waits on after its step.
  const waits = stepSaidOf(line);
  return waits === '' ? null : { ...s, worker: s.worker ?? at, workerSaid: waits };
};

const next = (s: Start, e: Stamped): Start | null => {
  if (e.type === 'task.created') return { ...s, filed: e.at, ...(e.files === undefined ? {} : { files: e.files }) };
  if (e.type === 'task.alert') return e.kind === 'no-start' ? said(s, e.detail, e.at) : null;
  if (e.type === 'task.compiled') return { ...s, compiled: e.at, ...(e.brief === undefined ? {} : { brief: e.brief }) };
  if (e.type === 'task.started') return { ...s, started: e.at, ...(e.base === undefined ? {} : { base: e.base }) };
  return null;
};

/** The starts with `e` folded in: the same object where `e` says nothing of a start, so a frame memoised on it holds. */
export const startsOf = (starts: Starts, e: Stamped): Starts => {
  if (!('taskId' in e) || typeof e.taskId !== 'string') return starts;
  const s = next(starts[e.taskId] ?? {}, e);
  return s === null ? starts : { ...starts, [e.taskId]: s };
};

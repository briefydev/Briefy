// **The quick review starts while the checks run** (the owner's go, 2026-12-04). On the 4 Dec race the checks, the
// supervisor's call on a red one and the review ran one after another, after a worker that now works as fast as the
// plain CLI: task h-9bd19d7c spent 19 s checking, 14 s on the supervisor and 37 s on the review after 111 s of work.
// A change that will get one call has it asked the moment its checks begin (`review.ts startEarly`); the task's end
// takes that answer only where the question it would ask now is the same, word for word (`callKey`), and the answer
// came back. Anything else — a red check sent back, a new commit, a review the end no longer wants — stops it: its wait
// is aborted and its reviewer job, where one was filed, is stopped as `/kill` stops a task. The verdict is pinned only
// at the end, and a job cut by a restart is ended at boot and never published (`job-request.ts unfinishedWork`).
import { err, type Result } from '../core/result.js';
import { STOPPED_BY_BRIEFY } from '../core/words.js';
import { callKey, reviewInOneCall, type CallInput, type Called } from './review-call.js';

/** What a start is handed: whether it is still the one wanted, the signal that stops its wait, and where it says the
 *  reviewer job it filed, so a stop can reach that job too. */
type Asking = { readonly live: () => boolean; readonly stopped: AbortSignal; readonly filed: (reviewerId: string) => void };
type Entry = { started: Promise<{ readonly key: string; readonly called: Promise<Result<Called, string>> } | null>; readonly stop: AbortController; reviewer: string | undefined };
type EarlyReview = {
  /** Ask now, from the question `prepare` builds; null builds none. A later start for the same task stops this one. */
  readonly start: (taskId: string, prepare: (at: Asking) => Promise<CallInput | null>) => void;
  /** The early answer where it asked this very question and got one, else the call made now and the early one stopped. */
  readonly answer: (taskId: string, input: CallInput | undefined, unread: string) => Promise<Result<Called, string>>;
  /** Not wanted: stopped, its job too. */
  readonly drop: (taskId: string) => void;
  /** An early ask stands for this task and asked something: the end waits on it, and says so (`review.ts oneCall`). */
  readonly waits: (taskId: string) => Promise<boolean>;
};
/** What a stopped reviewer job says it was stopped by: Briefy, never you (`tasks.ts kill`, `words.ts stopWords`). */
const UNUSED = `${STOPPED_BY_BRIEFY}: its early review no longer wanted`;
type Deps = { readonly call?: (i: CallInput) => Promise<Result<Called, string>>; /** Stops a filed reviewer job (`tasks.ts kill`). */ readonly kill?: (reviewerId: string, door: string) => unknown };

const thrown = (e: unknown): Result<never, string> => err(e instanceof Error ? e.message : String(e));

export const createEarlyReview = ({ call = reviewInOneCall, kill }: Deps = {}): EarlyReview => {
  const early = new Map<string, Entry>();
  const stop = (e: Entry | undefined): void => { if (e === undefined) return; e.stop.abort(); if (e.reviewer !== undefined) kill?.(e.reviewer, UNUSED); };
  const take = (taskId: string): Entry | undefined => { const e = early.get(taskId); early.delete(taskId); return e; };
  return {
    start: (taskId, prepare) => {
      stop(take(taskId));
      const entry: Entry = { started: Promise.resolve(null), stop: new AbortController(), reviewer: undefined };
      early.set(taskId, entry);
      const at: Asking = { live: () => early.get(taskId) === entry, stopped: entry.stop.signal, filed: (id) => { entry.reviewer = id; if (entry.stop.signal.aborted) kill?.(id, UNUSED); } };
      entry.started = prepare(at).then((input) => (input === null ? null : { key: callKey(input), called: call(input).catch(thrown) })).catch(() => null);
    },
    answer: async (taskId, input, unread) => {
      const e = take(taskId);
      if (input === undefined) { stop(e); return err(unread); }
      const pre = e === undefined ? null : await e.started;
      const reused = pre !== null && pre.key === callKey(input) ? await pre.called : null;
      if (reused?.ok === true) return reused;
      stop(e);
      return call(input);
    },
    drop: (taskId) => { stop(take(taskId)); },
    waits: async (taskId) => { const e = early.get(taskId); return e !== undefined && (await e.started) !== null; },
  };
};

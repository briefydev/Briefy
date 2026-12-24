// What taints a task: the first secret a call of it names, or a call's output held. A call that names a variable the
// chat model is still being asked about is read again once it has answered, so a setting's read taints nothing. What a
// task did before this process is read back from its log the first time it is asked about.
import { withAbort } from '../core/abort.js';
import type { Stamped } from '../core/events.js';
import { tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import { secretReadIn } from '../harness/floors.js';
import type { Store } from '../memory/store.js';
import { inQuestion, namesAnswered } from '../workers/kept-out.js';

type Read = Parameters<typeof secretReadIn>[0];
type There = (path: string) => boolean;
/** The log a task's earlier calls are read back from, and whether a path a call named is there. */
type Before = { readonly store: Pick<Store, 'events' | 'lastSeq'>; readonly there: (taskId: string) => There };
export type Taint = {
  readonly note: (taskId: string, secret: string) => void;
  /** A call on the way in, whatever becomes of it, since a read of `.env` is usually allowed outright. */
  readonly read: (taskId: string, req: Read, there: There) => void;
  /** The first secret the task has read, or null: at once, or once its calls that wait on an answer are read on it. Cut
   *  short by `signal`, what such a call named counts, the side to fail on. */
  readonly of: (taskId: string, signal?: AbortSignal) => string | null | Promise<string | null>;
  /** Told each time what `of` answers for a task may have changed, before the call that changed it goes on. */
  readonly watch: (changed: (taskId: string) => void) => () => void;
  /** Reads back what the task did before this process, once: the wait for it, or nothing where it is done. */
  readonly recall: (taskId: string) => Promise<void> | undefined;
  /** What is known now: a secret read, a call in question, nothing read — or its earlier calls not read back. */
  readonly state: (taskId: string) => 'read' | 'asked' | 'clear' | 'unknown';
};

/** A call that waits on an answer: what it names as things stand, and when it has been read again. */
type Early = { readonly secret: string; readonly settled: Promise<void> };

const CALLS: readonly string[] = ['worker.tool', 'worker.result', 'permission.request'];
/** Calls read back at a time: the daemon's loop goes round between pages. */
const PAGE = 200;

export const createTaint = (before?: Before): Taint => {
  const first = new Map<string, string>(), early = new Map<string, readonly Early[]>();
  const watchers = new Set<(taskId: string) => void>();
  const tell = (taskId: string): void => { for (const changed of watchers) changed(taskId); };
  const note = (taskId: string, secret: string): void => {
    if (first.has(taskId)) return;
    first.set(taskId, secret);
    tell(taskId);
  };
  const drop = (taskId: string, call: Early): void => {
    const left = (early.get(taskId) ?? []).filter((c) => c !== call);
    if (left.length === 0) early.delete(taskId);
    else early.set(taskId, left);
    tell(taskId);
  };
  const read: Taint['read'] = (taskId, req, there) => {
    if (first.has(taskId)) return;
    const secret = secretReadIn(req, there);
    if (secret === null) return;
    if (!inQuestion(secret)) { note(taskId, secret); return; }
    // Read again as soon as the wait is over, asked for or not: its input may hold a secret, and is kept no longer.
    const settled = namesAnswered().then(() => {
      // A file the call named may be gone by now, so each counts as there: the side to fail on.
      const now = secretReadIn(req, () => true);
      if (now !== null) note(taskId, now);
      drop(taskId, call);
    });
    const call: Early = { secret, settled };
    early.set(taskId, [...(early.get(taskId) ?? []), call]);
    tell(taskId);
  };
  const past = new Map<string, 'known' | 'unread' | Promise<void>>();
  // Later calls are judged as they are made: a file one of them did not find may be there by the time it is read back.
  const since = before === undefined ? 0 : before.store.lastSeq() + 1;
  const heard = (e: Stamped, there: Before['there']): void => {
    if (e.type === 'worker.tool') read(e.taskId, { input: e.input, what: e.name }, there(e.taskId));
    else if (e.type === 'permission.request') read(e.taskId, { input: e.input, what: e.what }, there(e.taskId));
    else if (e.type === 'worker.result' && e.secret !== undefined) note(e.taskId, e.secret);
  };
  const readBack = (from: Before, taskId: string, until: number): Promise<void> | undefined => {
    const page = from.store.events(taskId, PAGE, CALLS, until), oldest = page.ok ? page.value[0] : undefined;
    if (!page.ok || oldest === undefined || first.has(taskId)) { past.set(taskId, page.ok ? 'known' : 'unread'); return undefined; }
    for (const e of page.value) heard(e, from.there);
    return page.value.length < PAGE ? readBack(from, taskId, oldest.seq) : sleep(0).then(() => readBack(from, taskId, oldest.seq));
  };
  const recall: Taint['recall'] = (taskId) => {
    if (before !== undefined && !past.has(taskId)) {
      const wait = readBack(before, taskId, since);
      if (wait !== undefined) past.set(taskId, wait.catch(() => { past.set(taskId, 'unread'); }).then(() => { tell(taskId); }));
    }
    const at = past.get(taskId);
    return typeof at === 'object' ? at : undefined;
  };
  const of: Taint['of'] = (taskId, signal) => {
    const back = first.has(taskId) ? undefined : recall(taskId);
    if (back !== undefined) return back.then(() => of(taskId, signal));
    const known = first.get(taskId), waiting = early.get(taskId);
    if (known !== undefined || waiting === undefined) return known ?? null;
    return tryCatch(() => withAbort(Promise.all(waiting.map((c) => c.settled)), signal)).then((r) => first.get(taskId) ?? (r.ok ? null : (waiting[0]?.secret ?? null)));
  };
  return {
    note,
    read,
    of,
    recall,
    state: (taskId) => {
      if (first.has(taskId)) return 'read';
      if (early.has(taskId)) return 'asked';
      return before === undefined || past.get(taskId) === 'known' ? 'clear' : 'unknown';
    },
    watch: (changed) => { watchers.add(changed); return () => { watchers.delete(changed); }; },
  };
};

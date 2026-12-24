// What taints a task: the first secret a call of it names, or a call's output held. A call that names a variable the
// chat model is still being asked about is read again once it has answered, so a setting's read taints nothing.
import { withAbort } from '../core/abort.js';
import { tryCatch } from '../core/result.js';
import { secretReadIn } from '../harness/floors.js';
import { inQuestion, namesAnswered } from '../workers/kept-out.js';

type Read = Parameters<typeof secretReadIn>[0];
export type Taint = {
  readonly note: (taskId: string, secret: string) => void;
  /** A call on the way in, whatever becomes of it, since a read of `.env` is usually allowed outright. */
  readonly read: (taskId: string, req: Read, there: (path: string) => boolean) => void;
  /** The first secret the task has read, or null: at once, or once its calls that wait on an answer are read on it. Cut
   *  short by `signal`, what such a call named counts, the side to fail on. */
  readonly of: (taskId: string, signal?: AbortSignal) => string | null | Promise<string | null>;
  /** Told each time what `of` answers for a task may have changed, before the call that changed it goes on. */
  readonly watch: (changed: (taskId: string) => void) => () => void;
};

/** A call that waits on an answer: what it names as things stand, and when it has been read again. */
type Early = { readonly secret: string; readonly settled: Promise<void> };

export const createTaint = (): Taint => {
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
  return {
    note,
    watch: (changed) => { watchers.add(changed); return () => { watchers.delete(changed); }; },
    read: (taskId, req, there) => {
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
    },
    of: (taskId, signal) => {
      const known = first.get(taskId), waiting = early.get(taskId);
      if (known !== undefined || waiting === undefined) return known ?? null;
      return tryCatch(() => withAbort(Promise.all(waiting.map((c) => c.settled)), signal)).then((r) => first.get(taskId) ?? (r.ok ? null : (waiting[0]?.secret ?? null)));
    },
  };
};

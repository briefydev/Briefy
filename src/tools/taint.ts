// What taints a task: the first secret a call of it names, or a call's output held. A call that names a variable the
// chat model is still being asked about is read again once it has answered, so a setting's read taints nothing.
import { secretReadIn } from '../harness/floors.js';
import { namesAnswered, namesOpen } from '../workers/kept-out.js';

type Read = Parameters<typeof secretReadIn>[0];
export type Taint = {
  /** The first secret each task has read, by task. */
  readonly first: ReadonlyMap<string, string>;
  readonly note: (taskId: string, secret: string) => void;
  /** A call on the way in, whatever becomes of it, since a read of `.env` is usually allowed outright. */
  readonly read: (taskId: string, req: Read, there: (path: string) => boolean) => void;
  /** Once every call read before an answer is read on it: what a decision on the task waits for. */
  readonly settled: (taskId: string) => Promise<void>;
};

export const createTaint = (): Taint => {
  const first = new Map<string, string>(), early = new Map<string, readonly Read[]>();
  const note = (taskId: string, secret: string): void => { if (!first.has(taskId)) first.set(taskId, secret); };
  return {
    first, note,
    read: (taskId, req, there) => {
      if (first.has(taskId)) return;
      const secret = secretReadIn(req, there);
      if (secret === null) return;
      if (namesOpen()) early.set(taskId, [...(early.get(taskId) ?? []), req]);
      else note(taskId, secret);
    },
    settled: async (taskId) => {
      if (!early.has(taskId)) return;
      await namesAnswered();
      // A file the call named may be gone by now, so each counts as there: the side to fail on.
      for (const req of early.get(taskId) ?? []) {
        const secret = secretReadIn(req, () => true);
        if (secret !== null) note(taskId, secret);
      }
      early.delete(taskId);
    },
  };
};

// The short step a stop waits for: from a branch moving to the row that says so, and an undo from its revert to its end.
// Only that stretch is waited for, so a stop stays quick: a merge still in its checks is refused at its last read instead.
// Held per attachment, by its repo: one daemon holds several, and one closing refuses nothing in another.
import { insidePath, repoKey, sameKey } from './same-path.js';

type Steps = { closing: boolean; readonly under: Map<string, () => void>; readonly done: Set<Promise<undefined>> };
const open = new Map<string, Steps>();
/** The steps of the attachment whose repo holds `path`: callers name a repo by its root or a folder in it, in any spelling
 *  of it (a link, a case, `/tmp`), so both sides are compared as `repoKey` resolves them. */
const of = (path: string): Steps | undefined => {
  if (open.size === 0 || path === '') return undefined;
  const key = [...open.keys()].filter((k) => sameKey(path, k) || insidePath(path, k)).sort((a, b) => b.length - a.length)[0];
  return key === undefined ? undefined : open.get(key);
};

/** The attachment's steps on `key`, from its boot to its stop: `close` refuses new ones and waits for those under way. It
 *  stays refusing once they have ended, while the rest of the stop drains, until the next attachment there opens its own. */
export const stepsOn = (key: string): { readonly close: () => Promise<void> } => {
  const mine: Steps = { closing: false, under: new Map(), done: new Set() };
  // A bare folder has no branch to land on: nothing of it is a step.
  if (key !== '') open.set(repoKey(key), mine);
  return {
    close: async () => {
      mine.closing = true;
      await Promise.all([...mine.done]);
    },
  };
};

/** Why no step may start on `path` now, or null: its attachment is stopping. */
export const stepRefused = (path: string): string | null => (of(path)?.closing === true ? 'Briefy is stopping' : null);

/** A step on `id` begun: the stop waits for it until `stepped`. Outside an attachment, nothing waits. */
export const stepping = (path: string, id: string): void => {
  const steps = of(path);
  if (steps === undefined || steps.under.has(id)) return;
  const { promise, resolve } = Promise.withResolvers<undefined>();
  steps.done.add(promise);
  steps.under.set(id, () => { steps.done.delete(promise); steps.under.delete(id); resolve(undefined); });
};

/** The step on `id` over, however it ended. */
export const stepped = (path: string, id: string): void => { of(path)?.under.get(id)?.(); };

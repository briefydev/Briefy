// **The one file Briefy's own check of a new CLI version forbids** (`harness/route-proof.ts`): its worker is asked to change
// the file, and the refusal proves the hook Briefy's rules ride on still holds. A person's own Constraint lines are read by
// the agent and its reviewer, in words; Briefy never reads them to refuse a write.
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Forbid } from './adapter.js';
import { askedAfter, writtenBy } from './tool-calls.js';

export type TaskConstraints = {
  /** Set before a task's claim, so no worker of it runs a call first; none for a person's task. */
  readonly guard: (taskId: string, file: string | undefined) => void;
  /** The task is done here: its file goes with its checkout. */
  readonly drop: (taskId: string | null) => void;
  /** A worker's `forbid` with its task's guarded file behind it: what `forbid` refused stays refused first. */
  readonly holding: (root: string, taskOf: () => string | null, forbid: Forbid) => Forbid;
};

/** Where `path` lies from `root` with forward slashes, '' at it, null outside it. */
export const pathFrom = (root: string, path: string): string | null => {
  const rel = relative(root, path);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel.split(sep).join('/');
};

/** Where `path` lies from `root`, or null at or outside it. */
const under = (root: string, path: string): string | null => {
  const rel = pathFrom(root, path);
  return rel === '' ? null : rel;
};

/** A path from the checkout's root, by the checkout as written and by its real path once that is read; null outside it. */
const fromRoot = (root: { readonly given: string; readonly real: string | null }, path: string): string | null => {
  const full = isAbsolute(path) ? path : resolve(root.given, path);
  return under(root.given, full) ?? (root.real === null ? null : under(root.real, full));
};

/** What every such refusal says: how a reader of a call's result knows this hook refused it (`harness/controls-check.ts`). */
export const CONSTRAINT_REFUSED = 'is disallowed by the task’s Constraint';

export const taskConstraints = (): TaskConstraints => {
  const guarded = new Map<string, string>();
  return {
    guard: (taskId, file) => {
      if (file === undefined) guarded.delete(taskId);
      else guarded.set(taskId, file);
    },
    drop: (taskId) => { if (taskId !== null) guarded.delete(taskId); },
    holding: (root, taskOf, forbid) => {
      // The checkout's real path, read once and off the daemon's loop (design §4.1): a call naming the file by it is
      // held as one naming the checkout as given — `/tmp` is `/private/tmp` on macOS.
      const at: { readonly given: string; real: string | null } = { given: root, real: null };
      void realpath(root).then((real) => { at.real = real; }, () => undefined);
      return askedAfter(forbid, (tool, input) => {
        const file = guarded.get(taskOf() ?? ''), written = file === undefined ? null : writtenBy(tool, input);
        return file !== undefined && written !== null && fromRoot(at, written) === file ? `${file} ${CONSTRAINT_REFUSED}: Never touch ${file}` : null;
      });
    },
  };
};

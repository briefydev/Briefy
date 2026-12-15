// **A task's Constraint files are said before a write, once a file** (audit at 2e70869c, 2026-11-16). "Constraint: Never touch
// src/x.ts" reached the worker only as a line of its brief, and no route put it in `forbid`: the worker could edit the
// file, and nothing said no until a reviewer read the diff. The daemon reads a brief's lines once per claim, against the
// files at the task's base (`harness/spec-paths.ts constraintGate`, the plan gate's own reading); every worker on the task
// — a spare it claimed, a rotation, a resume — asks it at each call, on whatever route the worker runs. A write named by a
// file tool or a patch is what it can see; a shell command that writes a file is not read here. The native Codex route
// asks it of each file change its thread makes (`native-asks.ts`), so its Constraint tasks run there too.
//
// **The first write of such a file comes back with the line; the same write again goes through** (owner, 2026-12-15:
// anything but money, publishing, deleting, secrets and a red declared check is a note or one retry). The line is read
// off prose, and is wrong where the work needs the file; the diff says it was written, to the reviewer and to you.
import { realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import type { Forbid } from './adapter.js';
import { askedAfter, writtenBy } from './tool-calls.js';

/** The clause that forbids `file`, a path from the checkout's root, or undefined where none does. */
type FileGate = (file: string) => string | undefined;
/** How a brief's Constraint lines are read against the files at `base`: null where the brief has none. */
export type ReadConstraints = (brief: string, base: string) => Promise<FileGate | null>;

export type TaskConstraints = {
  /** Read before a task's claim, so no worker of it runs a call first. */
  readonly read: (taskId: string, brief: string | undefined, base: string) => Promise<void>;
  /** The task is done here: its lines go with its checkout. */
  readonly drop: (taskId: string | null) => void;
  /** A worker's `forbid` with its task's Constraint files behind it: what `forbid` refused stays refused first. */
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

const gateOf = async (read: ReadConstraints | undefined, brief: string | undefined, base: string): Promise<FileGate | null> => {
  if (read === undefined || brief === undefined) return null;
  const gate = await tryCatch(() => read(brief, base));
  return gate.ok ? gate.value : null;
};

/** What every such refusal says: how a reader of a call's result knows this hook refused it (`harness/controls-check.ts`). */
export const CONSTRAINT_REFUSED = 'is disallowed by the task’s Constraint';

/** The words a refused write is told, after the existing "forbidden by rule:" its route puts first. */
const refusal = (gate: FileGate, file: string | null): string | null => {
  const clause = file === null ? undefined : gate(file);
  return file === null || clause === undefined ? null : `${file} ${CONSTRAINT_REFUSED}: ${clause.trim()}. If the work cannot be done without it, make the same change again and say why in your report`;
};

export const taskConstraints = (read: ReadConstraints | undefined): TaskConstraints => {
  const gates = new Map<string, FileGate>();
  /** The files each task was told of: a second write of one goes through. */
  const told = new Map<string, Set<string>>();
  const once = (taskId: string, gate: FileGate, file: string | null): string | null => {
    const said = refusal(gate, file), before = told.get(taskId) ?? new Set<string>();
    if (said === null || file === null || before.has(file)) return null;
    told.set(taskId, before.add(file));
    return said;
  };
  return {
    read: async (taskId, brief, base) => {
      const gate = await gateOf(read, brief, base);
      if (gate === null) gates.delete(taskId);
      else gates.set(taskId, gate);
    },
    drop: (taskId) => {
      if (taskId === null) return;
      gates.delete(taskId); told.delete(taskId);
    },
    holding: (root, taskOf, forbid) => {
      // The checkout's real path, read once and off the daemon's loop (design §4.1): a call naming the file by it is
      // held as one naming the checkout as given — `/tmp` is `/private/tmp` on macOS.
      const at: { readonly given: string; real: string | null } = { given: root, real: null };
      void realpath(root).then((real) => { at.real = real; }, () => undefined);
      return askedAfter(forbid, (tool, input) => {
        const taskId = taskOf();
        const gate = taskId === null ? undefined : gates.get(taskId);
        const written = writtenBy(tool, input);
        return gate === undefined || written === null || taskId === null ? null : once(taskId, gate, fromRoot(at, written));
      });
    },
  };
};

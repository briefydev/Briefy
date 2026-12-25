// **What a tool call runs, and what it writes, read the same way on every route** (audit at 2e70869c, 2026-11-16). Each
// route spells its calls its own way: the plan worker's `Bash` and `Edit`, the raw API workers' `bash` and `write_file`,
// a Codex item's `command`. The HEAD guard read only `Bash` and `command`, so on the raw workers a `git switch main` was
// never refused. Every guard behind `forbid` reads a call through here, so a new spelling is added once.
//
// Codex's hooks, measured 2026-11-16 on CLI 0.166.0 (`codex exec`, a stand-in model, a home of a worker's shape): a shell
// call reaches PreToolUse as `Bash` with `{ command }`, in code mode and out of it; a patch as `apply_patch` with the
// patch text as its `command`. A patch is read here as the files it adds, updates, deletes or moves to.
import { isAbsolute, join, resolve } from 'node:path';
import { isObject } from '../core/schema.js';
import { filesOf } from '../providers/claude-calls.js';
import type { OwnCall } from '../providers/types.js';
import type { Forbid } from './adapter.js';

/** The shell tools, by each route's name: their command line is their `command` field. */
const SHELLS: ReadonlySet<string> = new Set(['Bash', 'bash', 'command']);

/** The file tools that write, by each route's name, and the field that names the file. */
const WRITES: ReadonlyMap<string, string> = new Map(Object.entries({ Write: 'file_path', Edit: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path', write_file: 'path', edit_file: 'path' }));

/** The vendor's patch tool, whose `command` is the patch itself. */
export const PATCH_TOOL = 'apply_patch';

/** A call's input field that names something: a string, and not an empty one; null for anything else. */
export const fieldOf = (input: unknown, name: string): string | null => {
  const value = isObject(input) ? input[name] : undefined;
  return typeof value === 'string' && value !== '' ? value : null;
};

/** A search of files' text as the read it amounts to: of where it looks (`path`) and of the files it is held to (`files`), each
 *  the name of a field. One that names neither looks in the folder the session works in, which is no read to weigh. */
export const searchCalls = (input: unknown, { path, files }: { readonly path: string; readonly files: string }): readonly OwnCall[] => {
  const at = fieldOf(input, path), held = filesOf(fieldOf(input, files) ?? '').map((file) => join(at ?? '.', file));
  return at === null && held.length === 0 ? [] : [{ kind: 'read', path: at ?? '.', ...(held.length === 0 ? {} : { files: held }) }];
};

/** A `forbid` that asks `first` and, only for a call `first` let through, `then`: what `first` refuses stays refused in
 *  its words, and each guard behind it answers the rest. */
export const askedAfter = (first: Forbid, then: Forbid): Forbid => (tool, input, id) => first(tool, input, id) ?? then(tool, input, id);

/** A refusal from a guard behind `forbid`, as the worker reads it: the guard's own words say which one refused. */
export const guardRefusal = (reason: string): string => `refused by Briefy: ${reason}`;

/** The command line a shell call runs, whichever route made it; null for any other call. */
export const commandOf = (tool: string, input: unknown): string | null => (SHELLS.has(tool) ? fieldOf(input, 'command') : null);

/** The file a file tool writes, as the call names it; null for a call that writes no file of its own. */
export const writtenBy = (tool: string, input: unknown): string | null => {
  const name = WRITES.get(tool);
  return name === undefined ? null : fieldOf(input, name);
};

/** A patch's header lines, blanks before them or not, each naming one file it touches (`*** Move to:` names where an update moves its file). */
const PATCH_FILE = ['Add File', 'Update File', 'Delete File', 'Move to'] as const;
const patchLines = (patch: string): readonly { readonly how: (typeof PATCH_FILE)[number]; readonly path: string }[] =>
  patch.split('\n').flatMap((line) => PATCH_FILE.map((how) => ({ how, path: line.trim().startsWith(`*** ${how}: `) ? line.trim().slice(`*** ${how}: `.length).trim() : '' }))).filter(({ path }) => path !== '');

/** Every file a patch writes, made absolute from `cwd`: empty where its text names none. */
export const patchedFiles = (patch: string, cwd: string): readonly string[] =>
  [...new Set(patchLines(patch).map(({ path }) => (isAbsolute(path) ? path : resolve(cwd, path))))];

/** A patch's files as its text names them: those it writes, and those that are gone after it, a moved file's old name too. */
export const patchChanges = (patch: string): { readonly written: readonly string[]; readonly removed: readonly string[] } => {
  const lines = patchLines(patch), removed = lines.filter(({ how }, i) => how === 'Delete File' || lines[i + 1]?.how === 'Move to');
  const named = (some: typeof lines): readonly string[] => [...new Set(some.map(({ path }) => path))];
  return { written: named(lines.filter((line) => !removed.includes(line))), removed: named(removed) };
};

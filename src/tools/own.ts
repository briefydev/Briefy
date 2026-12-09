// **The model's own tools, as the dial reads them** (task row 99). Where the chat's model runs inside its maker's own
// harness, that harness reads, edits and runs commands itself: Briefy runs none of those calls. It decides whether each
// may run, on the same dial and with the same cards as its own tools (`harness/dispatch.ts askingPermits`), so each
// kind of call is a tool here that nobody invokes: the permission it needs, what its card says, the program it runs.
import { homedir, tmpdir } from 'node:os';
import { lstat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { err, tryCatch, type Result } from '../core/result.js';
import { paths } from '../core/paths.js';
import { notFromAPhone } from '../core/relay.js';
import type { OwnCall } from '../providers/types.js';
import { agentShared } from '../workers/agent-homes.js';
import { keptFromWorkers } from '../workers/jail.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { gitPermission } from './git.js';
import { unshutRead } from '../harness/git-shut.js';
import { shell } from './shell.js';
import { defineTool, inWords, type Tool } from './types.js';
import type { UndoableEdit } from '../harness/dispatch.js';

/** What a native command hears: the shell tool runs it. */
export const OWN_SHELL = 'Use your shell tool for this command.';

/** Native commands cannot inherit the daemon's shell jail; redirect them to the one tool that holds it. **An edit is no
 *  refusal, in a checkout or not** (the owner, 2026-11-30, D1/D2): the chat makes a small change itself, kept as it was
 *  for `^Z` and under git, and the dial decides it as any write (`edit`, below). */
export const ownRefusal = async (call: OwnCall, cwd: string, remote = false, session = ''): Promise<string | null> => {
  if (call.kind !== 'shell') return null;
  if (!gitRead(call.command)) return remote ? notFromAPhone('a shell command') : OWN_SHELL;
  // **A git read the harness runs is unjailed, with the repo's config, and none of the git tool's settings**: where a
  // shell line could have put a program in its way (`git-shut.ts unshutRead`), it goes to Briefy's git tool instead.
  // `session`: the repo the chat started in; a repo that appeared since is a shell line's (`unshutRead`).
  const unsafe = await unshutRead(cwd, session);
  return unsafe === null ? null : `${OWN_GIT}: ${unsafe}`;
};
/** What a git read the harness may not run hears. */
export const OWN_GIT = 'Use your git tool for this command';

const never = (): Promise<Result<never, string>> => Promise.resolve(err('the model’s own harness runs this call, never Briefy'));
const onPath = z.object({ path: z.string() });
/** A change carries the call itself where its harness gave it (`OwnCall.change`): its card shows the lines. */
const onEdit = onPath.extend({ change: z.unknown().optional() });

/** A change to a file in this folder: git takes it back, and `^Z` too (`harness/own-door.ts`), so the dial decides
 *  it as an edit `^Z` undoes: no card at auto-edits and above, a card at manual, refused at plan (`dispatch.ts`). */
const asEdit = defineTool({ name: 'edit', description: 'a change to a file in this folder', schema: onEdit, permission: 'write', cost: 'io', asked: (i) => `change ${i.path}?`, shown: (i) => i.change, handler: never });
const edit: UndoableEdit = { ...asEdit, undoable: () => true };
/** A change in this folder that is no project's to make unasked (`freeEdit`): a write as before, a card below full-auto. */
const editAsked: Tool = asEdit;

/** A change outside the folder, or to git's own files: nothing here takes it back, so overwriting a file there is a card
 *  on every dial. **A new file in the home is a write** (the owner, 2026-12-05): it loses nothing, so the dial decides
 *  it — never one in git's store, Briefy's home, a dot or Library folder of the home, or a secret (`guarded`). */
const editOutside = defineTool({ name: 'edit', description: 'a change outside this folder', schema: onEdit, permission: 'outward', cost: 'io', asked: (i) => `change ${i.path}, outside this folder?`, shown: (i) => i.change, handler: never,
  permissionOf: async (i) => (guarded(i.path) || (await tryCatch(() => lstat(i.path))).ok ? 'outward' : 'write') });

/** A read, silent as `read_file` is. */
const read = defineTool({ name: 'read_file', description: 'a read', schema: onPath, permission: 'read', cost: 'io', handler: never });

/** A read of a login, a key or Briefy's own home (`keptFromWorkers`, but for an agent CLI's skills, commands and the like:
 *  `agentShared`): what is read goes to the model's vendor, so it
 *  is a card on every dial. No worker may read these at all. */
const readSecret = defineTool({ name: 'read_file', description: 'a read of a secret', schema: onPath, permission: 'outward', cost: 'io', asked: (i) => `read ${i.path}? It holds secrets.`, handler: never });

/** How much of another tool's input its card shows. */
const SHOWN_CHARS = 160;

/** Any other tool: one of the harness's own that asks, or a tool of a server the user added for themselves. It acts
 *  where nothing here can see, so it is a card on every dial, with its name and what it was given. */
const other = defineTool({
  name: 'other',
  description: 'another tool of the model’s own',
  schema: z.object({ name: z.string(), input: z.unknown() }),
  permission: 'outward',
  cost: 'io',
  asked: (i) => `use ${i.name} — ${inWords(i.input ?? {}).slice(0, SHOWN_CHARS)}?`,
  handler: never,
});

/** Whether `path` is inside `root`, by the paths they really have (a link that leads out is out), and in no git store
 *  at any depth, where a change is a repo's history and not a file. */
export const inFolder = (root: string, path: string): boolean => {
  const rel = relative(onDiskSoFar(root), onDiskSoFar(resolve(root, path)));
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) && !rel.split(sep).includes('.git');
};

/** `at` is `dir` or under it. */
const within = (dir: string, at: string): boolean => at === dir || at.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`);
/** A dot or Library folder of the home — its startup files, keys and LaunchAgents — or anywhere past the home. */
const homeKept = (at: string, home: string): boolean => {
  const top = relative(home, at).split(sep)[0] ?? '';
  return !within(home, at) || top.startsWith('.') || top === 'Library';
};
/** A place past the folder no new file goes unasked: git's store, Briefy's home, `homeKept`, or a secret. */
const guarded = (path: string): boolean => {
  const at = onDiskSoFar(path);
  return at.split(sep).includes('.git') || within(onDiskSoFar(paths.home), at) || homeKept(at, onDiskSoFar(homedir())) || keptFromWorkers(at);
};

/** **An edit the dial may let through unasked** (the review of #562): inside a project folder, by real paths — never a
 *  folder that holds the home directory or Briefy's own home, or lies in either, or is a dot or Library folder of the
 *  home (but for the temp folder, wherever it lies) — and never a secret a worker may not read (`keptFromWorkers`). Started in `~`, a change to
 *  `.ssh/authorized_keys`, `.zshenv` or a LaunchAgent is a card, as before. */
export const freeEdit = (cwd: string, path: string): boolean => {
  const root = onDiskSoFar(cwd), home = onDiskSoFar(homedir()), own = onDiskSoFar(paths.home);
  if (!inFolder(cwd, path) || within(root, home) || within(root, own) || within(own, root)) return false;
  if (within(home, root) && homeKept(root, home) && !within(onDiskSoFar(tmpdir()), root)) return false;
  return !keptFromWorkers(resolve(cwd, path));
};

/** The temp folders the chat may make its scratch in, as the disk spells them: the system's own and `/tmp`. */
const temps = (): readonly string[] => [...new Set([tmpdir(), '/tmp'].map(onDiskSoFar))];
/** The folder (or file) right under a temp folder that `path` lies in, or null: none, Briefy's home, or a secret. */
const scratchTop = (path: string): string | null => {
  const at = onDiskSoFar(path), own = onDiskSoFar(paths.home);
  if (within(own, at) || within(at, own) || keptFromWorkers(at)) return null;
  const temp = temps().find((t) => at !== t && within(t, at));
  return temp === undefined ? null : join(temp, relative(temp, at).split(sep)[0] ?? '');
};
/** **The chat's own scratch** (the owner, 2026-11-30: a helper script written to `/private/tmp/…/md2pdf.py` asked
 *  "change …, outside this folder?", where a plain agent CLI writes helpers to its scratch space unasked): a folder in
 *  the temp folder that this edit makes, or that an edit of this session or a line of this turn made (`made`), is the
 *  chat's own, and its edits are decided as edits `^Z` undoes. Never another temp folder's files, Briefy's home or a secret. The folder this
 *  edit's scratch is in, or null where it is not the chat's. */
export const scratchFor = async (path: string, made: ReadonlySet<string>): Promise<string | null> => {
  const top = scratchTop(path);
  if (top === null) return null;
  // In a place the turn's lines or edits made (`mkdir -p /tmp/x/y`), or its own folder (`harness/turn-scratch.ts`).
  const at = onDiskSoFar(path);
  return [...made].some((d) => within(d, at)) || !(await tryCatch(() => lstat(top))).ok ? top : null;
};

/** **What an edit makes**: the outermost folder of its path not there yet, or the file itself — what the turn may later
 *  delete as its own. Never a folder that was there (the review of #574: an edit in `/tmp/x/new`, made over a `/tmp/x`
 *  that was there, made `/tmp/x` the turn's to remove); null where the file is there. */
export const editMakes = async (path: string): Promise<string | null> => {
  const there = async (p: string): Promise<boolean> => (await tryCatch(() => lstat(p))).ok;
  let at = resolve(path);
  if (await there(at)) return null;
  while (dirname(at) !== at && !(await there(dirname(at)))) at = dirname(at);
  return onDiskSoFar(at);
};

/** One plain git line — no quote, no pipe, nothing the shell would read — whose words git's own table reads as a read
 *  (`git.ts gitPermission`): silent, as `git status` is through Briefy's own git tool. A harness that asks of every
 *  command (Codex's `untrusted`) would otherwise raise a card for `git log`. */
const PLAIN_GIT = /^git((?:\s+[\w./:=@^~+-]+)+)$/u;
const gitRead = (command: string): boolean => {
  const words = PLAIN_GIT.exec(command.trim())?.[1]?.trim().split(/\s+/u);
  return words !== undefined && gitPermission(words) === 'read';
};

/** An edit as the dial decides it: in the folder, a write or an edit `^Z` undoes; outside it, a card — but in the
 *  chat's own scratch (`scratchFor`), an edit `^Z` undoes. */
const editTool = ({ path, change }: Extract<OwnCall, { readonly kind: 'edit' }>, cwd: string, o: { readonly scratch: boolean }): { readonly tool: Tool; readonly input: unknown } => {
  const shown = change === undefined ? {} : { change };
  if (!inFolder(cwd, path)) return { tool: o.scratch ? edit : editOutside, input: { path: resolve(cwd, path), ...shown } };
  return { tool: freeEdit(cwd, path) ? edit : editAsked, input: { path: relative(cwd, resolve(cwd, path)), ...shown } };
};

/** A read that holds a secret: what no worker may read, but for an agent CLI's skills and the like. */
const secretRead = (path: string): boolean => keptFromWorkers(path) && !agentShared(path);

/** The tool a call is decided as, and the input its card reads: a path as the folder names it where it is inside. */
export const ownTool = (call: OwnCall, cwd: string, o: { readonly scratch: boolean } = { scratch: false }): { readonly tool: Tool; readonly input: unknown } => {
  switch (call.kind) {
    case 'shell':
      return gitRead(call.command) ? { tool: { ...read, programOf: (raw) => shell.programOf?.(raw) ?? null }, input: { path: '.', command: call.command } } : { tool: shell, input: { command: call.command } };
    case 'edit':
      return editTool(call, cwd, o);
    case 'read':
      return secretRead(resolve(cwd, call.path)) ? { tool: readSecret, input: { path: resolve(cwd, call.path) } } : { tool: read, input: { path: call.path } };
    case 'other':
      return { tool: other, input: { name: call.name, input: call.input } };
  }
};

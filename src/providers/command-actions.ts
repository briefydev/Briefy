// **What a Codex item says it did**, read once for the chat's own harness (`codex-own.ts`) and the workers' pane
// (`workers/native-heard.ts`): a command's own reading of it — each part a read, a listing, a search, or something
// else — and a file change's paths and lines. The shapes are the CLI's (codex 0.163, `codex app-server generate-ts`,
// v2/ThreadItem.ts `CommandAction`, `FileUpdateChange`).
import { access } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { within } from '../core/files.js';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { quoted } from '../core/shell.js';
import { inlineProgramOf } from '../core/shell-line.js';
import { commandsOf, foldersOf, placeOf } from '../core/shell-pieces.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import { deltaIn, linesIn } from './calling.js';
import type { OwnCall } from './types.js';

type Item = Readonly<Record<string, unknown>>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
/** A name the CLI gave, or null where it gave none. */
export const named = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
/** The objects of a list the CLI sent, and nothing else in it. */
export const list = (v: unknown): readonly Item[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** One part of a command, as the CLI's own reading of it says: what a person would call it. A kind this file does not
 *  name is `unknown`, so nothing a newer CLI adds is ever taken for a read (R23). */
export type CommandAction =
  | { readonly type: 'read'; readonly path: string; readonly name: string }
  | { readonly type: 'listFiles'; readonly path: string | null }
  | { readonly type: 'search'; readonly query: string | null; readonly path: string | null }
  | { readonly type: 'unknown'; readonly command: string };

const actionOf = (a: Item): CommandAction => {
  switch (a['type']) {
    case 'read': return { type: 'read', path: text(a['path']), name: text(a['name']) };
    case 'listFiles': return { type: 'listFiles', path: named(a['path']) };
    case 'search': return { type: 'search', query: named(a['query']), path: named(a['path']) };
    default: return { type: 'unknown', command: text(a['command']) };
  }
};

/** Each part of the command the CLI read it as, in order; none where it sent no reading. */
export const actionsOf = (p: Item): readonly CommandAction[] => list(p['commandActions']).map(actionOf);

/** The path one part of a command reads, lists or searches; empty where it named none. */
const pathOfAction = (a: CommandAction): string => (a.type === 'unknown' ? '' : (a.path ?? ''));

/** Whether a command does nothing but read: every part of it a read, a listing or a search. */
export const onlyReads = (actions: readonly CommandAction[]): boolean => actions.length > 0 && actions.every((a) => a.type !== 'unknown');

/** The command as a person reads it — what the CLI's own reading of it says, not its `zsh -lc '…'` wrapping. */
export const commandOf = (p: Item): string => {
  const said = list(p['commandActions']).map((a) => text(a['command'])).filter((c) => c !== '');
  return said.length > 0 ? said.join(' && ') : text(p['command']);
};

/** A command without the shell the CLI starts it in. */
export const unwrapped = (command: string): string => (commandsOf(command).length === 1 ? inlineProgramOf(command) ?? command : command);

/** The folder a call runs in, as the disk has it: under `cwd` as that is spelled where it lies in it. */
export const folderOf = (p: Item, cwd: string): string => {
  const root = onDiskSoFar(cwd), at = onDiskSoFar(text(p['cwd']) || cwd);
  return within(at, root) ? join(cwd, relative(root, at)) : at;
};

/** `line`, with the folder its call runs in named first where that is not `cwd`. */
export const fromItsFolder = (p: Item, cwd: string, line: string): string => {
  const at = folderOf(p, cwd);
  return at === cwd ? line : `cd ${quoted(at)} && ${line}`;
};

/** A call made in the folder `from`: a command runs there, or in the folder it names from there, and a path is read from there. */
export const placedIn = (call: OwnCall, from: string | undefined): OwnCall => {
  if (from === undefined || call.kind === 'other') return call;
  if (call.kind === 'shell') return { ...call, from: resolve(from, call.from ?? '') };
  const at = (path: string): string => resolve(from, path), placed = { path: at(call.path), from };
  if (call.kind === 'read') return { ...call, ...placed, ...(call.files === undefined ? {} : { files: call.files.map(at) }) };
  return { ...call, ...placed };
};

/** A path as it is from a folder, or none where the disk has to have it and does not. */
type Placed = (dir: string) => string | Promise<readonly string[]>;
/** The folders and files a listing or a search names. The CLI says one by the last part of its path alone, so each word
 *  written as a path is read from its `command` too: words Codex quotes again in its own way, so their quotes say nothing of
 *  how the line was written. Its search text is no path, unless the CLI names no path and the disk has one by that name. */
const lookedAt = (a: Item): readonly Placed[] => {
  const words = a['type'] === 'read' ? [] : commandsOf(text(a['command'])).flatMap((c) => c.words.slice(1).map((w) => w.said));
  const searched = words.indexOf(text(a['query'])), alone = text(a['path']) === '';
  return words.flatMap((said, i): Placed[] => {
    // An option is no path, nor what a search leaves out (`-g '!…'`).
    if (/^[-!]/u.test(said) || !(said.includes('/') || said === '~')) return [];
    if (i !== searched) return [(dir) => placeOf(dir, said)];
    return alone ? [async (dir) => { const at = placeOf(dir, said); return (await tryCatch(() => access(at))).ok ? [at] : []; }] : [];
  });
};

/** What a command made only of reads opens, from every folder it can be in; null for any other. */
export const readsOf = async (p: Item, cwd: string): Promise<readonly string[] | null> => {
  const actions = actionsOf(p);
  if (!onlyReads(actions)) return null;
  const said = actions.map((a) => pathOfAction(a) || '.').map((path): Placed => (dir) => (dir === cwd ? path : resolve(dir, path)));
  const places = [...said, ...list(p['commandActions']).flatMap(lookedAt)];
  const folders = foldersOf(folderOf(p, cwd), [unwrapped(text(p['command']))]);
  return [...new Set((await Promise.all(folders.flatMap((dir) => places.map(async (at) => at(dir))))).flat())];
};

/** The paths of a file change, as its item said them when it started. */
export const pathsOf = (item: Item): readonly string[] => list(item['changes']).map((c) => text(c['path'])).filter((p) => p !== '');

/** **The lines one file of a change put in and took out** (task row 100): an update's diff read for its own `+` and `-`
 *  lines, a new file's all put in, a removed one's all taken out — measured on 0.160, where an added file's `diff` is
 *  its text and an update's is its hunks. The row says `+1 −1`, where it said the item's `completed`. */
export const deltaOf = (change: Item | undefined): { readonly added: number; readonly removed: number } => {
  const diff = text(change?.['diff']);
  const kind = isObject(change?.['kind']) ? text(change['kind']['type']) : '';
  if (kind === 'add') return { added: linesIn(diff), removed: 0 };
  return kind === 'delete' ? { added: 0, removed: linesIn(diff) } : deltaIn(diff.split('\n'));
};

/** One file of a change: its path, what it did to the file, and the lines it put in and took out. */
export type FileChange = { readonly path: string; readonly kind: string; readonly added: number; readonly removed: number };

/** Each file of a change, with its lines. */
export const fileChangesOf = (item: Item): readonly FileChange[] =>
  list(item['changes']).map((c) => ({ path: text(c['path']), kind: isObject(c['kind']) ? text(c['kind']['type']) : '', ...deltaOf(c) }));

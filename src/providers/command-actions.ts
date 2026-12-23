// **What a Codex item says it did**, read once for the chat's own harness (`codex-own.ts`) and the workers' pane
// (`workers/native-heard.ts`): a command's own reading of it — each part a read, a listing, a search, or something
// else — and a file change's paths and lines. The shapes are the CLI's (codex 0.163, `codex app-server generate-ts`,
// v2/ThreadItem.ts `CommandAction`, `FileUpdateChange`).
import { isObject } from '../core/schema.js';
import { deltaIn, linesIn } from './calling.js';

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
export const pathOfAction = (a: CommandAction): string => (a.type === 'unknown' ? '' : (a.path ?? ''));

/** Whether a command does nothing but read: every part of it a read, a listing or a search. */
export const onlyReads = (actions: readonly CommandAction[]): boolean => actions.length > 0 && actions.every((a) => a.type !== 'unknown');

/** The command as a person reads it — what the CLI's own reading of it says, not its `zsh -lc '…'` wrapping. */
export const commandOf = (p: Item): string => {
  const said = list(p['commandActions']).map((a) => text(a['command'])).filter((c) => c !== '');
  return said.length > 0 ? said.join(' && ') : text(p['command']);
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

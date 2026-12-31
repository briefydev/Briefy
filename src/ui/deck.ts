// The Deck (`^Space`, §12 phase 3): one scopeless way in. Fuzzy over the commands, the tasks and goals on the
// board, and the files in the repo — and, once a command is picked, over the arguments that command will
// actually accept. `/`, `@` and `!` remain the fast paths; they open this pre-filtered.
//
// The point of the argument step is that an illegal argument is never offered. What may be dropped where is
// already written down for the board (`core/board.ts`), so the Deck asks the same table rather than keeping a
// second opinion about which tasks can be merged, resumed or killed.
import { columnOf, dropCommand, type BoardColumn } from '../core/board.js';
import { COMMANDS, requiredArgs, type Command } from '../core/commands.js';
import { ROLE_LABEL, SHOWN_ROLES } from '../core/roles.js';
import type { FrontListResult, RepoSummaryWire } from '../core/rpc.js';
import type { Command as UiCommand, KeyContext } from './keymap.js';
import { rolePicker } from './modal-stack.js';
import { mentionOf } from '../core/mention.js';
import { SETTINGS_OPEN } from './settings-keys.js';
import { shownId, titleOf, type Titles } from './work-title.js';

export type DeckItem = {
  readonly kind: 'command' | 'task' | 'goal' | 'file' | 'action' | 'repo';
  readonly label: string;
  readonly hint: string;
  /** Original words and identities stay searchable without becoming display labels. */
  readonly search?: string;
  /** What goes into the editor when it is chosen; a trailing space means an argument is still wanted. */
  readonly insert: string;
  readonly commands?: readonly UiCommand[];
};

export type DeckRow = { readonly taskId: string; readonly state: string; readonly brief: string; readonly waiting: boolean; readonly goalId: string | null; readonly title?: string; readonly goalTitle?: string };

export type DeckInput = {
  readonly rows: readonly DeckRow[];
  readonly files: readonly string[];
  readonly limit: number;
  readonly repos?: readonly Pick<RepoSummaryWire, 'repo' | 'name' | 'branch'>[];
  readonly fronts?: FrontListResult | null;
};

/** A letter right after the last one is worth more than one further along, and one at the very start more
 *  again: that is what puts `/diff` above `drop a file` when you type `dif`. */
const ADJACENT = 2;
const AT_START = 3;

/** Every letter of the query, in order, somewhere in the text: the match people expect from a fuzzy finder. */
const subsequence = (query: string, text: string): number | null => {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let at = -1;
  let score = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, at + 1);
    if (found < 0) return null;
    // Adjacent letters and a match at the start are worth more, so `dif` finds `/diff` before `drop a file`.
    score += (found === at + 1 ? ADJACENT : 1) + (found === 0 ? AT_START : 0);
    at = found;
  }
  return score;
};

const ranked = (query: string, items: readonly DeckItem[], limit: number): readonly DeckItem[] => {
  if (query === '') return items.slice(0, limit);
  return items
    .map((item) => ({ item, score: subsequence(query, `${item.label} ${item.hint} ${item.search ?? ''}`) }))
    .filter((s): s is { item: DeckItem; score: number } => s.score !== null)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.item);
};

const commandItem = (c: Command): DeckItem => ({ kind: 'command', label: c.name, hint: c.help, insert: requiredArgs(c).length === 0 ? c.name : `${c.name} ` });

const rowItems = (rows: readonly DeckRow[], context = rows): readonly DeckItem[] => {
  // Older callers have no projected titles. Give the same resolver all their rows, so helper work can
  // still name its subject; current sessions already project titles with the complete naming context.
  const titles: Titles = {
    tasks: Object.fromEntries(context.map((r) => [r.taskId, { brief: r.brief, name: r.title ?? '', reviewOf: null, goal: r.goalId ?? '', mode: '' }])),
    goals: undefined,
  };
  return rows.map((r) => ({
    kind: r.goalId === null ? 'task' : 'goal',
    label: shownId(`#${r.taskId}`, (id) => r.title ?? titleOf(id, titles)),
    hint: `${r.state} · #${r.taskId}${r.goalTitle ? ` · ${r.goalTitle}` : ''}`,
    search: `${r.brief}${r.goalId === null ? '' : ` ${r.goalId}`}`,
    insert: `@${r.taskId}`,
  }));
};

/** The last two segments identify a file to a person; the head of a path is what every file in a directory has
 *  in common, so clipping from the front made six files look identical (R27 session). */
const SEGMENTS_SHOWN = 2;
const shortPath = (path: string): string => {
  const parts = path.split('/');
  return parts.length <= SEGMENTS_SHOWN ? path : `…/${parts.slice(-SEGMENTS_SHOWN).join('/')}`;
};

const fileItem = (path: string): DeckItem => ({ kind: 'file', label: shortPath(path), hint: path, insert: mentionOf(path) });

const actionItem = (label: string, hint: string, commands: readonly UiCommand[]): DeckItem => ({ kind: 'action', label, hint, insert: '', commands });
const actions = (i: DeckInput): readonly DeckItem[] => [
  actionItem('New task', 'open + · n on board · F2 anywhere', [{ type: 'open-new-task' }]),
  actionItem('Settings', 'preferences for this project and machine', [{ type: 'patch', patch: { settings: SETTINGS_OPEN } }]),
  ...SHOWN_ROLES.map((role) => actionItem(`Model · ${ROLE_LABEL[role]}`, 'choose the model for this role', rolePicker(role, i.fronts ?? null))),
  actionItem('Repositories', 'browse every repo · Enter switches', [{ type: 'patch', patch: { focus: 'repos', repoIndex: 0 } }]),
  ...(i.repos ?? []).map((r): DeckItem => ({ kind: 'repo', label: r.name, hint: `${r.repo} · ${r.branch}`, insert: '', commands: [{ type: 'line', text: `/repo ${r.repo}` }] })),
];

/** Everything, ranked: what `^Space` shows before you have decided what kind of thing you want. */
export const deckItems = (query: string, i: DeckInput): readonly DeckItem[] =>
  ranked(query, [...actions(i), ...COMMANDS.map(commandItem), ...rowItems(i.rows), ...i.files.map(fileItem)], i.limit);

/** Enter, Tab and a click all take a Deck action through the existing command interpreter. */
export const deckTaken = (c: Pick<KeyContext, 'popup' | 'key'>): UiCommand[] | null => {
  const p = c.popup;
  if (p?.kind !== 'deck' || !(c.key.return || c.key.tab)) return null;
  const item = p.items[p.index];
  if (item === undefined) return [];
  if (item.commands === undefined) return null;
  return [{ type: 'patch', patch: { deck: false, menuIndex: 0 } }, { type: 'edit', action: { type: 'clear' } }, ...item.commands];
};

/** → previews the Deck's selected file through the existing files screen. */
export const deckFile = (c: Pick<KeyContext, 'popup' | 'key'>): UiCommand[] | null => {
  if (!c.key.rightArrow || c.popup?.kind !== 'deck') return null;
  const item = c.popup.items[c.popup.index];
  return item?.hint === 'file' ? [{ type: 'patch', patch: { focus: 'files', files: { query: item.insert.slice(1), index: 0, top: 0, from: 'input' }, deck: false } }] : null;
};

/** Which method a slash command asks the daemon for, so the board's own table can say which rows accept it. */
const METHOD: Readonly<Record<string, string>> = { '/merge': 'task.merge', '/resume': 'task.resume', '/kill': 'task.kill', '/pause': 'task.pause' };

/** Where a row would have to be for that command to be legal — asked of the same table the board drags by. */
const accepts = (method: string, column: BoardColumn): boolean =>
  (['inbox', 'running', 'needs you', 'ready', 'done', 'failed'] as const).some((to) => {
    const drop = dropCommand(column, to);
    return 'method' in drop && drop.method === method;
  });

/** The argument step for a half-typed command: only the rows that command will accept, never the rest.
 *  A command with no table of its own offers every row — being unhelpful is fine; offering an illegal
 *  argument is not (§12 phase 3). */
export const argumentItems = (draft: string, i: DeckInput): readonly DeckItem[] => {
  const [name = '', ...rest] = draft.trim().split(/\s+/u);
  const spec = COMMANDS.find((c) => c.name === name);
  if (spec === undefined || requiredArgs(spec).length === 0) return [];
  const method = METHOD[name];
  const legal = method === undefined ? i.rows : i.rows.filter((r) => accepts(method, columnOf(r.state, { waiting: r.waiting })));
  const items = rowItems(legal, i.rows).map((item) => ({ ...item, insert: `${name} ${item.insert.slice(1)}` }));
  return ranked(rest.join(' '), items, i.limit);
};

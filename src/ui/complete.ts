// What the composer completes with, ranked by use (T19 row 3): `@` offers the files this worker has touched
// first and then the repo's, `/` offers the commands with a one-line preview of what each would do **now**, and
// both put what you use often and used lately first — frecency, the browser's word for it. Pure, like the menu
// it feeds (`menu.ts`): the draft, the record of use and the state in; the items out.
//
// The record is the session's own (`extra.recent`), bumped on every line run — the command it names, every
// `@path` in it — the way the history is the session's. Nothing is written anywhere: a ranking is a
// convenience, and one that survived a restart would be a file the daemon does not own (R29).
import { COMMANDS, requiredArgs } from '../core/commands.js';
import { ASK_AGAIN, resumeWith } from '../core/words.js';
import type { MenuItem } from './menu.js';
import { ageDue } from './paint/living.js';

/** How often a key was used and when last, by `cmd:/merge` or `file:src/a.ts`. */
export type Recent = Readonly<Record<string, { readonly n: number; readonly at: number }>>;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Recency's weight on frequency: this hour whole, today half, older a quarter — the browser's own bands. */
const THIS_HOUR = 1;
const TODAY = 0.5;
const OLDER = 0.25;
const weight = (age: number): number => (age <= HOUR_MS ? THIS_HOUR : age <= DAY_MS ? TODAY : OLDER);

/** The score a key has now: uses, weighted by how lately. Zero for a key never used. */
export const frecency = (recent: Recent, key: string, now: number): number => {
  const seen = recent[key];
  if (seen === undefined) return 0;
  // A use drops a band an hour after it, and again a day after (task 496).
  const age = Math.max(0, now - seen.at);
  if (age <= DAY_MS) ageDue(seen.at + (age <= HOUR_MS ? HOUR_MS : DAY_MS) + 1);
  return seen.n * weight(age);
};

const SLASH_NAME = /^\/[a-z]+\b/iu;
const MENTION = /(?:^|\s)@([\w./-]+)/gu;
const cmdKey = (name: string): string => `cmd:${name}`;
const fileKey = (path: string): string => `file:${path}`;

/** The record with one line's uses added: its command, every file it mentioned. A task mention (`@5`) is not a file. */
export const noted = (recent: Recent, line: string, now: number): Recent => {
  const name = SLASH_NAME.exec(line.trim())?.[0]?.toLowerCase();
  const files = [...line.matchAll(MENTION)].map((m) => m[1] ?? '').filter((p) => !/^\d+$/u.test(p));
  const keys = [...(name === undefined ? [] : [cmdKey(name)]), ...files.map(fileKey)];
  if (keys.length === 0) return recent;
  return keys.reduce<Record<string, { readonly n: number; readonly at: number }>>((out, key) => ({ ...out, [key]: { n: (out[key]?.n ?? 0) + 1, at: now } }), { ...recent });
};

export type FileRank = { readonly touched: readonly string[]; readonly recent: Recent; readonly now: number; readonly limit: number };

/** Files for `@`: the ones this worker touched first — its own last edits are what you are most likely naming,
 *  in the order it touched them, newest first — then the repo's; what you have named before ranks first in
 *  each, and the repo's shortest paths before its longer ones. */
export const rankFiles = (query: string, files: readonly string[], o: FileRank): readonly string[] => {
  const q = query.toLowerCase();
  const matches = (f: string): boolean => f.toLowerCase().includes(q);
  const use = (f: string): number => frecency(o.recent, fileKey(f), o.now);
  const touched = o.touched.filter(matches).sort((a, b) => use(b) - use(a));
  const rest = files.filter((f) => matches(f) && !touched.includes(f)).sort((a, b) => use(b) - use(a) || a.length - b.length);
  return [...touched, ...rest].slice(0, o.limit);
};

/** What the preview reads: the selected row, and the little of the state a command's line depends on. */
export type PreviewContext = {
  readonly selected: { readonly taskId: string; readonly state: string } | null;
  readonly model: string;
  readonly profile: string;
  readonly branch: string;
  /** The branch a task lands on (task row 123), '' where it has not been said. */
  readonly landsOn?: (taskId: string) => string;
  /** What a task's own words say a resume of it needs (`words.ts resumeHold`); null where a plain one may start. */
  readonly holdOf?: (taskId: string) => 'word' | 'none' | null;
  readonly running: number;
  readonly theme: string;
  readonly motion: boolean;
  readonly details: boolean;
};

/** A command that takes a task: with one selected it is what the command would act on, and it ranks first. */
const takesTask = (name: string): boolean => {
  const command = COMMANDS.find((c) => c.name === name);
  return command !== undefined && (command.taskArg !== undefined || requiredArgs(command).some((a) => a.startsWith('task')));
};

/** The branch a task lands on, as the preview was told it — '' where it was not. */
const landsOf = (id: string, x: PreviewContext): string => x.landsOn?.(id) ?? '';
/** What `/resume` would do with this row: never "continue" one the door refuses a bare resume of (the fourth walk). */
const resumePreview = (id: string, state: string, hold: 'word' | 'none' | null): string => {
  if (hold === 'word') return `#${id} waits for your word: ${resumeWith(id)}`;
  if (hold === 'none') return `#${id} cannot continue from where it stopped · ${ASK_AGAIN}`;
  return state === 'failed' ? `Continue #${id} from its last checkpoint` : `#${id} is ${state}`;
};

/** One line of what a command would do **now** — the row you are on, the model that answers, the dial — or
 *  null where the client knows nothing the help does not already say. */
const ON_TASK: Readonly<Record<string, (id: string, state: string, x: PreviewContext) => string>> = {
  '/diff': (id) => `Show what #${id} changed on its branch`,
  '/merge': (id, state, x) => (state === 'done' ? `Merge #${id} into ${landsOf(id, x) || (x.branch === '' ? 'your branch' : x.branch)}` : `#${id} is ${state} · only finished work can be merged`),
  '/into': (id, _state, x) => (landsOf(id, x) === '' ? `Choose the branch #${id} merges into` : `#${id} merges into ${landsOf(id, x)} · name another branch to change it`),
  '/pr': (id) => `Push #${id}'s branch and open a pull request`,
  '/report': (id) => `Show the full report on #${id}`,
  '/drop': (id) => `Throw #${id} away · its branch, PR and checkout go`,
  '/remove': (id, state) => (state === 'running' ? `#${id} is running · /kill stops it` : `Remove #${id} from the board, with the work that waits on it`),
  '/resume': (id, state, x) => resumePreview(id, state, x.holdOf?.(id) ?? null),
  '/tell': (id, state) => (state === 'running' ? `Send #${id} a message · it reads it at its next checkpoint` : `#${id} is ${state} · it cannot take a message`),
  '/pause': (id, state) => (state === 'running' ? `Pause #${id} at its next checkpoint` : state === 'queued' ? `Keep #${id} from starting until you /resume it` : `#${id} is ${state}`),
  '/kill': (id, state) => (state === 'running' ? `Stop #${id} now · its worktree stays` : `#${id} is ${state}`),
  '/trace': (id) => `Show the latest events of #${id}`,
  '/rename': (id) => `Give #${id} a name of your own · its row, tab and commands use it`,
  '/review': (id) => `Show what the review of #${id} found · /review ${id} again runs a new one`,
};
const ON_STATE: Readonly<Record<string, (x: PreviewContext) => string | null>> = {
  '/model': (x) => (x.model === '' ? null : `Chat model: ${x.model} · pick another, or one per role`),
  '/mode': (x) => `Mode: ${x.profile}`,
  '/status': (x) => `${x.model === '' ? '' : `${x.model} · `}${x.profile} · ${String(x.running)} running`,
  '/repo': (x) => (x.branch === '' ? null : `Your checkout is on ${x.branch}`),
  '/theme': (x) => `Theme: ${x.theme}`,
  '/motion': (x) => `Motion is ${x.motion ? 'on' : 'off'} · this turns it ${x.motion ? 'off' : 'on'}`,
  '/details': (x) => `${x.details ? 'Every fold is open' : 'Folds are closed'} · ctrl+o`,
};

export const previewOf = (name: string, x: PreviewContext): string | null => {
  const onTask = ON_TASK[name];
  if (onTask !== undefined && x.selected !== null) return onTask(x.selected.taskId, x.selected.state, x);
  return ON_STATE[name]?.(x) ?? null;
};

export type MenuRank = { readonly recent: Recent; readonly now: number; readonly preview: PreviewContext };

/** The `/` menu, ranked and previewed: a command you use is first, then — with a row selected — the ones that
 *  act on it, then the registry's own order; each row's line is what it would do now where that is known. */
export const rankMenu = (items: readonly MenuItem[], o: MenuRank): readonly MenuItem[] =>
  items
    .map((item, index) => ({ item: { ...item, help: previewOf(item.label, o.preview) ?? item.help }, index, use: frecency(o.recent, cmdKey(item.label), o.now), onRow: o.preview.selected !== null && takesTask(item.label) ? 1 : 0 }))
    .sort((a, b) => b.use - a.use || b.onRow - a.onRow || a.index - b.index)
    .map((r) => r.item);

/** The files this worker has touched, newest first: every edit and write in its timeline, then the files of its
 *  change as git tells it. A subject the pane clipped (`…`) is not a path anyone can name. */
const touchedFiles = (calls: readonly { readonly verb: string; readonly subject: string; readonly edit?: { readonly file: string } }[], hunks: readonly { readonly file: string }[]): readonly string[] => {
  const edited = [...calls].reverse().filter((s) => s.verb === 'edit' || s.verb === 'write').map((s) => s.edit?.file ?? s.subject);
  return [...new Set([...edited, ...hunks.map((h) => h.file)])].filter((f) => f !== '' && !f.includes('…'));
};

/** What the popups rank and preview by, as one reading (R7): the record of use, the clock, the selected
 *  worker's touched files and the state a preview names. Built here from the pieces the client holds, so the
 *  session hands them over and decides nothing. */
export type Complete = { readonly recent: Recent; readonly now: number; readonly touched: readonly string[]; readonly preview: PreviewContext };

export const completeOf = (o: {
  readonly recent: Recent;
  readonly now: number;
  readonly selected: { readonly taskId: string; readonly state: string } | null;
  readonly calls: readonly { readonly verb: string; readonly subject: string; readonly edit?: { readonly file: string } }[];
  readonly hunks: readonly { readonly file: string }[];
  readonly preview: Omit<PreviewContext, 'selected'>;
}): Complete => ({ recent: o.recent, now: o.now, touched: touchedFiles(o.calls, o.hunks), preview: { ...o.preview, selected: o.selected } });

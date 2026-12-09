// The in-TUI folder browser (§C11), as a model and a reducer. It is the **fallback**: it opens only on a machine
// with no folder dialog of its own, or when the owner asked for it with `--tui`. Everywhere else `+`, ` new` and
// `/repo add` open the operating system's own picker, which can already browse anywhere, remembers where you
// were, and makes a new folder inside itself.
//
// Pure — a state and a key in, a state out. Reading the directory is `engine/folders.ts`'s job, because a client
// module that touched the filesystem could not be tested on a fixture.
import { takeCells } from './paint/lay.js';
import { inkOf } from './theme.js';
import { c, type Cell } from './paint/model.js';

/** One row of the list: a folder or a file, and the branch when the folder is already a repo. */
export type Entry = { readonly name: string; readonly dir: boolean; readonly branch: string };

export type Browse = {
  readonly path: string;
  readonly entries: readonly Entry[];
  readonly index: number;
  /** What `/` is filtering by; empty when nothing has been typed. */
  readonly query: string;
  /** Whether `/` has the keys, so a letter narrows the list instead of doing nothing. */
  readonly filtering: boolean;
  /** `.` shows the dotfiles the list hides by default. */
  readonly hidden: boolean;
};

/** What a key asked of the browser. `open` and `choose` are the two that leave it: one walks into a folder, the
 *  other says *this one*. */
export type BrowseAsk = { readonly kind: 'state'; readonly next: Browse } | { readonly kind: 'open'; readonly path: string } | { readonly kind: 'choose'; readonly path: string } | { readonly kind: 'up' } | { readonly kind: 'home' } | { readonly kind: 'close' } | null;

/** Folders first, then files, each alphabetically: the thing you are looking for is a folder, so it is never
 *  below a hundred files (§C11). The filter is applied before the sort, so what you typed decides what is shown
 *  and the order never changes under you. */
export const ordered = (entries: readonly Entry[], o: { readonly query: string; readonly hidden: boolean }): readonly Entry[] =>
  entries
    .filter((e) => (o.hidden || !e.name.startsWith('.')) && (o.query === '' || e.name.toLowerCase().includes(o.query.toLowerCase())))
    .toSorted((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : Number(b.dir) - Number(a.dir)));

const clamp = (n: number, max: number): number => Math.max(0, Math.min(max, n));

const joined = (path: string, name: string): string => `${path.endsWith('/') ? path : `${path}/`}${name}`;

export type BrowseKey = { readonly input: string; readonly up?: boolean; readonly down?: boolean; readonly left?: boolean; readonly right?: boolean; readonly enter?: boolean; readonly escape?: boolean; readonly backspace?: boolean };

/** The folder a key is aimed at: the one the mark is on, or none where the list is empty. */
const at = (b: Browse): Entry | undefined => ordered(b.entries, b)[clamp(b.index, ordered(b.entries, b).length - 1)];

const same = (b: Browse): BrowseAsk => ({ kind: 'state', next: b });

/** Esc gives the filter up before it gives the browser up: a filter you cannot clear is a list you cannot get
 *  back. */
const escaped = (b: Browse): BrowseAsk => (b.filtering || b.query !== '' ? { kind: 'state', next: { ...b, query: '', filtering: false, index: 0 } } : { kind: 'close' });

/** ⏎ takes the folder you are on, or this one when the list is empty: you are choosing a folder, and the folder
 *  you are standing in is a legitimate answer. */
const chose = (b: Browse): BrowseAsk => {
  const here = at(b);
  return { kind: 'choose', path: here?.dir === true ? joined(b.path, here.name) : b.path };
};

const walked = (b: Browse, by: number): BrowseAsk => ({ kind: 'state', next: { ...b, index: clamp(b.index + by, ordered(b.entries, b).length - 1) } });

const entered = (b: Browse): BrowseAsk => {
  const here = at(b);
  return here?.dir === true ? { kind: 'open', path: joined(b.path, here.name) } : same(b);
};

/** The arrows, ⏎ and Esc: everything that means the same whether or not the filter has the keys. Null when the
 *  key was none of them and the letter table below is what answers it. */
const MOVES: readonly (readonly [keyof BrowseKey, (b: Browse) => BrowseAsk])[] = [
  ['escape', escaped],
  ['up', (b) => walked(b, -1)],
  ['down', (b) => walked(b, 1)],
  ['left', () => ({ kind: 'up' })],
  ['right', entered],
  ['enter', chose],
];

const moveKey = (b: Browse, key: BrowseKey): BrowseAsk => MOVES.find(([flag]) => key[flag] === true)?.[1](b) ?? null;

/** One key. `/` arms the filter and every character after it narrows the list; Esc gives the filter up before it
 *  gives the browser up, because a filter you cannot clear is a list you cannot get back. */
export const browseKey = (b: Browse, key: BrowseKey): BrowseAsk => {
  const moved = moveKey(b, key);
  if (moved !== null) return moved;
  if (b.filtering) {
    if (key.backspace === true) return { kind: 'state', next: { ...b, query: b.query.slice(0, -1), index: 0 } };
    return key.input === '' ? same(b) : { kind: 'state', next: { ...b, query: `${b.query}${key.input}`, index: 0 } };
  }
  if (key.input === '/') return { kind: 'state', next: { ...b, filtering: true, query: '', index: 0 } };
  if (key.input === '.') return { kind: 'state', next: { ...b, hidden: !b.hidden, index: 0 } };
  return key.input === '~' ? { kind: 'home' } : same(b);
};

/** How many entries the 76x20 dialog draws: its box, its title and blank row, the path, its blank row, and the
 *  keys row with a blank over it. */
const BROWSE_ROWS = 12;
/** The bar on the folder you are on: the one every dialog draws (`dialog.ts`), since 2026-09-16. */
const MARK = '❯ ';
const BLANK = '  ';
/** The dialog's two borders, its column of air each side, and the three the mark and its space take: what is
 *  left is the field the name and the branch share, and the branch ends against the right-hand air. */
const CHROME = 6;

/** The window of entries drawn, kept around the row you are on the way every list here does. */
const SIDES = 2;
const windowed = (shown: readonly Entry[], index: number): { readonly rows: readonly Entry[]; readonly from: number } => {
  const from = Math.max(0, Math.min(shown.length - BROWSE_ROWS, index - Math.floor(BROWSE_ROWS / SIDES)));
  return { rows: shown.slice(from, from + BROWSE_ROWS), from: Math.max(0, from) };
};

/** One row: the mark on the folder you are on, the name — folders in `text`, files in the quiet step — and the
 *  branch on the right in `mauve` when the folder is already a repo. */
const rowOf = (e: Entry, o: { readonly here: boolean; readonly width: number }): readonly Cell[] => {
  const lead = c(inkOf(o.here ? 'accent' : 'overlay0'), o.here ? ` ${MARK}` : ` ${BLANK}`);
  // The field every row shares, so the branches line up in a column whatever the names beside them are.
  const field = Math.max(1, o.width - CHROME);
  const room = Math.max(1, field - e.branch.length - (e.branch === '' ? 0 : 1));
  const name = c(inkOf(e.dir ? 'text' : 'overlay0'), takeCells(e.dir ? `${e.name}/` : e.name, room));
  const pad = c('plain', ' '.repeat(Math.max(1, field - name.text.length - e.branch.length)));
  return e.branch === '' ? [lead, name] : [lead, name, pad, c(inkOf('mauve'), e.branch)];
};

/** The dialog's own rows: where you are, a blank, then the folders and files — **always** `BROWSE_ROWS` of them,
 *  padded with blanks, so the box is the same twenty rows whether the folder holds two entries or two hundred
 *  (§C11's 76x20). A dialog that changed size as you walked would be a dialog that moved under the pointer.
 *
 *  `at` comes back with the rows: it is the row of the *window*, not the index into the whole list, and the two
 *  part company the moment a folder holds more than twelve entries. The caller draws the dialog's own block on
 *  it, so an absolute index put the block on one folder and the `▸` on another (R20 review). */
export const browseRows = (b: Browse, width: number): { readonly rows: readonly (readonly Cell[])[]; readonly at: number; /** The entry each row stands for — the index into the whole list — or null for the path, the blank, `nothing here` and the padding (M1). */ readonly picks: readonly (number | null)[] } => {
  const shown = ordered(b.entries, b);
  const index = clamp(b.index, shown.length - 1);
  const view = windowed(shown, index);
  const path = b.filtering || b.query !== '' ? `${b.path}    /${b.query}` : b.path;
  const empty: readonly (readonly Cell[])[] = shown.length === 0 ? [[c(inkOf('overlay0'), '  nothing here')]] : [];
  const rows = [...empty, ...view.rows.map((e, i) => rowOf(e, { here: view.from + i === index, width }))];
  const pad = Array.from({ length: Math.max(0, BROWSE_ROWS - rows.length) }, (): readonly Cell[] => []);
  return {
    at: index - view.from,
    rows: [[c(inkOf('subtext0'), ` ${takeCells(path, width - CHROME)}`)], [], ...rows, ...pad],
    picks: [null, null, ...empty.map(() => null), ...view.rows.map((_, i) => view.from + i), ...pad.map(() => null)],
  };
};

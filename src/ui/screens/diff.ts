// The pane you own is the diff (plan.md 31.8). Its job is one question — *should I take this?* — which the live
// pane cannot answer, because the live pane is the worker's account of itself.
//
// Git writes the file list and hunks; the Changes renderer also carries the task's kept report summary and
// row change fact above them. The report is prose, never a replacement for the change being reviewed.
//
// Its shape at 40 columns (36 of field) — **an accordion of files** (the owner, 2026-09-16): every file is a row
// you press, folded until you do, and its change unfolds under its own name.
//
//    4 files · +165 −41                a summary line
//                                      blank
//    src/http/                         the folder on its own row
//    ▸ limiter.ts            +94       a folded file: the glyph, the name, its counts at the field's right edge
//    ▾ upload.ts           +6 −41      an open one …
//      upload.ts:118                   … its hunks under it, indented: the head as `path:line`,
//      − const bucket = new Map()      `−` in fail, `+` in ok, the code lit
//      + import { take } from './limiter.js'
//                                      blank, and the next file
//
// Folder headers mean the path is not repeated on every row, which is what buys room for real code at 36
// columns. `d` opens S9 at full width, because 40 columns is right for *deciding* and wrong for *reading*.
//
// **Rows are laid out only when the window asks for them.** A change of two thousand lines is two thousand rows
// lit token by token; laid out whole it cost seven milliseconds, and the frame, the wheel's room and the hit
// test each laid it out again — every wheel report, every keystroke, every token the worker streamed. The
// document knows its rows by count (`Windowed`, `scroll.ts`) and lays out the slice it is asked for, and the
// one document is kept for as long as the same hunks, folds and width ask for it, so a frame with a pane of
// two thousand rows costs what a frame with a pane of thirty does.
import { between, clipMiddle } from '../paint/lay.js';
import { c, p, row, widthOf, type Cell, type Row, type RowHit } from '../paint/model.js';
import type { ReviewHunk } from '../review.js';
import { codeCols, diffLineRowCount, diffLineRows, langOf, overOf, parseDiffLine, type DiffLine } from './edit-diff.js';
import { GLYPHS } from './parts.js';
import { fileUrl } from '../links.js';
import type { Room, Windowed } from './scroll.js';
import type { Look } from '../caps.js';
import type { Canvas } from './canvas.js';
import type { Rect } from './layout.js';
import { changesFile, changesFoot, changesHead, changesPick, type ChangesView } from './diff-chrome.js';
import { wrapRuns } from './wrap.js';
import { previewRoom, previewRows, startAt } from './diff-preview.js';
import { sameFields } from '../../core/json.js'; import { lockSaid } from '../../core/changes.js';

/** The file rows are indented under their folder by the fold glyph and its space; a file's hunks by the same. */
const INDENT = 2;

const folderOf = (file: string): string => {
  const at = file.lastIndexOf('/');
  return at < 0 ? '' : file.slice(0, at + 1);
};
const nameOf = (file: string): string => file.slice(folderOf(file).length);

type Counted = { readonly file: string; readonly added: number; readonly removed: number };

/** A partial whole-list answer still has file rows, even before any hunks arrive. */
export const emptyChange = (d: { readonly hunks: readonly ReviewHunk[]; readonly files?: readonly Counted[] }): boolean => d.hunks.length === 0 && (d.files?.length ?? 0) === 0;

/** Every file the hunks touch, with its own totals — one row a file, not one a hunk. */
export const filesOf = (hunks: readonly ReviewHunk[]): readonly Counted[] => {
  const by = new Map<string, { added: number; removed: number }>();
  for (const h of hunks) {
    const at = by.get(h.file) ?? { added: 0, removed: 0 };
    by.set(h.file, { added: at.added + h.added, removed: at.removed + h.removed });
  }
  return [...by.entries()].map(([file, n]) => ({ file, ...n }));
};

const countText = (f: Counted): string => `${f.added > 0 ? `+${String(f.added)}` : ''}${f.removed > 0 ? `${f.added > 0 ? ' ' : ''}−${String(f.removed)}` : ''}`;

/** `▸ limiter.ts            +94` — the fold glyph, the name, the counts ending at the field's own right edge. */
/** The name is never sliced (design 286, slice 5): where it does not fit, the `−N` gives way first, a secondary
 *  count, and then the name is cut in its middle so its extension stays — `limiter.ts`, never `limiter`. Each
 *  width is measured once a row: a workspace change lays out thousands of file rows in one build. */
const fileRow = (f: Counted, o: { readonly width: number; readonly open: boolean }): readonly Cell[] => {
  const name = nameOf(f.file);
  const nameCols = widthOf(name);
  const whole = widthOf(countText(f));
  const shown = nameCols > Math.max(1, o.width - INDENT - whole - 1) && f.added > 0 && f.removed > 0 ? { ...f, removed: 0 } : f;
  const counts = shown === f ? whole : widthOf(countText(shown));
  const room = Math.max(1, o.width - INDENT - counts - 1);
  const fit = nameCols <= room ? name : clipMiddle(name, room);
  const used = INDENT + (fit === name ? nameCols : widthOf(fit));
  return [c('t3', `${o.open ? GLYPHS.open : GLYPHS.fold} `), c('t2', fit), p(' '.repeat(Math.max(1, o.width - used - counts))), ...inked(shown)];
};

/** The counts, each in its own ink: what was added is `ok`, what was removed is `fail`. */
const inked = (f: Counted): readonly Cell[] => [
  ...(f.added > 0 ? [c('ok', `+${String(f.added)}`)] : []),
  ...(f.removed > 0 ? [...(f.added > 0 ? [p(' ')] : []), c('fail', `−${String(f.removed)}`)] : []),
];

/** **A hunk's rows** (the owner, 2026-11-28: a long changed line wraps in the narrow pane, `edit-diff.ts diffLineRows`):
 *  its head as `path:line`, then each line on the rows it takes — one for context and for a changed line that fits,
 *  more for one that wraps — by the one diff-line renderer (R7): the sign in its gutter, the code lit, a removed line
 *  muted in fail. Both indented under the file row that opened them. Each row knows the line and the part of it it
 *  is, so the window, the room, the slide and the hit rows all count the same rows. Only context slides (`left`,
 *  2026-09-25): the head, the indent and the sign stay where they are, and a changed line is whole. */
const hunkBlock = (h: ReviewHunk, o: { readonly width: number; readonly repoPath: string | undefined }): Block => {
  const to = o.width - INDENT;
  const look = { lang: langOf(h.file), to, look: 'flat' as const };
  const lines: readonly DiffLine[] = h.lines.map(parseDiffLine);
  const lineAt: number[] = [];
  const partAt: number[] = [];
  lines.forEach((l, j) => {
    for (let k = 0; k < diffLineRowCount(l, to); k += 1) {
      lineAt.push(j);
      partAt.push(k);
    }
  });
  // A wrapped line is laid out once, the first time the window asks for one of its rows.
  const laid = new Map<number, readonly (readonly Cell[])[]>();
  const rowsOfLine = (j: number, left: number): readonly (readonly Cell[])[] => {
    const l = lines[j] ?? { sign: ' ' as const, text: '' };
    if (l.sign === ' ') return diffLineRows(l, { ...look, from: left });
    const kept = laid.get(j) ?? diffLineRows(l, look);
    laid.set(j, kept);
    return kept;
  };
  const head = [p(' '.repeat(INDENT)), linked(c('t4', `${nameOf(h.file)}:${String(h.at)}`), o.repoPath, h.file, h.at)];
  return {
    n: lineAt.length + 1,
    row: (i, left) => (i === 0 ? head : [p(' '.repeat(INDENT)), ...(rowsOfLine(lineAt[i - 1] ?? 0, left)[partAt[i - 1] ?? 0] ?? [])]),
    // How far a row runs past the field: its context's overflow (a changed line wraps), measured once a line and kept —
    // the window asks on every frame, and a minified line is thousands of columns. A head never runs past; it is cut.
    over: overKept(lines, lineAt, to),
    hits: [{ kind: 'file', file: h.file }, ...lineAt.map(() => null)],
  };
};

const overKept = (lines: readonly DiffLine[], lineAt: readonly number[], to: number): ((i: number) => number) => {
  const kept: number[] = [];
  return (i) => {
    if (i === 0) return 0;
    const j = lineAt[i - 1] ?? 0;
    kept[j] ??= overOf(lines[j] ?? { sign: ' ', text: '' }, to);
    return kept[j];
  };
};

/** The head as a link to the file at that line (T18 row 7), where the folder is known to make one. */
const linked = (cell: Cell, repoPath: string | undefined, file: string, line: number): Cell => (repoPath === undefined ? cell : { ...cell, link: fileUrl(repoPath, file, line) });

/** A run of rows the document knows by count: what each row is when asked — its code slid `left` columns —
 *  how many columns it runs past the field, and what the pointer gets on it. */
type Block = { readonly n: number; readonly row: (i: number, left: number) => readonly Cell[]; readonly over: (i: number) => number; readonly hits: readonly (RowHit | null)[] };

const NEVER_OVER = (): number => 0;
const one = (cells: readonly Cell[], hit: RowHit | null = null): Block => ({ n: 1, row: () => cells, over: NEVER_OVER, hits: [hit] });

/** The change as a document the pane windows: how many rows, the row a file's change begins on, the rows each
 *  open hunk's head landed on (what the pane's `n/m` counts — hunks whose head is in the window), and what each
 *  row stands for to the pointer. Only `lines.slice` lays anything out. */
export type DiffDoc = {
  readonly lines: Windowed<readonly Cell[]>;
  /** The same rows with every line's code slid `left` columns out past the left edge (2026-09-25). */
  readonly slid: (left: number) => Windowed<readonly Cell[]>;
  /** How many columns the widest line from `from` to `to` runs past the field: how far the window can slide,
   *  and 0 where everything in it fits — then nothing slides at all. */
  readonly over: (from: number, to: number) => number;
  /** The columns a line's code has in a row of this layout: what the indent and the gutter leave. */
  readonly code: number;
  readonly hits: readonly (RowHit | null)[];
  readonly heads: readonly { readonly at: number; readonly file: string }[];
  /** The row a file's own row is on — where its change begins — or null when git has no hunk for it yet. */
  readonly rowOf: (file: string) => number | null;
};

/** Which files are open, keyed `task:file` the way a worker's call folds are (`Ui.callFolds`): absent is folded. */
export type DiffFolds = Readonly<Record<string, boolean>>;
export const foldKey = (task: string, file: string): string => `${task}:${file}`;

/** What the document is laid out to: the field's width, the task, the folds — and the folder that makes a hunk's
 *  head a link (T18 row 7). */
type Layout = {
  readonly width: number;
  readonly task: string;
  readonly folds: DiffFolds;
  readonly repoPath?: string;
  /** Every changed file, as git counts it, and the ones `hunks` is whole for (2026-09-24, #83). The rows and the
   *  summary are the list's, so a change too big to send at once is still counted whole; an open file whose
   *  hunks have not come yet reads `loading…` for its one row. Absent, the hunks are the whole change. */
  readonly files?: readonly Counted[];
  readonly loaded?: readonly string[];
  readonly fileErrors?: Readonly<Record<string, string>> | undefined;
  /** The lock files the change holds, said under the summary and never listed (`changes.ts lockSaid`). */
  readonly quiet?: readonly Counted[] | undefined;
};

/** Under an open file with no hunks: still on its way, or a change with no lines (a binary, a mode). */
const LOADING = 'loading…';
const NO_LINES = 'no lines to show — binary or mode only';

/** Each file's hunks, grouped once: a filter per open file was files × hunks on every layout. */
const grouped = (hunks: readonly ReviewHunk[]): ReadonlyMap<string, readonly ReviewHunk[]> => {
  const byFile = new Map<string, ReviewHunk[]>();
  for (const h of hunks) {
    const list = byFile.get(h.file);
    if (list === undefined) byFile.set(h.file, [h]);
    else list.push(h);
  }
  return byFile;
};

/** The summary's cells up to its `+N`: the space and the `−N` after it are the last two. */
const SHED_REMOVED = 3;

/** A whole change in three numbers: how many files git counted, and the lines put in and taken out of them all. */
export type ChangeTotals = { readonly files: number; readonly added: number; readonly removed: number };

/** The totals of the list git counted. */
export const totalsOf = (files: readonly Counted[]): ChangeTotals => ({ files: files.length, added: files.reduce((n, f) => n + f.added, 0), removed: files.reduce((n, f) => n + f.removed, 0) });

/** `4 files · +165 −41`: the whole change — the pane's summary, and the facts under a decision to merge it
 *  (`offer-card.ts`). Short of room the `−N` gives way whole, as a file row's does (design 286, slice 5): 80x24 drew
 *  `2 files · +100 −4`, a count cut into another number. */
export const changeCells = (t: ChangeTotals, width: number): readonly Cell[] => {
  const all = [c('t2', `${String(t.files)} file${t.files === 1 ? '' : 's'}`), c('t4', ' · '), c('ok', `+${String(t.added)}`), p(' '), c('fail', `−${String(t.removed)}`)];
  return widthOf(all.map((cell) => cell.text).join('')) <= width ? all : all.slice(0, SHED_REMOVED);
};

/** Under an open file: its hunks, or the one row that says why there are none yet. */
const opened = (file: string, mine: readonly ReviewHunk[], loaded: ReadonlySet<string> | null, o: Layout): readonly Block[] => {
  const error = o.fileErrors?.[file];
  if (error !== undefined) return wrapRuns([c('fail', error)], Math.max(1, o.width - INDENT)).map((cells) => one([p(' '.repeat(INDENT)), ...cells]));
  if (mine.length === 0) return [one([p(' '.repeat(INDENT)), c('t4', loaded === null || loaded.has(file) ? NO_LINES : LOADING)])];
  return mine.map((h) => hunkBlock(h, { width: o.width, repoPath: o.repoPath }));
};

/** Each row `from` to `to` of a run of blocks, visited only for that window. The block the window opens in is
 *  found by halving (`diff-preview.ts startAt`), not by walking from the top: a workspace diff is thousands of blocks, and the wheel asks
 *  for a window on every report — a walk made the bottom of the change the slowest place to scroll. */
const walkOf = (blocks: readonly Block[]): ((from: number, to: number, visit: (b: Block, i: number) => void) => void) => {
  const starts: number[] = [];
  let at = 0;
  for (const b of blocks) {
    starts.push(at);
    at += b.n;
  }
  return (from, to, visit) => {
    for (let k = startAt(starts, Math.max(0, from)); k < blocks.length && (starts[k] ?? 0) < to; k += 1) {
      const b = blocks[k];
      const start = starts[k] ?? 0;
      if (b === undefined) break;
      for (let i = Math.max(0, from - start); i < b.n && start + i < to; i += 1) visit(b, i);
    }
  };
};

/** The rows of a document of `length` rows, laid out when the window asks, their code slid `left` columns. */
const rowsOf = (walk: ReturnType<typeof walkOf>, length: number, left: number): Windowed<readonly Cell[]> => ({
  length,
  slice: (from, to) => {
    const out: (readonly Cell[])[] = [];
    walk(from, to, (b, i) => out.push(b.row(i, left)));
    return out;
  },
});

/** The widest overflow from `from` to `to`. */
const overIn = (walk: ReturnType<typeof walkOf>): ((from: number, to: number) => number) => (from, to) => {
  let most = 0;
  walk(from, to, (b, i) => {
    most = Math.max(most, b.over(i));
  });
  return most;
};

/** The line under the summary for the change's lock files (`changes.ts lockSaid`), none where it holds none — wrapped as
 *  the changed lines are, never cut (walk 3, 2026-11-28: "and package-lock.json — a lock file, not…"). */
const locksBlock = (o: Layout): readonly Block[] => {
  const locks = lockSaid(o.quiet ?? []);
  return locks === '' ? [] : wrapRuns([c('t3', locks)], Math.max(1, o.width)).map((cells) => one(cells));
};

const build = (hunks: readonly ReviewHunk[], o: Layout): DiffDoc => {
  const files = o.files ?? filesOf(hunks);
  const byFile = grouped(hunks);
  const loaded = o.loaded === undefined ? null : new Set(o.loaded);
  // The row under the summary is its gap and says nothing: a file's `▸` or `▾` is its fold, and the keys are `?`'s to
  // tell (design 286, slice 4 — it was `click a file to open · ^G hunk by hunk`, task row 107).
  const blocks: Block[] = [one(changeCells(totalsOf(files), o.width)), ...locksBlock(o), one([])];
  const heads: { readonly at: number; readonly file: string }[] = [];
  const rows = new Map<string, number>();
  // The row the next block begins on: the count so far, kept as the blocks are laid down.
  let length = blocks.length;
  const push = (b: Block): void => {
    if (b.hits[0]?.kind === 'file') heads.push({ at: length, file: b.hits[0].file });
    blocks.push(b);
    length += b.n;
  };
  let folder: string | null = null;
  for (const f of files) {
    const here = folderOf(f.file);
    if (here !== folder) push(one([c('t3', here === '' ? './' : here)]));
    folder = here;
    const open = o.folds[foldKey(o.task, f.file)] === true;
    rows.set(f.file, length);
    push(one(fileRow(f, { width: o.width, open }), { kind: 'fold', file: f.file, open }));
    if (!open) continue;
    for (const b of opened(f.file, byFile.get(f.file) ?? [], loaded, o)) push(b);
    push(one([]));
  }
  const walk = walkOf(blocks);
  return { lines: rowsOf(walk, length, 0), slid: (left) => rowsOf(walk, length, left), over: overIn(walk), code: codeCols(o.width - INDENT), hits: blocks.flatMap((b) => b.hits), heads, rowOf: (file) => rows.get(file) ?? null };
};

/** The one document, kept while the same hunks, folds, width and task ask for it: the frame, the wheel's room
 *  and the hit test each ask on every report, and they must read one layout (R7) — and read it for free. */
let kept: { readonly hunks: readonly ReviewHunk[]; readonly o: Layout; readonly doc: DiffDoc } | null = null;

/** The same layout, field by field: every field it is read by, so a new one cannot be missed by the cache. */
const sameLayout = (a: Layout, b: Layout): boolean => sameFields(a, b) && sameFields(b, a);

export const diffDoc = (hunks: readonly ReviewHunk[], o: Layout): DiffDoc => {
  if (kept !== null && kept.hunks === hunks && sameLayout(kept.o, o)) return kept.doc;
  kept = { hunks, o, doc: build(hunks, o) };
  return kept.doc;
};

type ChangeEntry = { readonly file: Counted | null; readonly folder: string };
type ChangeIndex = { readonly entries: readonly ChangeEntry[]; readonly at: ReadonlyMap<string, number>; readonly hunks: ReadonlyMap<string, readonly ReviewHunk[]> };
let keptChanges: { readonly files: ChangesView['files']; readonly hunks: ChangesView['hunks']; readonly index: ChangeIndex } | null = null;

/** Like diffDoc, index a held change once; selection, width and paint ticks only read the visible window. */
const changesIndex = (v: ChangesView): ChangeIndex => {
  if (keptChanges !== null && keptChanges.files === v.files && keptChanges.hunks === v.hunks) return keptChanges.index;
  const files = v.files ?? filesOf(v.hunks);
  const entries: ChangeEntry[] = [];
  const at = new Map<string, number>();
  let folder: string | null = null;
  for (const file of files) {
    const here = folderOf(file.file);
    if (here !== folder) entries.push({ file: null, folder: here });
    at.set(file.file, entries.length);
    entries.push({ file, folder: here });
    folder = here;
  }
  const index = { entries, at, hunks: grouped(v.hunks) };
  keptChanges = { files: v.files, hunks: v.hunks, index };
  return index;
};

/** The folder list is a window too: a folder header must never displace the selected file. */
const changesList = (v: ChangesView, o: { readonly width: number; readonly room: number; readonly look: Look }): readonly Row[] => {
  const index = changesIndex(v);
  const at = index.at.get(v.selected ?? '') ?? -1;
  const top = Math.max(0, Math.min(at, at - o.room + LIST_HEADROOM));
  const shown = index.entries.slice(top, top + o.room);
  if (top > 0 && shown[0]?.file !== null && shown[0] !== undefined && shown[0].file.file !== v.selected) shown.splice(0, 1, { file: null, folder: shown[0].folder });
  const viewed = new Set(v.viewed);
  return shown.map((entry) => {
    if (entry.file === null) return row('none', [p(' '), c('t3', entry.folder || './')]);
    const selected = entry.file.file === v.selected;
    const cells = changesFile(entry.file, { width: o.width, selected, viewed: viewed.has(entry.file.file) });
    const r = selected ? changesPick(cells, o.width, o.look) : row('none', cells);
    return { ...r, hit: { kind: 'file', file: entry.file.file } };
  });
};
const LIST_HEADROOM = 2;
const MIN_PREVIEW = 3;
const BODY_GAPS = 2;
const LIST_SHARE = 2;

const changesEmpty = (v: ChangesView): Row => {
  const loading = v.selected !== null && v.loaded !== undefined && !v.loaded.includes(v.selected);
  return row('none', [p(' '), c('t4', v.selected === null ? 'no changes' : loading ? LOADING : NO_LINES)]);
};
/** Window the existing reader's hunks on the rows their lines take (`diff-preview.ts`); never lay out an entire open
 *  file or parse a second diff. */
const changesHunk = (v: ChangesView, width: number, room: number): readonly Row[] => {
  const selected = v.selected ?? '';
  const error = v.fileErrors?.[selected];
  if (error !== undefined) return wrapRuns([c('fail', error)], Math.max(1, width - 1)).slice(0, room).map((cells) => row('none', [p(' '), ...cells]));
  const mine = changesIndex(v).hunks.get(selected) ?? [];
  if (mine.length === 0) return [changesEmpty(v)].slice(0, room);
  return previewRows(mine, { top: v.hunkTop ?? 0, room, width, left: v.left ?? 0 });
};

/** A first-wave renderer only: the caller supplies state and the *inside* rect, on either board-pane tab.
 *  No store, git or fetch lives on the paint path. Nothing outside the rectangle is written or cleared. */
const changesLayout = (rect: Rect, v: ChangesView, look: Look) => {
  const head = changesHead(v, rect.w);
  if (v.empty !== undefined) return { head, foot: [], list: [], previewRoom: 0 };
  const foot = changesFoot(rect.w);
  const bodyRoom = Math.max(0, rect.h - head.length - foot.length - BODY_GAPS);
  const list = changesList(v, { width: rect.w, room: Math.max(0, Math.min(Math.ceil(bodyRoom / LIST_SHARE), bodyRoom - MIN_PREVIEW)), look });
  return { head, foot, list, previewRoom: Math.max(0, bodyRoom - list.length) };
};

export const changesRoom = (rect: Rect, v: ChangesView, look: Look): Room => {
  const shown = changesLayout(rect, v, look).previewRoom;
  const { total, wide } = previewRoom(changesIndex(v).hunks.get(v.selected ?? '') ?? [], { top: v.hunkTop ?? 0, room: shown, width: rect.w });
  return { total, shown, ...(wide > 0 && v.fileErrors?.[v.selected ?? ''] === undefined ? { wide } : {}) };
};

export const drawChanges = (canvas: Canvas, rect: Rect, v: ChangesView, look: Look): void => {
  if (rect.w <= 0 || rect.h <= 0) return;
  const { head, foot, list, previewRoom } = changesLayout(rect, v, look);
  const rows = [...head, ...(v.empty ?? [...list, row('none', []), ...changesHunk(v, rect.w, previewRoom)])];
  const footAt = Math.max(0, rect.h - foot.length);
  canvas.ground(rect, 'none');
  for (let y = 0; y < rect.h; y += 1) {
    canvas.put(rect.x, rect.y + y, [p(' '.repeat(rect.w))], rect.w);
    const r = y >= footAt ? foot[y - footAt] : rows[y];
    if (r === undefined) continue;
    canvas.ground({ x: rect.x, y: rect.y + y, w: rect.w, h: 1 }, r.surface);
    canvas.put(rect.x, rect.y + y, between(r.cells, 0, rect.w), rect.w);
    if (r.hit !== undefined) canvas.hit(rect.y + y, { ...r.hit, span: { from: rect.x, to: rect.x + rect.w } });
  }
};

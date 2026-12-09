// F1 — files (§0e 13.8): a tree you filter by typing, and the file under the cursor previewed beside it — code
// through the same highlighter the replies use, a PNG as a picture. Enter puts `@path` in the composer; nothing
// here opens an editor or a browser, which is the point.
import { basename, extname } from 'node:path';
import { build, clipWords, takeCells, tailCells } from '../paint/lay.js';
import { highlight } from '../paint/code.js';
import { c, owned, p, widthOf, type Cell, type Row, type Screen } from '../paint/model.js';
import { keysFooter, rightAt, type Hint } from './parts.js';

/** What the preview holds: text with its numbering, or a picture already rendered to cells. */
export type PreviewView = {
  readonly path: string;
  readonly lines: readonly string[];
  readonly total: number;
  readonly note: string;
  /** Rows of braille or blocks when the file is an image; the terminal may also draw the real image over them. */
  readonly picture: readonly string[] | null;
};

export type Files = {
  readonly repo: string;
  readonly query: string;
  /** The paths that match the query, in rank order. */
  readonly matches: readonly string[];
  readonly total: number;
  readonly index: number;
  readonly preview: PreviewView | null;
  /** Why the file under the cursor has no preview, in the daemon's own words. `repo.read` already answers a
   *  different sentence for each — `is a named pipe, not a file to read`, `points outside the repo`,
   *  `no such file` — and every one of them was thrown away on the way here, so a denied file, a corrupt one and
   *  a missing one all drew the same empty `nothing under the cursor` (bugs.md open #10, 2026-09-05, R17: name
   *  the thing and the way out). Absent while the read is still in flight, which is the one case that sentence
   *  was ever true for. */
  readonly failure?: { readonly path: string; readonly says: string };
  readonly width: number;
  readonly rows: number;
};

/** Where the preview starts; the tree gets the columns before it. */
export const PREVIEW_AT = 40;
/** The bar, a space, and the gap before the preview. */
const TREE_GAP = 3;
const TREE_WIDTH = PREVIEW_AT - TREE_GAP;
const GUTTER = 4;
const CHROME = 4;
const HALF = 2;

/** The room the preview has beside the tree: for rendering a picture into cells, and for the head above it. */
export const previewColumns = (width: number): number => Math.max(HALF, width - PREVIEW_AT - HALF);

const LANGS: Readonly<Record<string, string>> = { '.ts': 'ts', '.tsx': 'ts', '.js': 'js', '.jsx': 'js', '.mts': 'ts', '.json': 'json', '.md': 'md', '.py': 'py', '.rs': 'rs', '.go': 'go', '.sh': 'sh', '.yml': 'yaml', '.yaml': 'yaml', '.toml': 'toml', '.css': 'css', '.html': 'html' };

const FILES_KEYS: readonly Hint[] = [
  { key: 'type', label: 'filter' },
  { key: '↑↓', label: 'move' },
  { key: 'enter', label: 'mention' },
  { key: 'pgup pgdn', label: 'preview' },
  { key: 'esc', label: 'back' },
];

/** A path cut to a room, losing its *head*: the tail is what names a file, and a cut that keeps the head names
 *  nothing — `note…2026-08-26-…md` (R27 pass). In cells, so the cut and the room are the same measurement. */
const pathTail = (text: string, room: number): string => (widthOf(text) <= room ? text : `…${tailCells(text, Math.max(0, room - 1))}`);

/** `src/ui/app.tsx` → the directory in the quiet ink, the name in the reading ink, and never wider than the tree's
 *  own column. Every cut here is measured in terminal cells rather than JavaScript code units: a CJK name is one
 *  code unit and two cells per character, so `src/日本語のとても長いファイル名前でありますここまで.ts` filled 62
 *  columns of a 37-column tree and carried the preview 23 columns to the right of where the rows above it put it —
 *  the two-column layout gone, on one file (bugs.md open #10, 2026-09-05). The width kernel in `core/width.ts` is
 *  the only measurement this screen may use for that (R7); the builder already lays out against it. */
const treeCells = (path: string, { focused }: { readonly focused: boolean }): readonly Cell[] => {
  const name = basename(path);
  const dir = path.slice(0, path.length - name.length);
  const room = TREE_WIDTH - Math.min(widthOf(name), TREE_WIDTH - GUTTER);
  const shown = pathTail(dir, room);
  return [c(focused ? 't3' : 't4', shown), c(focused ? 't1' : 't2', takeCells(name, Math.max(GUTTER, TREE_WIDTH - widthOf(shown))))];
};

/** A window of the matches around the cursor, so the cursor stays in view on a long list. */
const windowOf = (matches: readonly string[], index: number, rows: number): { readonly from: number; readonly shown: readonly string[] } => {
  const from = Math.max(0, Math.min(index - Math.floor(rows / HALF), matches.length - rows));
  return { from: Math.max(0, from), shown: matches.slice(Math.max(0, from), Math.max(0, from) + rows) };
};

const langOf = (path: string): string => LANGS[extname(path)] ?? '';

/** One preview line: its number ghosted, then the code coloured — or one row of the picture. */
const previewCells = (v: PreviewView, i: number, width: number): readonly Cell[] => {
  if (v.picture !== null) return i < v.picture.length ? [c('meter', v.picture[i] ?? '')] : [];
  const line = v.lines[i];
  if (line === undefined) return [];
  const room = Math.max(1, width - PREVIEW_AT - GUTTER - 1);
  return [c('t4', String(i + 1).padStart(GUTTER)), p(' '), ...highlight(takeCells(line, room), langOf(v.path))];
};

const header = (v: Files): Row =>
  rightAt(build('raise').put('plain', ' ').put('t1', 'files').put('plain', '  ').put('t3', v.repo).put('plain', '   ').put('t2', v.query === '' ? '' : v.query).put('t4', v.query === '' ? 'type to filter' : '▌'), [c('t3', `${String(v.matches.length)} of ${String(v.total)}`)], 'raise', v.width - 1);

/** The head above the preview: the file, then the one thing there is to say about it — `400 lines · 12 kB`, or
 *  why there is no preview. The sentence takes the room it needs and the path takes what is left, and the path is
 *  dropped rather than shortened to a stub, because the path is already on the tree row the cursor is sitting on
 *  and the sentence is nowhere else. Both are cut to the preview's own room: at eighty columns that room is
 *  thirty-eight cells, and a reason is a sentence — uncut, it ran off the right of the terminal. */
const headCells = (path: string, says: string, room: number): readonly Cell[] => {
  const sentence = clipWords(says, room);
  const left = room - widthOf(sentence) - HALF;
  return left < GUTTER ? [c('t4', sentence)] : [c('t1', pathTail(path, left)), p('  '), c('t4', sentence)];
};

/** `nothing under the cursor` is true of an empty list and of nothing else. A file the daemon refused to read is
 *  something under the cursor, and it now says which one and why (bugs.md open #10, 2026-09-05). */
const previewHead = (v: Files): readonly Cell[] => {
  const room = previewColumns(v.width);
  if (v.preview !== null) return headCells(v.preview.path, v.preview.note, room);
  return v.failure === undefined ? [c('t4', 'nothing under the cursor')] : headCells(v.failure.path, v.failure.says, room);
};

/** One body row: the tree entry on the left (the cursor's row raised), the preview's line on the right. */
const bodyRow = (v: Files, o: { readonly i: number; readonly path: string | undefined; readonly focused: boolean }): Row => {
  const b = build(o.focused ? 'focus' : 'base').put('plain', ' ');
  if (o.focused) b.put('bar', '▌').put('plain', ' ');
  else b.pad(HALF);
  for (const cell of o.path === undefined ? [] : treeCells(o.path, { focused: o.focused })) b.put(cell.ink, cell.text);
  b.at(PREVIEW_AT);
  for (const cell of o.i === 0 ? previewHead(v) : v.preview === null ? [] : previewCells(v.preview, o.i - 1, v.width)) b.put(cell.ink, cell.text);
  return o.path === undefined ? b.row() : owned(b.row(), { kind: 'task', id: `file:${o.path}` });
};

/** F1: the tree on the left, the preview on the right, one row at a time so a row is one Ink line. */
export const filesScreen = (v: Files): Screen => {
  const body = Math.max(1, v.rows - CHROME);
  const { from, shown } = windowOf(v.matches, v.index, body);
  const rows = Array.from({ length: body }, (_, i) => bodyRow(v, { i, path: shown[i], focused: from + i === v.index && shown[i] !== undefined }));
  return { id: 'F1', name: 'briefy — files', rows: [header(v), ...rows, ...keysFooter(FILES_KEYS)] };
};

/** The paths that match, best first: every character of the query in order, an exact substring ranked above. */
export const matchFiles = (files: readonly string[], query: string): readonly string[] => {
  const q = query.toLowerCase();
  if (q === '') return files;
  const scored = files.flatMap((path) => {
    const t = path.toLowerCase();
    if (t.includes(q)) return [{ path, score: 0 }];
    let at = -1;
    for (const ch of q) {
      at = t.indexOf(ch, at + 1);
      if (at < 0) return [];
    }
    return [{ path, score: 1 }];
  });
  return scored.sort((a, b) => a.score - b.score || a.path.length - b.path.length).map((s) => s.path);
};

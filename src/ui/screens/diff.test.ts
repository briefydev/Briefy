// The pane you own is the diff (plan.md 31.8): a summary, then the files by folder as an accordion — each row
// folded until pressed, its change under its own name once it is. Counts of cells, and the one rule that matters
// — nothing here can come from anywhere but git.
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { weighed } from '../../harness/speed-fixture.js';
import { changesRoom, diffDoc, foldKey, type DiffFolds } from './diff.js';
import { previewRows } from './diff-preview.js';
import type { ReviewHunk } from '../review.js';
import { interpret } from '../../core/vt-fixture.js';
import { CHANGES, CHANGES_CASES as CASES, CHANGES_SIZES as SIZES, changesFrame, DIFF_HUNKS as HUNKS } from './diff-fixture.js';
import { cellAt, renderGrid, type Grid } from '../../engine/grid.js';
import { paintOf, surfaceBackground } from '../paint/paint.js';
import type { Rect } from './layout.js';
import { emit } from '../../engine/emit.js';
import { movedCell } from '../paint/moving.js';

const reads = vi.hoisted(() => ({ git: vi.fn(), store: vi.fn() }));
vi.mock('../../workers/worktree.js', () => ({ gitIn: reads.git }));
vi.mock('../../memory/db.js', () => ({ openDb: reads.store, openDbReading: reads.store }));
vi.mock('../../memory/store.js', () => ({ openStore: reads.store, taskRows: reads.store }));

type Said = readonly { readonly text: string }[];
const said = (cells: Said): string => cells.map((cell) => cell.text).join('');
const text = (doc: { readonly lines: { readonly length: number; readonly slice: (a: number, b: number) => readonly Said[] } }): readonly string[] => doc.lines.slice(0, doc.lines.length).map(said);

const FIELD = 36;
const LOOK_CLAY = { theme: 'clay', depth: 'truecolor' } as const;
const TASK = '4';
const NONE: DiffFolds = {};
const UPLOAD: DiffFolds = { [foldKey(TASK, 'src/http/upload.ts')]: true };
const doc = (folds: DiffFolds = NONE, hunks: readonly ReviewHunk[] = HUNKS) => diffDoc(hunks, { width: FIELD, task: TASK, folds });

describe('the diff, at forty columns, every file folded', () => {
  const rows = text(doc());

  // Design #286, slice 4: a file's `▸` is its fold, so the row under the summary says no `click a file to open`, at
  // any width — it is the summary's gap, and no row below it moved.
  it('opens with a summary of the whole change, and the gap under it says nothing at any width', () => {
    expect(rows[0]).toBe('3 files · +104 −41');
    expect(rows[1]).toBe('');
    const all = Object.fromEntries(['src/http/limiter.ts', 'src/http/upload.ts', 'docs/deps.md'].map((file) => [foldKey(TASK, file), true]));
    expect(text(doc(all))[1]).toBe('');
    const at = (width: number): string | undefined => text(diffDoc(HUNKS, { width, task: TASK, folds: NONE }))[1];
    expect([at(60), at(24), at(14), at(8)]).toEqual(['', '', '', '']);
    expect(rows.some((row) => /click|hunk by hunk/u.test(row))).toBe(false);
  });

  it('says a folder once, at the head of its own group, and folds the files under it', () => {
    expect(rows.slice(2, 5)).toEqual(['src/http/', expect.stringContaining('▸ limiter.ts'), expect.stringContaining('▸ upload.ts')]);
    expect(rows[5]).toBe('docs/');
    expect(rows.join('')).not.toContain('src/http/limiter.ts');
  });

  // Numbers in columns (section 12, decision 5): every count ends at the field's own right edge, so two files
  // compare by eye without being read.
  it('ends every count at one column, the field’s own edge', () => {
    for (const at of [3, 4, 6]) expect((rows[at] ?? '').trimEnd()).toHaveLength(FIELD);
    expect(rows[3]?.trimEnd().endsWith('+94')).toBe(true);
    expect(rows[4]?.trimEnd().endsWith('+6 −41')).toBe(true);
  });

  // The owner, 2026-09-16: the pane opened on the whole change and could not be scrolled. Folded, it is the list
  // of files and nothing under any of them — no hunk head, no line, no head to count.
  it('lays out no hunk at all, and counts no head', () => {
    expect(rows).toHaveLength(7);
    expect(rows.join('\n')).not.toContain(':118');
    expect(doc().heads).toEqual([]);
  });

  it('every file row folds its file to the pointer, and the rest name nothing', () => {
    expect(doc().hits.map((h) => (h === null ? '' : h.kind === 'fold' ? `${h.open ? 'open' : 'shut'} ${h.file}` : h.kind))).toEqual(['', '', '', 'shut src/http/limiter.ts', 'shut src/http/upload.ts', '', 'shut docs/deps.md']);
  });
});

describe('a file pressed open', () => {
  const opened = doc(UPLOAD);
  const rows = text(opened);

  it('unfolds its hunks under its own row, each headed by its line, indented, and a blank row after them', () => {
    expect(rows[4]).toContain('▾ upload.ts');
    expect(rows[5]).toBe('  upload.ts:118');
    // A changed line too long for the field goes on under its own code (the owner, 2026-11-28); context is cut.
    expect(rows.slice(6, 10).map((r) => r.trimEnd())).toEqual(['    − const bucket = new Map()', '    + import { take } from', "      './limiter.js'", '      export const upload = () => t…']);
    expect(rows[10]).toBe('');
    expect(rows[11]).toBe('docs/');
    // The other files stay folded.
    expect(rows.join('\n')).not.toContain('limiter.ts:1');
  });

  it('says where the open hunk’s head landed, and where each file’s change begins', () => {
    expect(opened.heads).toEqual([{ at: 5, file: 'src/http/upload.ts' }]);
    expect(opened.rowOf('src/http/upload.ts')).toBe(4);
    expect(opened.rowOf('src/http/limiter.ts')).toBe(3);
    expect(opened.rowOf('src/nope.ts')).toBeNull();
  });

  it('the head names its file to the pointer, the row folds it, the lines name nothing', () => {
    expect(opened.hits[4]).toEqual({ kind: 'fold', file: 'src/http/upload.ts', open: true });
    expect(opened.hits[5]).toEqual({ kind: 'file', file: 'src/http/upload.ts' });
    expect(opened.hits.slice(6, 10)).toEqual([null, null, null, null]);
  });

  it('a change with one file says so in the singular', () => {
    expect(text(doc(NONE, HUNKS.slice(0, 1)))[0]).toBe('1 file · +94 −0');
  });
});

// 0% degradation (the owner, 2026-09-16): a change of thousands of lines is laid out only where the window is.
describe('the document lays a row out only when asked', () => {
  const big: readonly ReviewHunk[] = [{ index: 0, file: 'src/a.ts', added: 5000, removed: 0, at: 1, lines: Array.from({ length: 5000 }, (_, i) => `+const v${String(i)} = ${String(i)}`) }];
  const folds: DiffFolds = { [foldKey(TASK, 'src/a.ts')]: true };

  it('knows its length without laying anything out, and slices a window from the middle', () => {
    const d = doc(folds, big);
    expect(d.lines.length).toBe(2 + 1 + 1 + 1 + 5000 + 1);
    const window = d.lines.slice(2000, 2003).map(said);
    expect(window).toHaveLength(3);
    expect(window[0]?.trimEnd()).toBe('    + const v1995 = 1995');
  });

  it('is one document for the same hunks, folds and width — the frame, the room and the hit test read one layout', () => {
    expect(doc(folds, big)).toBe(doc(folds, big));
    expect(doc(NONE, big)).not.toBe(doc(folds, big));
  });
});

// The lines are drawn by the one renderer the worker pane's edit uses (`edit-diff.ts`, R7) — the sign in a
// gutter of its own, the code lit — with one difference the pane forces: its rows have no ground of their own,
// so a removed line carries the fail ink itself rather than a red field.
describe('the lines of a hunk', () => {
  const rows = doc(UPLOAD).lines.slice(0, 12);
  const rowOf = (needle: string) => rows.find((r) => said(r).includes(needle)) ?? [];
  const inked = (r: readonly { readonly ink: string; readonly text: string }[]) => r.filter((cell) => cell.text.trim() !== '');

  it('draws an added line behind a `+` gutter, its code lit by the one colourer', () => {
    const r = rowOf('import { take }');
    expect(said(r)).toMatch(/^ {4}\+ import/u);
    expect(r.some((cell) => cell.ink === 'kw' && cell.text === 'import')).toBe(true);
    // At this width the line wraps, and its string is lit on the row it went on to.
    expect(rowOf("'./limiter.js'").some((cell) => cell.ink === 'str')).toBe(true);
  });

  it('draws a removed line behind a `−` gutter, muted in the fail ink: there is no red ground here to say it', () => {
    const r = rowOf('− const bucket');
    expect(said(r)).toBe('    − const bucket = new Map()');
    expect(inked(r).every((cell) => cell.ink === 'fail')).toBe(true);
  });

  it('draws a context line with no sign, in the quiet ink', () => {
    const r = rowOf('export const upload');
    expect(said(r)).toMatch(/^ {6}export const upload/u);
    expect(inked(r).every((cell) => cell.ink === 't3')).toBe(true);
  });

  // The owner, 2026-11-28: a long changed line wraps in the narrow pane, whole; context stays one row, cut.
  it('wraps a long changed line whole under its own gutter, cuts only context, and never runs past the field', () => {
    const added = `x = ${'word '.repeat(14)}end`;
    const long = doc({ [foldKey(TASK, 'a.ts')]: true }, [{ index: 0, file: 'a.ts', added: 1, removed: 0, at: 1, lines: [`+${added}`, ` ${'c'.repeat(80)}`] }]);
    const all = text(long);
    const at = all.findIndex((r) => r.startsWith('    + x ='));
    const wrapped = all.slice(at).filter((r) => r.includes('word') || r.includes('end'));
    expect([wrapped.length > 1, wrapped.slice(1).every((r) => r.startsWith('      '))]).toEqual([true, true]);
    expect(wrapped.map((r) => r.slice('    + '.length)).join('')).toBe(added);
    expect(all.find((r) => r.includes('ccc'))).toMatch(/^ {6}c+…$/u);
    expect(all.every((r) => r.length <= FIELD)).toBe(true);
    // Every row the line takes is a row the pointer and the slide count: the head names the file, the rest nothing.
    expect([long.hits.length, long.over(at, at + wrapped.length)]).toEqual([all.length, 0]);
    expect(long.hits.filter((hit) => hit?.kind === 'file')).toHaveLength(1);
  });
});

// The same in the Changes tab, `d`'s own pane: its preview counts the rows its lines take, so it scrolls through a
// wrapped line a row at a time and its room is the rows, never the lines.
describe('the Changes preview of a long changed line', () => {
  const line = `+[ "$(slug '  Trim me  ')" = trim-me ] || { echo "trim failed: got $(slug '  Trim me  ')"; exit 1; }`;
  const view = { ...CHANGES, hunks: [{ index: 0, file: 'test/slug.sh', added: 1, removed: 0, at: 4, lines: [' # trims', line] }], files: [{ file: 'test/slug.sh', added: 1, removed: 0 }], selected: 'test/slug.sh' };
  const rect = { x: 30, y: 1, w: 48, h: 28 };
  const preview = (top: number, room = 10): readonly string[] => previewRows(view.hunks, { top, room, width: rect.w, left: 0 }).map((r) => said(r.cells));

  it('lays the line on as many rows as it takes, every character kept, and scrolls by rows', () => {
    const rows = preview(0);
    expect(rows[1]?.startsWith('  + [')).toBe(true);
    expect(rows.slice(1).map((r) => r.slice(4)).join('')).toBe(line.slice(1));
    expect(rows.slice(2).every((r) => r.startsWith('    '))).toBe(true);
    const room = changesRoom(rect, view, LOOK_CLAY);
    expect([room.total, room.wide]).toEqual([rows.length, undefined]);
    expect(preview(1, 2)).toEqual(rows.slice(1, 3));
    // The pane draws those very rows under the file list.
    expect(changesFrame(view, { cols: 80, rows: 30, rect }, LOOK_CLAY).rows.some((r) => said(r.cells).includes(rows[2] ?? '-'))).toBe(true);
  });
});

// The pane over git's whole list (2026-09-24, task #83): it counted what arrived — "3 files +1752" for 14 files
// +3810 — because the body was cut. The rows and the summary are the list's now, and a workspace fits a frame.
const T83 = '83';
const WIDE = 60;
const LISTED = [
  { file: 'index.html', added: 12, removed: 0 },
  { file: 'package.json', added: 28, removed: 0 },
  { file: 'src/App.jsx', added: 60, removed: 0 },
  { file: 'logo.png', added: 0, removed: 0 },
];
const INDEX: readonly ReviewHunk[] = [{ index: 0, file: 'index.html', added: 12, removed: 0, at: 1, lines: ['+<!doctype html>'] }];
const opened = (...files: readonly string[]): DiffFolds => Object.fromEntries(files.map((f) => [foldKey(T83, f), true]));

describe('the diff pane over the whole list', () => {
  it('counts every file git changed, not the ones whose hunks arrived', () => {
    const rows = text(diffDoc(INDEX, { width: WIDE, task: T83, folds: {}, files: LISTED, loaded: ['index.html'] }));
    expect(rows[0]).toBe('4 files · +100 −0');
    expect(rows.filter((r) => r.includes('▸'))).toHaveLength(4);
    // A lock file is said under the counts, never listed (walk 2, 2026-11-28).
    const locked = text(diffDoc(INDEX, { width: WIDE, task: T83, folds: {}, files: LISTED, loaded: ['index.html'], quiet: [{ file: 'package-lock.json', added: 412, removed: 0 }] }));
    expect(locked.slice(0, 2)).toEqual(['4 files · +100 −0', 'and package-lock.json — a lock file, not shown']);
    expect(locked.filter((r) => r.includes('▸'))).toHaveLength(4);
  });

  it('says loading… under an open file still on its way, and no lines under a loaded one that has none', () => {
    const rows = text(diffDoc(INDEX, { width: WIDE, task: T83, folds: opened('index.html', 'src/App.jsx', 'logo.png'), files: LISTED, loaded: ['index.html', 'logo.png'] }));
    expect(rows.join('\n')).toContain('<!doctype html>');
    expect(rows[rows.findIndex((r) => r.includes('App.jsx')) + 1]).toContain('loading…');
    expect(rows[rows.findIndex((r) => r.includes('logo.png')) + 1]).toContain('no lines to show');
  });

  // The owner: "it should be butter smooth". A workspace change — 1,500 files, 60,000 lines, every file open, the
  // worst the pane can be asked — laid out once, then scrolled a window at a time the way the wheel does. Weighed in
  // reads, not timed (rule 3): the layout grows no faster than the change, and a window costs what a window does
  // however long the change under it.
  it('lays out a 1,500-file, 60,000-line change in step with its size, and scrolls it a window’s worth at a time', () => {
    const N = 1500;
    const LINES = 40;
    const WINDOW = 40;
    const STEPS = 200;
    const change = (n: number): { readonly hunks: readonly ReviewHunk[]; readonly o: Parameters<typeof diffDoc>[1] } => {
      const files = Array.from({ length: n }, (_, i) => ({ file: `packages/p${String(i % 50)}/src/f${String(i)}.ts`, added: LINES, removed: 0 }));
      const hunks = files.map((f, i) => ({ index: i, file: f.file, added: LINES, removed: 0, at: 1, lines: Array.from({ length: LINES }, (_, j) => `+export const v${String(j)} = ${String(j)};`) }));
      return { hunks, o: { width: WIDE, task: T83, folds: opened(...files.map((f) => f.file)), files, loaded: files.map((f) => f.file) } };
    };
    const big = change(N);
    const small = change(N / 4);
    const built = weighed(() => diffDoc(big.hunks, big.o));
    // Linear is four times the reads of a quarter of the change; quadratic sixteen.
    expect(built).toBeLessThan(8 * weighed(() => diffDoc(small.hunks, small.o)));
    const scrolled = (c: typeof big): number => {
      const doc = diffDoc(c.hunks, c.o);
      expect(doc.lines.length).toBeGreaterThan(c.hunks.length * LINES);
      return weighed(() => {
        for (let s = 0; s < STEPS; s += 1) {
          const from = Math.floor((s / STEPS) * (doc.lines.length - WINDOW));
          if (doc.lines.slice(from, from + WINDOW).length !== WINDOW) throw new Error(`a short window at ${String(from)}`);
        }
      });
    };
    // A wheel's 200 windows weigh the same over the whole change as over a quarter of it: each lays out its 40 rows.
    expect(scrolled(big)).toBeLessThan(2 * scrolled(small));
  });
});

describe('a file row short of room (design #286, slice 5)', () => {
  const both: readonly ReviewHunk[] = [{ index: 0, file: 'src/http/limiter.ts', added: 94, removed: 3, at: 1, lines: ['+a'] }];
  const fileRow = (width: number): string => text(diffDoc(both, { width, task: TASK, folds: NONE })).find((row) => row.includes('▸')) ?? '';

  it('shows the name and both counts where they fit', () => {
    expect(fileRow(40)).toMatch(/^▸ limiter\.ts +\+94 −3$/u);
  });

  it('sheds the −N before the name, then cuts the name in its middle, never its extension', () => {
    expect(fileRow(16)).toMatch(/^▸ limiter\.ts +\+94$/u);
    expect(fileRow(12)).toMatch(/^▸ \S*…\S*\.ts +\+94$/u);
  });

  it('sheds the summary’s −N whole, never cuts it into another number', () => {
    const summaryAt = (width: number): string | undefined => text(diffDoc(both, { width, task: TASK, folds: NONE }))[0];
    expect(summaryAt(40)).toBe('1 file · +94 −3');
    expect(summaryAt(14)).toBe('1 file · +94');
  });
});

const insideText = (grid: Grid, rect: Rect): readonly string[] =>
  Array.from({ length: rect.h }, (_, y) => Array.from({ length: rect.w }, (_, x) => cellAt(grid, rect.y + y, rect.x + x).ch).join(''));

describe.each(['clay', 'paper'] as const)('Changes in %s', (theme) => {
  describe.each(SIZES)('$cols×$rows, $rect.w columns inside', (size) => {
    it.each(CASES)('$name has a settled golden frame within its own rect', ({ view }) => {
      const look = { depth: 'truecolor', theme } as const;
      const { grid } = changesFrame(view, size, look);
      // Text makes layout reviewable; the digest pins every foreground, ground and weight, including the sheen.
      expect({ frame: insideText(grid, size.rect).join('\n'), paint: createHash('sha256').update(JSON.stringify(grid.cells)).digest('hex') }).toMatchSnapshot();
      for (let y = 0; y < size.rows; y += 1) {
        for (let x = 0; x < size.cols; x += 1) {
          if (y >= size.rect.y && y < size.rect.y + size.rect.h && x >= size.rect.x && x < size.rect.x + size.rect.w) continue;
          expect(cellAt(grid, y, x)).toMatchObject({ ch: '·', bg: '', bold: false });
        }
      }
      expect(insideText(grid, size.rect).join('\n')).not.toMatch(/[│┃║▏▕]/u);
    });
  });

  it('keeps every selected file on its pick band with only one or two list rows', () => {
    const narrow = SIZES[1];
    if (narrow === undefined || CHANGES.files === undefined) throw new Error('missing narrow file-list fixture');
    const look = { depth: 'truecolor', theme } as const;
    for (const h of [20, 21]) {
      const size = { ...narrow, rect: { ...narrow.rect, h } };
      for (const { file } of CHANGES.files) {
        const { grid, rows } = changesFrame({ ...CHANGES, selected: file }, size, look);
        const y = rows.findIndex((r) => r.hit?.kind === 'file' && r.hit.file === file);
        expect(y, `${file} at height ${String(h)}`).toBeGreaterThanOrEqual(size.rect.y);
        expect(insideText(grid, size.rect)[y - size.rect.y]).toContain(file.slice(file.lastIndexOf('/') + 1));
        expect(cellAt(grid, y, size.rect.x + 3).bold).toBe(true);
        expect(cellAt(grid, y, size.rect.x).bg).toBe(theme === 'clay' ? '#262631' : '#e9e4db');
        expect(cellAt(grid, y, size.rect.x + size.rect.w - 1).bg).toBe(surfaceBackground('pick', look));
      }
    }
  });

  it('paints the palette, columns and whole-width selection without syntax colours or edge bars', () => {
    const size = SIZES[0];
    if (size === undefined) throw new Error('missing wide size');
    const look = { depth: 'truecolor', theme } as const;
    const { grid, rows } = changesFrame(CHANGES, size, look);
    const lines = insideText(grid, size.rect);
    const at = (text: string): number => {
      const y = lines.findIndex((line) => line.includes(text));
      expect(y, text).toBeGreaterThanOrEqual(0);
      return y + size.rect.y;
    };
    const atCell = (text: string, column: number) => cellAt(grid, at(text), size.rect.x + column);
    expect(atCell('Extract the limiter', 1)).toMatchObject({ ch: '✓', fg: paintOf(look, 't3').color });
    expect(atCell('Extract the limiter', 3)).toMatchObject({ ch: 'E', fg: paintOf(look, 't1').color, bold: true });
    expect(lines[0]?.trimEnd().endsWith('#31 · agent opus')).toBe(true);
    expect(lines[1]?.trimEnd().endsWith('up to abcdef0')).toBe(true);
    expect(atCell('limiter.ts', 3)).toMatchObject({ ch: 'l', bold: false, fg: paintOf(look, 't1').color });
    expect(atCell('upload.ts', 3)).toMatchObject({ ch: 'u', bold: true });
    expect(lines[at('limiter.ts') - size.rect.y]?.endsWith('✓')).toBe(true);
    const picked = at('upload.ts');
    const base = surfaceBackground('pick', look);
    const left = theme === 'clay' ? '#262631' : '#e9e4db';
    expect(cellAt(grid, picked, size.rect.x).bg).toBe(left);
    expect(cellAt(grid, picked, size.rect.x + size.rect.w - 1).bg).toBe(base);
    for (const [sign, ink, surface] of [['+', 'ok', 'diff-add'], ['−', 'fail', 'diff-del']] as const) {
      const y = at(`  ${sign} `);
      for (let x = 0; x < size.rect.w; x += 1) expect(cellAt(grid, y, size.rect.x + x).bg).toBe(surfaceBackground(surface, look));
      expect(cellAt(grid, y, size.rect.x + 4).fg).toBe(paintOf(look, ink).color);
    }
    expect(atCell('export const', 4).fg).toBe(paintOf(look, 't3').color);
    expect(lines).toContain(` +84 −12 in 4 files${' '.repeat(size.rect.w - 19)}`);
    expect(rows[picked]?.hit).toEqual({ kind: 'file', file: 'src/http/upload.ts', span: { from: size.rect.x, to: size.rect.x + size.rect.w } });
    expect(lines.at(-1)?.trim()).toBe('↑↓ file    ⏎ whole diff    [ ] tabs    esc back');
    expect(lines.join('\n')).not.toMatch(/y keep|take back|e edit|tell about these lines/u);
  });
});

describe('Changes reads only supplied state', () => {
  it('clips a wide folder at a whole column without touching the neighbouring pane', () => {
    const file = `${'文'.repeat(40)}/change.ts`;
    const view = { ...CHANGES, files: [{ file, added: 1, removed: 0 }], selected: file };
    for (const size of SIZES) {
      const { grid } = changesFrame(view, size, { depth: 'truecolor', theme: 'clay' });
      const y = renderGrid(grid).findIndex((line) => line.includes('文'));
      expect(y).toBeGreaterThanOrEqual(0);
      expect(cellAt(grid, y, size.rect.x + size.rect.w)).toMatchObject({ ch: '·', bg: '', bold: false });
    }
  });

  it('keeps selection and resizing paints bounded by the visible files after indexing a 2,000-file change', () => {
    const seen = vi.fn();
    const files = Array.from({ length: 2000 }, (_, i) => ({
      get file() { seen(); return `src/file-${String(i)}.ts`; },
      added: 1, removed: 0,
    }));
    const view = { ...CHANGES, files, selected: 'src/file-1999.ts' };
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const narrow = SIZES[1];
    if (narrow === undefined) throw new Error('missing narrow size');
    changesFrame(view, narrow, look);
    seen.mockClear();
    for (const size of SIZES) changesFrame({ ...view, selected: 'src/file-1500.ts' }, size, look);
    expect(seen.mock.calls.length).toBeLessThan(100);
  });

  it('draws every scope and selection repeatedly with zero fetch, git calls or store reads', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    reads.git.mockClear();
    reads.store.mockClear();
    try {
      for (const size of SIZES) for (const { view } of CASES) changesFrame(view, size, { depth: 'truecolor', theme: 'clay' });
      expect(fetch).toHaveBeenCalledTimes(0);
      expect(reads.git).toHaveBeenCalledTimes(0);
      expect(reads.store).toHaveBeenCalledTimes(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps selection and hunk grounds but drops the sheen below truecolor', () => {
    const size = SIZES[0];
    if (size === undefined) throw new Error('missing wide size');
    for (const depth of ['256', '16', 'mono'] as const) {
      const look = { depth, theme: 'clay' } as const;
      const { grid } = changesFrame(CHANGES, size, look);
      const y = renderGrid(grid).findIndex((line) => line.includes('upload.ts'));
      const expected = surfaceBackground('pick', look) ?? '';
      for (let x = 0; x < size.rect.w; x += 1) expect(cellAt(grid, y, size.rect.x + x).bg).toBe(expected);
    }
  });

  it('replaces every cell correctly when the selection changes and stays intact on motion ticks', () => {
    const size = SIZES[1];
    if (size === undefined) throw new Error('missing narrow size');
    const look = { depth: 'truecolor', theme: 'clay' } as const;
    const before = changesFrame(CHANGES, size, look).grid;
    const after = changesFrame({ ...CHANGES, selected: 'docs/deps.md', hunkTop: 0 }, size, look).grid;
    const bytes = emit({ prev: before, next: after, cursor: null, was: null, sync: false, depth: look.depth });
    expect(interpret(bytes, size, before).cells).toEqual(after.cells);
    const still = emit({ prev: after, next: after, cursor: null, was: null, sync: false, depth: look.depth });
    expect(still).toBe('');
    expect(after.cells.map((cell) => movedCell(cell, 1000))).toEqual(after.cells);
    expect(after.cells.map((cell) => movedCell(cell, 2000))).toEqual(after.cells);
  });
});

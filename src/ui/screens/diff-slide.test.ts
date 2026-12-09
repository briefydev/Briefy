// The diff's code slid sideways (2026-09-25): only the code moves — the gutter, the heads and the file rows stay
// put — and only as far as the widest line in view runs past the field, which is nothing where everything fits.
import { describe, expect, it } from 'vitest';
import { highlight } from '../paint/code.js';
import { cellsWide } from '../paint/lay.js';
import type { Cell } from '../paint/model.js';
import type { ReviewHunk } from '../review.js';
import { diffDoc, foldKey } from './diff.js';
import { slideIn } from './diff-slide.js';
import { diffLineCells, parseDiffLine } from './edit-diff.js';
import { diffDocIn, diffSlideIn, type Diff } from './cockpit.js';

const text = (cells: readonly Cell[]): string => cells.reduce((all, cell) => all + cell.text, '');
/** `  + ` — the row's indent, the sign and its space: what never slides. */
const GUTTER = '  + ';

describe('a line of a change, slid', () => {
  const line = parseDiffLine('+abcdefghij');
  // Laid out to nine columns: four of gutter, five of code.
  const cut = (from: number): string => text(diffLineCells(line, { lang: '', to: 9, look: 'flat', from }));

  // The `…` in the last column is the cut's mark (2026-11-27): a line that runs past the edge says so, and one slid
  // to its own end does not.
  it('keeps its gutter where it is and moves only the code, marking the edge it runs past', () => {
    expect(cut(0)).toBe(`${GUTTER}abcd…`);
    expect(cut(3)).toBe(`${GUTTER}defg…`);
    expect(cut(5)).toBe(`${GUTTER}fghij`);
  });

  it('draws a line that fits whole, with nothing cut from it', () => {
    expect(text(diffLineCells(parseDiffLine('+abc'), { lang: '', to: 9, look: 'flat' }))).toBe(`${GUTTER}abc`);
  });

  it('shows only its gutter once it has slid past its own end', () => {
    expect(cut(40)).toBe(GUTTER);
  });

  it('keeps the column of a wide glyph the edge cut in half as air, so its code starts where every other row’s does', () => {
    const wide = diffLineCells(parseDiffLine('+日本語abc'), { lang: '', to: 9, look: 'flat', from: 1 });
    // The mark takes the last column, and `語` no longer fits whole before it.
    expect(text(wide)).toBe(`${GUTTER} 本…`);
    expect(cellsWide(wide)).toBe(GUTTER.length + 4);
  });

  it('is lit from its own start, so a string cut by the edge is still a string', () => {
    const source = "const s = 'hello world'";
    const lit = diffLineCells(parseDiffLine(`+${source}`), { lang: 'ts', to: 15, look: 'grounded', from: 12 });
    const inkOfWorld = lit.find((cell) => cell.text.includes('world'))?.ink;
    expect(inkOfWorld).toBe(highlight(source, 'ts').find((cell) => cell.text.includes('world'))?.ink);
  });
});

// A context line: a changed line is never cut, it wraps (the owner, 2026-11-28), so only context runs past and slides.
const LONG = ` const banner = '${'x'.repeat(60)}'`;
/** A context line's gutter: the indent and the sign's empty column. */
const QUIET = '    ';
/** A change of one line that fits, in a file of its own. */
const fits = (n: number): ReviewHunk => ({ file: `src/fit${String(n)}.ts`, lines: ['+ok()'], index: n, at: n, added: 1, removed: 0 });
const HUNKS: readonly ReviewHunk[] = [{ index: 0, file: 'src/long.ts', added: 2, removed: 0, at: 1, lines: [LONG, '+short'] }, ...Array.from({ length: 12 }, (_, i) => fits(i + 1))];
const FOLDS = Object.fromEntries(HUNKS.map((h) => [foldKey('7', h.file), true]));
const WIDTH = 30;
/** Two of indent, four of gutter. */
const CODE = WIDTH - 6;

describe('the change as a document', () => {
  const doc = diffDoc(HUNKS, { width: WIDTH, task: '7', folds: FOLDS });
  const longAt = doc.rowOf('src/long.ts') ?? -1;

  it('says how far the widest line in a window runs past the field, and 0 where everything in it fits', () => {
    expect(doc.code).toBe(CODE);
    expect(doc.over(0, doc.lines.length)).toBe(LONG.length - 1 - CODE);
    // The long line is the row after its head, two after its file's row: a window below it has nothing cut.
    expect(doc.over(longAt + 3, doc.lines.length)).toBe(0);
  });

  it('slides the code of every context line and nothing else: the summary, the folders, the files and the heads stay', () => {
    const slid = doc.slid(4).slice(0, doc.lines.length).map(text);
    const flat = doc.lines.slice(0, doc.lines.length).map(text);
    expect(slid[longAt + 2]).toBe(`  ${QUIET}t banner = '${'x'.repeat(CODE - 13)}…`);
    expect(slid[longAt + 1]).toBe(flat[longAt + 1]);
    expect(slid.slice(0, longAt + 1)).toEqual(flat.slice(0, longAt + 1));
  });
});

describe('the slide as the pane draws it', () => {
  // Wide enough for a field of thirty: two borders, two of air and the bar's column.
  const rect = { x: 0, y: 0, w: WIDTH + 5, h: 12 };
  const diff: Diff = { task: '7', hunks: HUNKS, folds: FOLDS };
  const doc = diffDoc(HUNKS, { width: WIDTH, task: '7', folds: FOLDS });
  const wide = LONG.length - 1 - CODE;

  it('is held inside how far the rows in view run past the field', () => {
    expect(slideIn(doc, { back: 0, left: 0 }, rect)).toEqual({ left: 0, wide });
    expect(slideIn(doc, { back: 0, left: 500 }, rect)).toEqual({ left: wide, wide });
  });

  it('comes back to the first column where the rows in view all fit, and nothing is left to slide', () => {
    expect(slideIn(doc, { back: 8, left: 10 }, rect)).toEqual({ left: 0, wide: 0 });
  });

  it('is what the pane’s rows are drawn with, and what the room and the thumb read', () => {
    const at = doc.rowOf('src/long.ts') ?? -1;
    expect(text(diffDocIn({ ...diff, left: 7 }, rect).lines.slice(at + 2, at + 3)[0] ?? [])).toBe(text(doc.slid(7).slice(at + 2, at + 3)[0] ?? []));
    expect(diffSlideIn({ ...diff, left: 7 }, rect)).toEqual({ left: 7, wide, code: CODE });
    expect(diffSlideIn({ task: '7', hunks: [] }, rect)).toEqual({ left: 0, wide: 0, code: 0 });
  });
});

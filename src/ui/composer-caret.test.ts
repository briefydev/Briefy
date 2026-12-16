// M1 (a) and (c): where a press lands in the draft, and where the caret goes when you move it. Two pure halves
// of the same question — which character is *there* — so they are asserted together.
import { describe, expect, it } from 'vitest';
import { composerIndexAt, drawComposer, INSET, SIDES, type Composer } from './screens/cockpit-strip.js';
import { canvasOf } from './screens/canvas.js';
import { emptyEditor, reduceEditor, type Editor } from './editor.js';

const composer = (text: string, cursor = 0): { readonly text: string; readonly cursor: number } => ({ text, cursor });
const WINDOW = { w: 40, h: 3 };
const at = (text: string, row: number, column: number): number => composerIndexAt(composer(text), WINDOW, { row, column });
/** The same press, against a draft whose caret is somewhere in particular: the window a press resolves against
 *  is the window the draft was drawn in, and since 1.37 that window follows the caret. */
const seen = (text: string, cursor: number, row: number, column: number): number => composerIndexAt(composer(text, cursor), WINDOW, { row, column });

/** The prompt is two cells (`❯ `), so column 2 is the first character of the line. */
const PROMPT = 2;

describe('where a press lands in the draft', () => {
  it('puts the caret on the character under the pointer', () => {
    expect(at('hello', 0, PROMPT)).toBe(0);
    expect(at('hello', 0, PROMPT + 3)).toBe(3);
  });

  it('clamps to the end of the line it landed on, and to the end of the draft below the last row', () => {
    expect(at('hi', 0, PROMPT + 40)).toBe(2);
    // A row past the draft is the last line's end, which is where a terminal has always put it.
    expect(at('one\ntwo', 2, PROMPT + 99)).toBe('one\ntwo'.length);
  });

  it('goes to the character drawn on that row, never to the start of the draft', () => {
    // Three lines, three rows: a press on the third row is in the third line.
    expect(at('one\ntwo\nsix', 2, PROMPT + 1)).toBe('one\ntwo\n'.length + 1);
    expect(at('one\ntwo\nsix', 1, PROMPT)).toBe('one\n'.length);
  });

  it('shows the rows around the caret, and reads a press against those', () => {
    // **Changed by 1.37, and this is the reason.** The window used to be the last three rows whatever the caret
    // was doing, so a caret at index 0 of a five-row draft was *drawn* on the row holding the third line — the
    // caret real and the cell it claimed to be in belonging to another character. The window follows the caret
    // now: it ends on the last row, which is what a draft you are adding to wants, unless the caret is above
    // that, and then it starts on the caret's own row.
    const text = 'a\nb\nc\nd\ne';
    // Caret at the end: the last three rows, exactly as before.
    expect(seen(text, text.length, 0, PROMPT)).toBe('a\nb\n'.length);
    expect(seen(text, text.length, 2, PROMPT)).toBe('a\nb\nc\nd\n'.length);
    // Caret at the top: the first three rows, because that is where the caret is.
    expect(seen(text, 0, 0, PROMPT)).toBe(0);
    expect(seen(text, 0, 2, PROMPT)).toBe('a\nb\n'.length);
  });

  it('lands on a character boundary, never half-way into a two-cell glyph', () => {
    // `世界` is four cells and two characters. The second cell of `世` is still `世`.
    expect(at('世界x', 0, PROMPT)).toBe(0);
    expect(at('世界x', 0, PROMPT + 1)).toBe(0);
    expect(at('世界x', 0, PROMPT + 2)).toBe(1);
    expect(at('世界x', 0, PROMPT + 3)).toBe(1);
    expect(at('世界x', 0, PROMPT + 4)).toBe(2);
  });
});

const typed = (text: string, cursor: number): Editor => ({ ...emptyEditor(), text, cursor });

describe('moving the caret', () => {
  it('takes ^A and ^E to the ends of the line you are on, not of the whole draft', () => {
    const e = typed('one\ntwo three\nfour', 'one\ntwo '.length);
    expect(reduceEditor(e, { type: 'home' }).cursor).toBe('one\n'.length);
    expect(reduceEditor(e, { type: 'end' }).cursor).toBe('one\ntwo three'.length);
  });

  it('keeps ⌥↑ and ⌥↓ for the two ends of the whole draft', () => {
    const e = typed('one\ntwo\nthree', 'one\ntw'.length);
    expect(reduceEditor(e, { type: 'docStart' }).cursor).toBe(0);
    expect(reduceEditor(e, { type: 'docEnd' }).cursor).toBe('one\ntwo\nthree'.length);
  });

  it('remembers the column through a short line', () => {
    // Down from column 6 of a long line, across a two-character line, and back up: the column comes back.
    const e = typed('longer line\nab\nanother line', 6);
    const down = reduceEditor(e, { type: 'down' });
    expect(down.cursor).toBe('longer line\nab'.length);
    const back = reduceEditor(down, { type: 'up' });
    expect(back.cursor).toBe(6);
  });

  it('forgets the column the moment you do anything else', () => {
    const e = reduceEditor(typed('longer line\nab\nanother', 6), { type: 'down' });
    expect(e.goal).toBe(6);
    const moved = reduceEditor(e, { type: 'left' });
    expect(moved.goal).toBeNull();
    // Down landed at the end of `ab` (column 2) and ← took it to column 1; up now goes to column 1 of the line
    // above, not back to the 6 the earlier move was aiming for. The column is a *pending* aim, not a memory.
    expect(reduceEditor(moved, { type: 'up' }).cursor).toBe(1);
  });

  it('still browses history off the edge rows, which is what ↑ has always done there', () => {
    const e: Editor = { ...emptyEditor(), text: 'now', cursor: 0, history: ['before'] };
    expect(reduceEditor(e, { type: 'up' }).text).toBe('before');
  });
});

/** The composer drawn into a box `field` cells wide, and what came back: the rows as strings, the row the draft
 *  starts on, and the caret. The rectangle is the dock's — a column of air each side — so what is asserted here
 *  is what the frame puts on the glass, not a second arithmetic beside it (E35's rule). */
const drawnAt = (v: Composer, field: number): { readonly rows: readonly string[]; readonly top: number; readonly caret: { readonly row: number; readonly col: number } | null } => {
  const rect = { x: 0, y: 0, w: field + INSET * SIDES, h: 8 };
  const canvas = canvasOf(rect.w, rect.h, 'none');
  const { caret, row } = drawComposer(canvas, { composer: v }, rect);
  return { rows: canvas.rowsOut().map((r) => r.cells.map((cell) => cell.text).join('')), top: row, caret };
};

/** Eighty columns of composer, which is the ordinary terminal, and a draft four hundred characters long, which
 *  is an ordinary sentence describing a task. */
const FIELD = 80;
const TEXT = 'rewrite the importer so it streams the file instead of reading it whole, keep the same public shape, and add a case for the empty file and one for a file whose last line has no newline on the end of it, then run the checks and report what moved and what you had to leave alone for now ok. this sentence exists to be longer than any one row of the composer can hold, several times over, on purpose ok.';

describe('a draft longer than the composer is wide (1.37)', () => {
  it('is four hundred characters, and every one of them is on the screen at once', () => {
    expect(TEXT).toHaveLength(400);
    const { rows, top } = drawnAt({ text: TEXT, cursor: 0 }, FIELD);
    // Six rows of seventy-eight cells — the field less the `❯ ` every row spends — which is what the composer's
    // own ceiling holds. Read back off the glass and put together again: nothing was cut, and every row ends at a
    // space, so no word is split across two rows (the owner, 2026-12-16).
    const drawn = rows.slice(top, top + 6).map((r) => r.slice(INSET + PROMPT, INSET + FIELD));
    expect(drawn.map((r) => r.trimEnd()).join(' ')).toBe(TEXT);
    expect(drawn[0]).toHaveLength(FIELD - PROMPT);
  });

  it('puts the caret on the character it is in, at every index in the draft', () => {
    // The whole of "there is no position where the caret is real and invisible": walked end to end, the caret
    // is inside the box on every index, and the cell it names holds the character the cursor is on.
    for (let i = 0; i <= TEXT.length; i += 1) {
      const { rows, top, caret } = drawnAt({ text: TEXT, cursor: i }, FIELD);
      expect(caret).not.toBeNull();
      const at = caret ?? { row: -1, col: -1 };
      expect(at.row).toBeGreaterThanOrEqual(top);
      expect(at.row).toBeLessThan(top + 6);
      expect(at.col).toBeGreaterThanOrEqual(INSET + PROMPT);
      expect(at.col).toBeLessThan(INSET + FIELD);
      if (i < TEXT.length) expect((rows[at.row] ?? '')[at.col]).toBe(TEXT[i]);
    }
  });

  it('a press reaches every index of it, and a press is where the caret then is', () => {
    const { top } = drawnAt({ text: TEXT, cursor: 0 }, FIELD);
    const seen = new Set<number>();
    for (let row = 0; row < 6; row += 1) {
      for (let col = PROMPT; col < FIELD; col += 1) {
        const index = composerIndexAt({ text: TEXT, cursor: 0 }, { w: FIELD, h: 6 }, { row, column: col });
        seen.add(index);
        // Pressing where the caret was then drawn leaves it exactly there — the round trip the pointer relies
        // on. Asserted this way rather than `caret === the cell pressed`, because a press on the padding past a
        // row's last character is that row's end and *should* move: what must not move is a second press on the
        // caret itself.
        const back = drawnAt({ text: TEXT, cursor: index }, FIELD).caret ?? { row: -1, col: -1 };
        expect(composerIndexAt({ text: TEXT, cursor: index }, { w: FIELD, h: 6 }, { row: back.row - top, column: back.col - INSET })).toBe(index);
      }
    }
    // Every index of the draft has a cell you can press to reach it.
    expect(seen.size).toBe(TEXT.length + 1);
  });

  it('breaks a draft of wide glyphs on a glyph, and never puts the caret inside one', () => {
    // Nine cells of field is seven of draft: three `世` a row, with the fourth never half-drawn.
    const text = '世'.repeat(6);
    const { rows, top } = drawnAt({ text, cursor: 0 }, 9);
    // The draft's own cells: past the glass's left side and the prompt, short of its right side (`composer-glass.ts`).
    expect(rows[top]?.slice(INSET + PROMPT, -INSET).trimEnd()).toBe('世世世');
    expect(rows[top + 1]?.slice(INSET + PROMPT, -INSET).trimEnd()).toBe('世世世');
    for (let i = 0; i <= text.length; i += 1) {
      const { caret } = drawnAt({ text, cursor: i }, 9);
      // Every caret column is a whole number of two-cell glyphs from the start of its row.
      expect(((caret?.col ?? 0) - INSET - PROMPT) % 2).toBe(0);
    }
  });
});

describe('walking a wrapped draft', () => {
  const WRAP = { cols: 10 };

  it('takes ↓ and ↑ to the row above and below, not out of the sentence', () => {
    // Twenty-five characters and no newline at all: before 1.37 this draft had exactly one row, so ↓ left it and
    // ↑ browsed the history — from the middle of a sentence you could see three rows of.
    const e = typed('a'.repeat(25), 3);
    const down = reduceEditor(e, { type: 'down' }, WRAP);
    expect(down.cursor).toBe(13);
    expect(reduceEditor(down, { type: 'up' }, WRAP).cursor).toBe(3);
  });

  it('still browses history off the top row, which is what ↑ has always done there', () => {
    const e: Editor = { ...emptyEditor(), text: 'a'.repeat(25), cursor: 3, history: ['before'] };
    expect(reduceEditor(e, { type: 'up' }, WRAP).text).toBe('before');
  });

  it('keeps ^A and ^E on the line you typed, not the row you can see', () => {
    // A chord must not mean something different because the terminal was resized: `^A` is the start of the line
    // and `⌥↑` the start of the draft, whatever the box is doing to them. Only ↑ and ↓ walk what is drawn.
    const e = typed('a'.repeat(25), 13);
    expect(reduceEditor(e, { type: 'home' }, WRAP).cursor).toBe(0);
    expect(reduceEditor(e, { type: 'end' }, WRAP).cursor).toBe(25);
  });

  it('aims the goal column at a cell, so a wide glyph does not drag it sideways', () => {
    // `世世` is two characters and four cells. Down from after them lands four *cells* into the row below — the
    // column you can see — where a column counted in characters would have landed two cells short (1.37).
    const e = typed('世世世\nxxxxxx', 2);
    expect(reduceEditor(e, { type: 'down' }).cursor).toBe('世世世\n'.length + 4);
  });
});

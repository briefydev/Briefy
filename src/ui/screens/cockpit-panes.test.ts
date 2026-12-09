// The pane's window, read back (slice #2, E35's rule): a screen cell maps to the line the pane drew there through
// the same arithmetic that drew it, and the borders between two panes are read off the same walk that placed them.
import { describe, expect, it } from 'vitest';
import { c } from '../paint/model.js';
import { contentIndexAt, drawPane, hereAt, paneInner, paneRects, pictureFit, splitEdges, windowInto, type Node, type Pane } from './cockpit-panes.js';
import { GLOW } from './scroll.js';
import { closeAt } from './pane-close.js';
import { canvasOf } from './canvas.js';

const RECT = { x: 10, y: 5, w: 40, h: 12 };
const TOTAL = 30;
const lines = Array.from({ length: TOTAL }, (_, i) => [c('t2', `line ${String(i)}`)]);
const hits = lines.map((_, i) => ({ kind: 'call' as const, id: `c${String(i)}`, open: false }));
const pane = (over: Partial<Pane> = {}): Pane => ({ id: 'p', lines, hits, ...over });

/** The rows a pane draws into the field around `RECT`, as text. */
const drawnRows = (p: Pane): readonly string[] => {
  const canvas = canvasOf(RECT.x + RECT.w, RECT.y + RECT.h, 'none');
  drawPane(canvas, p, RECT);
  return canvas.rowsOut().map(({ cells }) => cells.reduce((row, cell) => row + cell.text, ''));
};

/** A pane's top edge, as text: where its title is cut in. */
const topOf = (pane: Pane, w: number): string => {
  const canvas = canvasOf(w, 3, 'none');
  drawPane(canvas, pane, { x: 0, y: 0, w, h: 3 });
  return (canvas.rowsOut()[0]?.cells ?? []).map((cell) => cell.text).join('');
};

describe('a cell to the line drawn there', () => {
  it('cuts pictures to the visible pane rows and columns and omits a picture beyond the field', () => {
    const p = pane({ anchor: 'top', pictures: lines.map((_, i) => i === 0 ? { png: 'picture', cols: 100, rows: 100, column: 1 } : null) });
    const canvas = canvasOf(RECT.x + RECT.w - 3, RECT.y + RECT.h - 5, 'none');
    const { field, width } = windowInto(p, RECT);
    drawPane(canvas, p, RECT);
    expect(canvas.rowsOut()[field.y]?.picture).toEqual({
      png: 'picture', column: field.x + 1,
      cols: Math.min(width - 1, canvas.cols - field.x - 1),
      rows: Math.min(field.h, canvas.rows - field.y),
    });
    const outside = canvasOf(80, 30, 'none');
    drawPane(outside, { ...p, pictures: [{ png: 'picture', cols: 1, rows: 1, column: width }] }, RECT);
    expect(outside.rowsOut().flatMap((r) => r.picture === undefined ? [] : [r.picture])).toEqual([]);
  });

  it('the last row of a pane opened at its end is the last line, and scrolling back moves it', () => {
    const { field } = windowInto(pane(), RECT);
    const last = { x: field.x, y: field.y + field.h - 1 };
    expect(contentIndexAt(pane(), RECT, last.x, last.y)).toEqual({ index: TOTAL - 1, column: 0 });
    expect(contentIndexAt(pane({ back: 5 }), RECT, last.x + 3, last.y)).toEqual({ index: TOTAL - 1 - 5, column: 3 });
    expect(contentIndexAt(pane(), RECT, field.x, field.y)).toEqual({ index: TOTAL - field.h, column: 0 });
  });

  it('a document opens at its top, and its rows count down from there', () => {
    const { field } = windowInto(pane({ anchor: 'top', back: 3 }), RECT);
    expect(contentIndexAt(pane({ anchor: 'top', back: 3 }), RECT, field.x, field.y)).toEqual({ index: 3, column: 0 });
  });

  it('the border, the air, the living row, the bar’s column answer nothing', () => {
    const living = pane({ living: [c('t3', 'running')], back: 4 });
    const { field, width } = windowInto(living, RECT);
    expect(contentIndexAt(living, RECT, RECT.x, field.y)).toBeNull();
    expect(contentIndexAt(living, RECT, field.x, RECT.y + 1)).toBeNull();
    expect(contentIndexAt(living, RECT, field.x, RECT.y + RECT.h - 2)).toBeNull();
    expect(width).toBe(field.w - 1);
    expect(contentIndexAt(living, RECT, field.x + width, field.y)).toBeNull();
    const vendor: Pane = { id: 'vendor', lines, vendor: true };
    const window = windowInto(vendor, RECT);
    expect(contentIndexAt(vendor, RECT, window.field.x, window.field.y)).toEqual({ index: window.top, column: 0 });
  });

  it('a pane with fewer lines than rows draws them from its top, and answers only where a line is', () => {
    const few = pane({ lines: lines.slice(0, 3), hits: hits.slice(0, 3) });
    const { field } = windowInto(few, RECT);
    expect(contentIndexAt(few, RECT, field.x, field.y + 2)).toEqual({ index: 2, column: 0 });
    expect(contentIndexAt(few, RECT, field.x, field.y + field.h - 1)).toBeNull();
  });
});

describe('the edges between panes', () => {
  const WORK = { x: 0, y: 0, w: 101, h: 41 };
  const tree: Node = { dir: 'beside', at: 0.5, a: { pane: 'a' }, b: { dir: 'under', at: 0.3, a: { pane: 'b' }, b: { pane: 'c' } } };

  it('lie exactly where the rectangles meet, with the direction and the path to the split', () => {
    const rects = paneRects(tree, WORK);
    const edges = splitEdges(tree, WORK);
    const b = rects.find((r) => r.id === 'b')?.rect ?? WORK;
    const cc = rects.find((r) => r.id === 'c')?.rect ?? WORK;
    expect(edges.map((e) => [e.dir, e.path.join('')])).toEqual([['beside', ''], ['under', 'b']]);
    expect(edges.map((e) => e.at)).toEqual([b.x, cc.y]);
    expect(edges.map((e) => e.rect)).toEqual([WORK, { x: b.x, y: WORK.y, w: WORK.w - b.x, h: WORK.h }]);
  });

  it('a lone pane has none', () => {
    expect(splitEdges({ pane: 'a' }, WORK)).toEqual([]);
  });
});

// T18 row 5: the pulse is the border's ink for three frames — the flash's, the flash's, then the hairline.
describe('a pane’s pulse', () => {
  const rect = { x: 0, y: 0, w: 20, h: 5 };
  const inkAtCorner = (pane: Pane): string => {
    const canvas = canvasOf(rect.w, rect.h, 'none');
    drawPane(canvas, pane, rect);
    return canvas.rowsOut()[0]?.cells[0]?.ink ?? '';
  };
  const base: Pane = { id: 'a', lines: [[c('t2', 'x')]] };

  it('wears the flash ink for two frames, the hairline on the last, and its own after', () => {
    expect(inkAtCorner({ ...base, pulse: { ink: 'fail', left: 3 } })).toBe('fail');
    expect(inkAtCorner({ ...base, pulse: { ink: 'accent', left: 2 } })).toBe('accent');
    expect(inkAtCorner({ ...base, pulse: { ink: 'accent', left: 1 } })).toBe('edge');
    expect(inkAtCorner({ ...base, pulse: { ink: 'accent', left: 0 } })).toBe(inkAtCorner(base));
    expect(inkAtCorner({ ...base, focused: true })).not.toBe(inkAtCorner(base));
  });
});

// Task row 123: a task's branch and where it lands, quiet after the title — and the first words to go, never the title.
describe('a pane’s aside', () => {
  const pane: Pane = { id: 'a', title: '#162', lines: [], aside: ['feat/basic-todo-app → main', '→ main'] };

  it('is drawn whole where it fits, its landing alone where only that fits, and not at all before the title is cut', () => {
    expect(topOf(pane, 50)).toMatch(/^. #162 feat\/basic-todo-app → main ─+.$/u);
    expect(topOf(pane, 20)).toMatch(/^. #162 → main ─+.$/u);
    expect(topOf(pane, 10)).toMatch(/^. #162 ─+.$/u);
    expect(topOf({ ...pane, counter: '1/7' }, 25)).toMatch(/^. #162 → main ─+ 1\/7 .$/u);
  });
});

describe('a pane title short of room (design #286, slice 5)', () => {
  const titled = (title: string, w: number): string => topOf({ id: 'a', title, lines: [] }, w);

  it('sheds its tail whole and never cuts a word: `shell`, never `shell · a`', () => {
    expect(titled('shell · alpha', 40)).toContain(' shell · alpha ');
    expect(titled('shell · alpha', 12)).toContain(' shell ');
    expect(titled('shell · alpha', 12)).not.toContain('·');
  });

  it('keeps a path’s file name when its folders do not fit', () => {
    expect(titled('src/server/limits/limiter.ts', 24)).toContain('…/limiter.ts');
  });
});

describe('a picture wrapped to its pane (design #286, slice 5)', () => {
  const PICTURE: Pane = { id: 'a', lines: [[c('t2', '> building the index')], [c('t3', '  + src/index.ts and src/router.ts')]] };
  const NARROW = { x: 0, y: 0, w: 20, h: 8 };
  const textsOf = (p: Pane): readonly string[] => p.lines.slice(0, p.lines.length).map((cells) => cells.map((cell) => cell.text).join(''));

  it('wraps a row too wide for its pane at a word, under the row’s own indent: `> building the`, never `> building the i`', () => {
    expect(textsOf(pictureFit(PICTURE, NARROW))).toEqual(['> building the', 'index', '  + src/index.ts', '  and', '  src/router.ts']);
  });

  it('leaves a worker’s own screen, a pane with hits and a picture that fits as they are', () => {
    expect(pictureFit({ ...PICTURE, vendor: true }, NARROW).lines).toBe(PICTURE.lines);
    expect(pictureFit({ ...PICTURE, hits: [] }, NARROW).lines).toBe(PICTURE.lines);
    expect(pictureFit(PICTURE, { ...NARROW, w: 60 }).lines).toBe(PICTURE.lines);
  });
});

// The owner, 2026-11-11: a bar in every pane "is making it look ugly". The mark is on the border, takes no column,
// and is lit only while the pane is scrolled.
describe('the scroll mark on a pane’s border', () => {
  const EDGE = RECT.x + RECT.w - 1;
  const HEAVY = /[┃╿╽]/u;
  /** The right border beside the rows, top to bottom. */
  const edgeOf = (p: Pane): string => {
    const { field } = windowInto(p, RECT);
    return drawnRows(p).slice(field.y, field.y + field.h).map((row) => row.charAt(EDGE)).join('');
  };

  it('is not drawn on a pane at its live end, and nowhere inside the box on any pane', () => {
    expect(edgeOf(pane())).toMatch(/^│+$/u);
    for (const p of [pane(), pane({ back: 5 }), pane({ glow: GLOW.frames })]) {
      for (const row of drawnRows(p)) expect(row.slice(0, EDGE)).not.toMatch(HEAVY);
    }
  });

  it('is a heavy stretch of the border where the pane is left scrolled back, and higher the further back', () => {
    const near = edgeOf(pane({ back: 5 }));
    const far = edgeOf(pane({ back: 15 }));
    expect(near).toMatch(HEAVY);
    expect(far.search(HEAVY)).toBeLessThan(near.search(HEAVY));
    // The rest of the border is the border.
    expect(near.replace(/[┃╿╽]/gu, '')).toMatch(/^│+$/u);
  });

  it('is lit at the live end while the pane was just scrolled, and gone when the light is', () => {
    expect(edgeOf(pane({ glow: GLOW.frames }))).toMatch(/[┃╽]+$/u);
    expect(edgeOf(pane({ glow: 0 }))).toMatch(/^│+$/u);
  });

  it('is nothing on a pane whose lines fit, scrolled or lit', () => {
    expect(edgeOf(pane({ lines: lines.slice(0, 3), hits: hits.slice(0, 3), glow: GLOW.frames }))).toMatch(/^│+$/u);
  });

  it('takes no column of a worker’s own terminal, and leaves Briefy’s own rows the margin they were laid out to', () => {
    const vendor: Pane = { id: 'v', lines, vendor: true, back: 4 };
    const window = windowInto(vendor, RECT);
    expect(window.width).toBe(window.field.w);
    expect(contentIndexAt(vendor, RECT, window.field.x + window.field.w - 1, window.field.y)).not.toBeNull();
    const own = windowInto(pane({ back: 4 }), RECT);
    expect(own.width).toBe(own.field.w - 1);
  });
});

describe('where you are, in a pane read back through', () => {
  const here = { turn: 2, cells: [c('t3', 'turn 3 of 7'), c('t4', ' · ✓ 6 calls')] };
  const inner = paneInner(RECT);

  it('is said in the row of air under the title, and the rows keep theirs', () => {
    const p = pane({ back: 5, here });
    expect(drawnRows(p)[inner.y]?.slice(inner.x)).toContain('turn 3 of 7 · ✓ 6 calls');
    expect(windowInto(p, RECT)).toEqual(windowInto(pane({ back: 5 }), RECT));
    expect(drawnRows(pane({ back: 5 }))[inner.y]?.slice(inner.x, inner.x + inner.w).trim()).toBe('');
  });

  it('answers a press on its own words with its turn, and nowhere else', () => {
    const p = pane({ back: 5, here });
    expect(hereAt(p, RECT, inner.x, inner.y)).toBe(2);
    expect(hereAt(p, RECT, inner.x + 'turn 3 of 7 · ✓ 6 calls'.length, inner.y)).toBeNull();
    expect(hereAt(p, RECT, inner.x, inner.y + 1)).toBeNull();
    expect(hereAt(pane({ back: 5 }), RECT, inner.x, inner.y)).toBeNull();
  });

  it('is never drawn on a worker’s own terminal', () => {
    const vendor: Pane = { id: 'v', lines, vendor: true, back: 4, here };
    expect(drawnRows(vendor).join('\n')).not.toContain('turn 3 of 7');
    expect(hereAt(vendor, RECT, inner.x, inner.y)).toBeNull();
  });
});

// Live, 2026-11-27: a worker went on under a pane scrolled back, and nothing on the pane said so. The chat has had
// `▼ n new` since T62 row 2; the pane kept the same count and drew no mark.
describe('what arrived under a pane read back through', () => {
  const foot = (p: Pane): string => drawnRows(p)[RECT.y + RECT.h - 1]?.slice(RECT.x) ?? '';

  it('is counted on the pane’s bottom border, with the key where the pane holds the keys', () => {
    expect(foot(pane({ back: 5, unseen: 3, focused: true }))).toContain('▼ 3 new  ctrl+end ');
    expect(foot(pane({ back: 5, unseen: 3 }))).toContain('▼ 3 new ');
    expect(foot(pane({ back: 5, unseen: 3 }))).not.toContain('ctrl+end');
  });

  it('takes no row of the pane: the rows being read stay where they are', () => {
    expect(windowInto(pane({ back: 5, unseen: 3 }), RECT)).toEqual(windowInto(pane({ back: 5 }), RECT));
  });

  it('says nothing at the live end, while nothing has arrived, or on a worker’s own terminal', () => {
    for (const p of [pane({ back: 0, unseen: 3 }), pane({ back: 5 }), { id: 'v', lines, vendor: true, back: 5, unseen: 3 } satisfies Pane]) expect(foot(p)).not.toContain('new');
  });
});

// The owner, 2026-11-27: "the pane open should stay put with a close icon like vs code".
describe('a worker pane’s close mark', () => {
  const top = (p: Pane): string => (drawnRows(p)[RECT.y] ?? '').slice(RECT.x);
  const mark = RECT.x + RECT.w - 3;

  it('is `✕` at the right end of the top border, on a pane that can close and no other', () => {
    expect(top(pane({ title: '#31', closable: true }))).toMatch(/ ✕ .$/u);
    expect(top(pane({ title: '#31' }))).not.toContain('✕');
  });

  it('keeps a long title and the counter short of it', () => {
    const long = top(pane({ title: 'a title far longer than the forty columns this pane was given to draw in', counter: '3/7', closable: true }));
    expect(long).toMatch(/^┌ a title far longer than… ─+ 3\/7  ✕ ┐$/u);
    expect(long).toHaveLength(RECT.w);
  });

  it('answers a press on its three cells of the top border, and nowhere else', () => {
    const p = pane({ closable: true });
    expect([mark - 1, mark, mark + 1].map((x) => closeAt(p, RECT, x, RECT.y))).toEqual([true, true, true]);
    expect([closeAt(p, RECT, mark - 2, RECT.y), closeAt(p, RECT, mark + 2, RECT.y), closeAt(p, RECT, mark, RECT.y + 1), closeAt(pane(), RECT, mark, RECT.y)]).toEqual([false, false, false, false]);
  });
});

// Slice 6a (design #286): the footer says no keys, so the row the pointer rests on says its own — one glyph in its
// right margin, and only there.
describe('a hovered row’s key', () => {
  const few: Pane = { id: 'h', lines: lines.slice(0, 3), hits: [hits[0] ?? null, null, hits[2] ?? null], anchor: 'top' };
  const marginOf = (p: Pane, line: number): string => {
    const { field, width } = windowInto(p, RECT);
    return drawnRows(p)[field.y + line]?.slice(field.x + width - 1, field.x + width) ?? '';
  };

  it('is Enter’s glyph in the right margin of a hovered call row', () => {
    expect(marginOf({ ...few, lift: 0 }, 0)).toBe('↵');
    expect(marginOf({ ...few, lift: 2 }, 2)).toBe('↵');
  });

  it('is nothing on a hovered row with no key, on the rows not hovered, and with no pointer at all', () => {
    for (const p of [{ ...few, lift: 1 }, { ...few, lift: 0 }, few]) {
      const rows = drawnRows(p).join('\n');
      expect(rows.split('↵').length - 1).toBe(p.lift === 0 ? 1 : 0);
    }
    expect(marginOf({ ...few, lift: 1 }, 1)).toBe(' ');
  });
});

// The owner, 2026-10-22, after the reference CLIs: the live row was pinned at the pane's foot under a field of nothing.
describe('the living row', () => {
  const rowOf = (p: Pane, text: string): number => drawnRows(p).findIndex((row) => row.includes(text));

  it('sits one blank under the last row while the rows leave room, and at the foot once they fill the pane or it is scrolled back', () => {
    const few = pane({ lines: lines.slice(0, 3), hits: hits.slice(0, 3), living: [c('t3', 'LIVE')] });
    expect(rowOf(few, 'LIVE') - rowOf(few, 'line 2')).toBe(2);
    const full = pane({ living: [c('t3', 'LIVE')] });
    expect(rowOf(full, 'LIVE')).toBe(RECT.y + RECT.h - 2);
    expect(rowOf({ ...few, back: 1 }, 'LIVE')).toBe(RECT.y + RECT.h - 2);
  });
});

// The Briefy tab pinned at the strip's left (task row 78): with twelve agents open under two hundred columns it had
// scrolled out of reach, and the one click back to the board with it. And the tab in front, last on the strip, read
// `✳ #12` for `✳ #121` — the strip stopped scrolling a tab short, counting a chip cut at its edge as shown. And its
// arrows count what they hide (task row 80): with twenty-five agents open, half of them were behind a `<` or a `>` that
// said only that there were some — and nothing said that one of those waited on you.
import { describe, expect, it } from 'vitest';
import { interpret } from '../../core/vt-fixture.js';
import { emit } from '../../engine/emit.js';
import { cellAt, compose, type Grid } from '../../engine/grid.js';
import { frameInput, stamper } from '../../evals/frame-fixture.js';
import { emptyTree, reduceTree } from '../tree.js';
import { newTab, openingCockpit, showIn, type Cockpit } from '../cockpit-tree.js';
import { tabColumnsOf, tabRows, type Tab, type TabBar } from './cockpit-tabs.js';
import { planFrame } from './frame.js';

const WIDTHS = [60, 90, 114, 134, 174];

/** The Briefy tab and `n` agents, the one at `active` in front — the Briefy tab itself at -1 — pinned unless said, those
 *  in `asking` wearing a card's mark. */
const agents = (n: number, active: number, pinned = true, asking: readonly number[] = []): TabBar => ({
  tabs: [{ label: 'briefy', id: 'briefy', ...(active < 0 ? { active: true } : {}) }, ...Array.from({ length: n }, (_, i): Tab => ({ label: `✳ #${String(110 + i)}`, id: `t${String(i + 1)}`, ...(i === active ? { active: true } : {}), ...(asking.includes(i) ? { asks: true } : {}) }))],
  ...(pinned ? { pinned: true as const } : {}),
  counts: true,
  agents: 'shut',
});
const rect = (w: number) => ({ x: 0, y: 0, w, h: 1 });
const textOf = (v: TabBar, w: number): string => (tabRows(v, rect(w))[0]?.cells ?? []).map((c) => c.text).join('');

describe('the Briefy tab pinned at the strip’s left', () => {
  it('is the first chip, whole, however many tabs are open and whichever is in front', () => {
    for (const w of WIDTHS) {
      for (const n of [1, 5, 12, 30]) {
        for (let active = -1; active < n; active += 1) expect(tabColumnsOf(agents(n, active), rect(w))[0]).toEqual({ id: 'briefy', from: 0, to: 10 });
      }
    }
  });

  it('shows the tab in front whole, never cut to another agent’s number', () => {
    for (const w of WIDTHS) {
      for (let active = 0; active < 12; active += 1) {
        const v = agents(12, active);
        expect(textOf(v, w)).toContain(` ${v.tabs[active + 1]?.label ?? ''} `);
      }
    }
  });

  it('scrolls the rest a tab at a time behind it, a `…` saying where tabs are hidden', () => {
    const v = { ...agents(12, -1), scroll: 3 };
    const shown = tabColumnsOf(v, rect(114)).map((c) => c.id).filter((id) => id === 'briefy' || id.startsWith('t'));
    expect(shown.slice(0, 2)).toEqual(['briefy', 't4']);
    // …and, since task row 80, the `<` counts them.
    expect(textOf(v, 114).slice(0, 16)).toBe('  briefy   < 3 …');
  });

  it('ends a chip cut at the strip’s end with `…` — with a pointer and without — so no number reads as another tab’s', () => {
    // A label cut short with nothing to say so: `✳ #12` for `✳ #121`, `✳ #`, or the mark alone.
    const cut = /✳ (?:#\d{0,2}(?![\d…])|(?![#…]))/u;
    const layouts = [true, false].flatMap((mouse) => Array.from({ length: 171 }, (_, i) => 30 + i).flatMap((w) => [3, 12].flatMap((n) => Array.from({ length: n + 1 }, (_, i) => ({ mouse, w, n, active: i - 1 })))));
    for (const l of layouts) expect(textOf({ ...agents(l.n, l.active), mouse: l.mouse }, l.w)).not.toMatch(cut);
  });

  it('leaves a strip that fits as it always was', () => {
    for (const w of WIDTHS) expect(textOf(agents(2, 0), w)).toBe(textOf(agents(2, 0, false), w));
  });
});

describe('the strip’s arrows', () => {
  const buttonOf = (v: TabBar, w: number, id: '<' | '>') => {
    const at = tabColumnsOf(v, rect(w)).find((c) => c.id === id);
    const cells = at === undefined ? [] : (tabRows(v, rect(w))[0]?.cells ?? []).slice(at.from, at.to);
    return { text: cells.map((c) => c.text).join(''), ink: cells.find((c) => c.text.trim() !== '')?.ink };
  };
  /** The tabs drawn whole: their chips, less a cut last one. */
  const whole = (v: TabBar, w: number): number => tabColumnsOf(v, rect(w)).filter((c) => c.id.startsWith('t') && c.to - c.from >= '✳ #110'.length + 4).length;

  it('count the tabs out of sight each way, and with those in sight make every agent', () => {
    for (const w of [90, 114, 174]) {
      for (const active of [0, 7, 12, 24]) {
        const v = agents(25, active);
        const left = buttonOf(v, w, '<').text;
        const right = buttonOf(v, w, '>').text;
        expect((Number(left.replace(/\D/gu, '')) || 0) + (Number(right.replace(/\D/gu, '')) || 0) + whole(v, w)).toBe(25);
        // The arrow keeps its cell whatever the count, so nothing moves as you scroll.
        expect(left).toMatch(/^<[ \d]{2} $/u);
        expect(right).toMatch(/^ [ \d]{2}>$/u);
      }
    }
  });

  it('say nothing more where nothing is hidden that way, quietly', () => {
    expect(buttonOf(agents(25, 0), 114, '<').text).toBe('<   ');
    expect(buttonOf(agents(25, 0), 114, '>').text).toMatch(/^ \d\d>$/u);
  });

  it('wear the warn ink while a tab out of sight that way waits on you — and only then', () => {
    expect(buttonOf(agents(25, 0, true, [20]), 114, '>').ink).toBe('warn');
    expect(buttonOf(agents(25, 0), 114, '>').ink).not.toBe('warn');
    expect(buttonOf(agents(25, 24, true, [0]), 114, '<').ink).toBe('warn');
    // In sight, its own chip says so; the arrow does not.
    expect(buttonOf(agents(25, 0, true, [1]), 114, '>').ink).not.toBe('warn');
  });

  it('leave a strip that fits with no arrows at all', () => {
    expect(tabColumnsOf(agents(3, 0), rect(174)).some((c) => c.id === '<' || c.id === '>')).toBe(false);
  });
});

// The owner's client at ~124 columns with #804 and #795 open (2026-10-18): the two names overlapped on one row
// (`#804 ───9─── 795`) and `#795` spilled onto a second row above the pane. Pinned here through the whole way a
// frame goes — planned, composed, written by the emitter and read back by a terminal — with each agent's own mark,
// both of which a terminal may draw in two cells (`core/width.ts` EMOJI_FORM).
describe('the strip on the real frame, at 100 to 140 columns with two to five tabs', () => {
  const MARKED = [['804', '⬢ #804'], ['795', '✳ #795'], ['801', '✳ #801'], ['812', '⬢ #812'], ['790', '✳ #790']] as const;
  const ROWS = 38;
  const ev = stamper(1_000);
  const tree = MARKED.flatMap(([id]) => [
    ev({ type: 'task.created', taskId: id, brief: `agent ${id}`, compiled: null }),
    ev({ type: 'task.started', taskId: id, workerId: `w${id}`, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true }),
  ]).reduce(reduceTree, emptyTree());
  const opened = (n: number): Cockpit => MARKED.slice(0, n).reduce((was, [id, label]) => ({ ...showIn(newTab(was, { label }), id), front: true }), openingCockpit);
  /** The frame with tab `at` in front — the Briefy tab at -1 — composed as the client composes it. */
  const gridOf = (c: Cockpit, at: number, columns: number): Grid => {
    const f = frameInput();
    const cockpit = { ...c, at: Math.max(0, at), front: at < 0 };
    return compose(planFrame({ ...f, look: { depth: 'truecolor', theme: 'clay' }, size: { rows: ROWS, columns }, live: { ...f.live, tree }, ui: { ...f.ui, cockpit } }), { cols: columns, rows: ROWS, ground: '' });
  };
  const rowOf = (g: Grid, r: number): string => Array.from({ length: g.cols }, (_, col) => cellAt(g, r, col).ch).join('');
  const written = (prev: Grid | null, next: Grid): Grid => interpret(emit({ prev, next, cursor: null, was: null, sync: false, depth: 'truecolor' }), next, prev);

  it('keeps every tab on the first row, each name whole and once, the row under it the pane’s, with arrows where they do not fit', () => {
    let overflowed = 0;
    // Both ends, and where the frame's shape changes with a column on either side: the board opens beside the
    // conversation at 123, and only five tabs overflow here, up to 105, so each width up to there is its own strip.
    const sizes = [2, 3, 4, 5].flatMap((n) => [...(n === 5 ? [101, 102, 103, 104, 105, 106, 107] : []), 100, 122, 123, 124, 140].map((columns) => ({ columns, n })));
    for (const { columns, n } of sizes) {
      let shown: Grid | null = null;
      const labels = MARKED.slice(0, n).map(([, label]) => label);
      for (let at = -1; at < n; at += 1) {
        const next = gridOf(opened(n), at, columns);
        // What the terminal shows after the emitter's write — a full one first, then each tab change as a diff —
        // is exactly the frame meant: nothing spilled to a second row, nothing left of the frame before.
        const seen: Grid = written(shown, next);
        // What moves on a cell is the painter's to draw again (`paint/moving.ts`), never the terminal's to hold.
        expect(seen.cells).toEqual(next.cells.map((cell) => Object.fromEntries(Object.entries(cell).filter(([key]) => key !== 'live'))));
        shown = seen;
        const strip = rowOf(next, 0);
        const whole = labels.filter((l) => strip.split(l).length === 2);
        // A name is whole on the strip or not there at all: never a cut `#79` reading as another tab's.
        expect(strip).not.toMatch(/[⬢✳] (?:#\d{0,2}(?![\d…])|(?![#…]))/u);
        if (at >= 0) expect(whole).toContain(labels[at]);
        if (whole.length < n) {
          overflowed += 1;
          expect(strip).toMatch(/<[ \d]{2} | [ \d]{2}>/u);
        }
        // The pane's top border is the row straight under the strip, beside the sidebar's rule.
        expect(rowOf(next, 1)).toMatch(/│┌ /u);
      }
    }
    // The narrow end of the range does overflow, so the arrows are pinned and not only the roomy strip.
    expect(overflowed).toBeGreaterThan(0);
  });
});

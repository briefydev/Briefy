// The action bar (P2): a **status line**, not a key table. What it says left to right, what it gives up as the
// work area narrows, that no chord on it is ever written with a caret, and where the hit test finds each of its
// clickable words. The row it replaced said `^A ? keys  ^A a attach #60` — three chords and nothing about the
// work — and the owner read it and asked for the reference's own shape instead.
import { describe, expect, it } from 'vitest';
import { actionBar } from './cockpit-bar.js';
import { cellsWide } from '../paint/lay.js';
import { inkOf } from '../theme.js';
import { DIAL_MARK } from '../../harness/modes.js';
import { composerRows, COMPOSER_COLLAPSED, COMPOSER_HELD, drawComposer, type Fit, type Strip } from './cockpit-strip.js';
import { DOCK_COLLAPSED, DOCK_DEFAULT, DOCK_HELD, dockRows, drawDock, type Dock } from './cockpit-dock.js';
import { canvasOf, type Canvas } from './canvas.js';
import { targetAt } from './cockpit-hit.js';
import { COCKPIT_DEMO, DEMO_STATUS } from './cockpit-demo.js';
import { layout } from './layout.js';
import { SHADOW_WORD, type StatusLine } from '../status.js';
import type { Ink } from '../paint/model.js';
import type { View } from './cockpit.js';

/** Wide enough for every part of the line at once — which is what a real cockpit at 200 columns has. */
const WIDE = 140;

/** A worker running, with room for every part of the line: the demo screen's own, on a longer task id. One
 *  picture of this line is written out in this repo and it is the demo's (R7). */
const RUNNING: StatusLine = { ...DEMO_STATUS, subject: { head: '#61 working', branch: '', duration: '2m10s', next: '5.4k tokens' } };

const textOf = (cells: readonly { readonly text: string }[]): string => cells.map((c) => c.text).join('');
const at = (s: StatusLine, room: number): string => textOf(actionBar(s, room).cells);
/** The same line with a hint that is a word to click — the way back to a CLI you left — the one given up first. */
const PLAIN: StatusLine = { ...RUNNING, hint: { item: 'leave', text: 'ctrl+q ↩ ✳ #57' } };
/** The ink a word of the row was drawn in. */
const inkAt = (s: StatusLine, word: string): string | undefined => actionBar(s, WIDE).cells.find((cell) => cell.text.includes(word))?.ink;
/** How many cells of the gauge's line are lit. */
const lit = (s: StatusLine, ink: Ink = inkOf('accent')): number => actionBar(s, WIDE).cells.filter((cell) => cell.ink === ink && cell.text.includes('━')).reduce((n, cell) => n + cell.text.length, 0);

// The design, 2026-10-22: the dial's key beside its word, `▸ auto-edits · shift+tab`, and the crew at a glance on the
// right, `●2 working  ◉1 needs you` — the key the first thing a narrow bar gives up, the gauge outlasting the counts.
// The frame as drawn, at every width the bar narrows through (2026-10-28): the key goes first and the task outlasts it,
// as on the live dial; `full-auto · not switched on` took the task off a 40-column bar, so the word is short.
it('draws full-auto not on beside the mark that says you merge, the task kept as the bar narrows', () => {
  const shadow: StatusLine = { ...RUNNING, dial: { mark: DIAL_MARK['auto-edits'], word: SHADOW_WORD, key: 'shift+tab' } };
  expect([WIDE, 60, 40, 30].map((room) => at(shadow, room).split(/\s{2,}/u).slice(0, 2).join(' | '))).toEqual([
    '▸ full-auto · not on · shift+tab | #61 working 2m10s · 5.4k tokens',
    '▸ full-auto · not on | #61 working',
    '▸ full-auto · not on | #61 working',
    '▸ full-auto · not on',
  ]);
});

describe('the dial’s key and the crew’s counts', () => {
  const CREW: StatusLine = { ...RUNNING, dial: { ...(RUNNING.dial ?? { mark: '▸', word: 'auto-edits' }), key: 'shift+tab' }, crew: { working: 2, asking: 1 } };
  it('says both on a wide bar, the counts in their rows’ inks, and a press on the key opens the dial', () => {
    const wide = at(CREW, WIDE);
    expect(wide).toMatch(/^⏸ manual · shift\+tab {2}#61/u);
    expect(wide).toContain('●2 working  ◉1 needs you · ');
    expect(inkAt(CREW, '●2')).toBe(inkOf('yellow'));
    expect(inkAt(CREW, '◉1')).toBe(inkOf('red'));
    expect(actionBar(CREW, WIDE).spans.filter((sp) => sp.item === 'dial')).toHaveLength(2);
  });
  it('gives the key up first, and keeps the gauge past the counts', () => {
    // One column short of the whole line: the key goes, and every fact stays.
    const [left = '', right = ''] = at(CREW, WIDE).split(/ {3,}/u);
    const tight = at(CREW, left.length + 2 + right.length - 1);
    expect(tight).not.toContain('shift+tab');
    expect(tight).toContain('#61 working 2m10s · 5.4k tokens');
    expect(at(CREW, 60)).toContain('ctx ━━━━━━ 34%');
    expect(at(CREW, 60)).not.toMatch(/●\d|◉\d/u);
    expect(at({ ...CREW, crew: { working: 0, asking: 0 } }, WIDE)).not.toMatch(/●\d|◉\d/u);
  });
});

// The update pill (the owner, 2026-12-11: Ghostty's, at the bottom right): the row's last word, a capsule on a ground
// of its own, which a press runs `/update` from; given up after the spend and before the gauge.
describe('the update pill', () => {
  const OUT: StatusLine = { ...RUNNING, update: { kind: 'out', version: '0.2.0', how: '' } };
  it('ends the row in the accent\'s capsule, and a press on it is the pill\'s', () => {
    const bar = actionBar(OUT, WIDE);
    const last = bar.cells.at(-1);
    expect([last?.text, last?.surface, last?.ink]).toEqual([' ↑ 0.2.0 available ', 'spot', 'onaccent']);
    expect(textOf(bar.cells)).toHaveLength(WIDE);
    expect(bar.spans.filter((sp) => sp.item === 'update')).toEqual([{ item: 'update', from: WIDE - ' ↑ 0.2.0 available '.length, to: WIDE }]);
    expect([actionBar({ ...OUT, update: { kind: 'getting', version: '0.2.0', how: '' } }, WIDE).cells.at(-1)?.surface, actionBar({ ...OUT, update: { kind: 'failed', version: '0.2.0', how: 'x' } }, WIDE).cells.at(-1)?.surface]).toEqual(['chip', 'warn']);
  });
  it('goes after the spend and before the gauge on a narrowing bar', () => {
    const rows = Array.from({ length: WIDE - 20 }, (_, i) => at(OUT, WIDE - i)).map((t) => ({ spend: t.includes(OUT.spend), pill: t.includes('available'), gauge: t.includes('ctx') }));
    expect(OUT.spend).not.toBe('');
    expect(rows.filter((r) => r.spend && !r.pill)).toEqual([]);
    expect(rows.filter((r) => r.pill && !r.gauge)).toEqual([]);
    expect(rows.some((r) => r.pill && !r.spend) && rows.some((r) => r.gauge && !r.pill)).toBe(true);
    expect(at(RUNNING, WIDE)).not.toContain('available');
  });
});

// Task row 85: the hint wears the composer's shell ink while a `!` line is typed, and outlasts the parts a narrow bar
// gives up first — over a pink composer it is the sentence that says why.
describe('shell mode on the bar', () => {
  const SHELL: StatusLine = { ...RUNNING, hint: { item: null, text: '! shell · runs on this machine, as you', short: '! shell', last: true, shell: true } };
  it('says it in the shell ink, and is no word to click', () => {
    expect(inkAt(SHELL, 'runs on this machine')).toBe(inkOf('shell'));
    // Only the dial answers a press here: the way back to a CLI is a word to click, the shell's sentence is not.
    expect(actionBar(PLAIN, WIDE).spans.map((s) => s.item)).toEqual(['dial', 'leave']);
    expect(actionBar(SHELL, WIDE).spans.map((s) => s.item)).toEqual(['dial']);
  });
  it('keeps its own fewer words on a bar too narrow for the sentence', () => {
    expect(at(SHELL, 60)).toContain('! shell');
  });
});

describe('news that waits for you (rooms task row 6)', () => {
  it('stays on a narrow bar, in the warm ink, where a standing hint is the first thing given up', () => {
    const waiting: StatusLine = { ...RUNNING, hint: { item: 'attach', text: '1 card waits · ctrl+q to answer', waits: true } };
    const narrow = 60;
    expect(at(PLAIN, narrow)).not.toContain('shortcuts');
    expect(at(waiting, narrow)).toContain('1 card waits · ctrl+q to answer');
    expect(inkAt(waiting, '1 card waits')).toBe(inkOf('accent'));
  });

  it('keeps the way out of a terminal you hold longest of all, and names no dial there (2026-10-01)', () => {
    const held: StatusLine = { subject: RUNNING.subject, ctx: RUNNING.ctx, model: RUNNING.model, spend: RUNNING.spend, hint: { item: 'attach', text: 'ctrl+q to detach', last: true } };
    expect(at(held, 38).trim()).toBe('#61 working  ctrl+q to detach');
    expect(at(held, 28).trim()).toBe('ctrl+q to detach');
    expect(at(held, WIDE)).not.toMatch(/shift\+tab|manual/u);
  });

  it('still gives a standing offer to attach up first, out of a terminal — the spend outlasts it (P2)', () => {
    expect(at(RUNNING, 90)).not.toContain('attach');
    expect(at(RUNNING, 90)).toContain('$0.12');
  });
});

describe('what the bar says', () => {
  it('the dial, then the worker’s state, then the gauge with the model and the spend — from the left edge', () => {
    const row = at(RUNNING, WIDE);
    // It starts where `❯` does (the owner, 2026-10-01: "it should start from left"); the dial's key is `?`'s (slice 6a).
    expect(row.startsWith(`${DIAL_MARK.manual} manual  #61`)).toBe(true);
    expect(row).toContain('#61 working 2m10s · 5.4k tokens');
    expect(row.trimEnd().endsWith('  haiku-4-5 · ctx ━━━━━━ 34% · $0.12')).toBe(true);
    expect(row).toHaveLength(WIDE);
  });

  it('the gauge fills with the share, and the percentage is the reference’s shape', () => {
    // Floored, never rounded up: a window at 34.9% is 34% used, and 100% is every cell of the gauge lit.
    expect(at({ ...RUNNING, ctx: { ...RUNNING.ctx, share: 0 } }, WIDE)).toContain('ctx ━━━━━━ 0% · ');
    expect(at(RUNNING, WIDE)).toContain('ctx ━━━━━━ 34% · ');
    expect(lit({ ...RUNNING, ctx: { ...RUNNING.ctx, share: 0 } })).toBe(0);
    expect(lit(RUNNING)).toBe(2);
    // Task row 115: the card's own steps — yellow from three quarters, red from nine tenths.
    expect(lit({ ...RUNNING, ctx: { ...RUNNING.ctx, share: 0.8 } }, 'warn')).toBe(5);
    expect(lit({ ...RUNNING, ctx: { ...RUNNING.ctx, share: 1 } }, 'fail')).toBe(6);
  });

  // The owner, 2026-09-24: "ctx text is overlapping with percentage". `▰▱` came from a fallback font on their
  // terminal, wider than its cell; box drawing is in every terminal font, one cell wide.
  it('the gauge is box drawing, one cell a glyph, with a space either side', () => {
    const gauge = actionBar(RUNNING, WIDE).cells.filter((cell) => cell.text.includes('━'));
    for (const cell of gauge) expect(cellsWide([cell])).toBe(cell.text.length);
    expect(at(RUNNING, WIDE)).toMatch(/ctx ━+ 34%/u);
  });

  it('shows only what the vendor said: a count alone with no window, nothing with neither', () => {
    expect(at({ ...RUNNING, ctx: { share: null, used: '24k', window: '' } }, WIDE)).toContain('haiku-4-5 · ctx 24k');
    expect(at({ ...RUNNING, ctx: { share: null, used: '', window: '' } }, WIDE)).not.toContain('ctx');
    expect(at({ ...RUNNING, ctx: { share: null, used: '', window: '' } }, WIDE).trimEnd().endsWith('haiku-4-5 · $0.12')).toBe(true);
  });

  // Slice 6a (design #286): facts only — no key strip and no prose about keys stands on the row; the keys are `?`'s.
  it('no standing hint, and the way back out while the worker holds the keys', () => {
    const row = at(RUNNING, WIDE);
    for (const prose of ['to attach', 'for shortcuts', 'to cycle', 'to open the card', 'for the diff']) expect(row).not.toContain(prose);
    expect(row).toContain('⏸ manual  #61 working');
    expect(actionBar(RUNNING, WIDE).spans.map((s) => s.item)).toEqual(['dial']);
    expect(at({ ...RUNNING, hint: { item: 'attach', text: 'ctrl+q to detach' } }, WIDE)).toContain('ctrl+q to detach');
  });

  // The owner, 2026-09-24: "mode should be of our primary color, branch name should be green", and the model name
  // "has to be of primary color too". Everything else keeps the one dim step.
  it('the dial and the model in the theme’s warm hue, the branch in green, every other word dim', () => {
    const here: StatusLine = { ...RUNNING, subject: { head: 'p-map', branch: 'main', duration: '', next: '' } };
    expect(inkAt(here, 'manual')).toBe(inkOf('accent'));
    expect(inkAt(here, 'haiku-4-5')).toBe(inkOf('accent'));
    expect(inkAt(here, 'main')).toBe(inkOf('green'));
    expect(inkAt(here, 'p-map')).toBe(inkOf('overlay1'));
    expect(at(here, WIDE)).toContain('p-map · main');
  });

  // The one thing the owner named outright: `^A` is a manual's notation for a byte, not a key anybody says.
  it('no chord on the row is ever written with a caret, at any width', () => {
    for (const room of [WIDE, 80, 60, 40, 24, 12, 4]) expect(at(RUNNING, room)).not.toContain('^');
  });
});

describe('what it gives up as the work area narrows', () => {
  // The order the brief fixes: the hint, the model, the state's duration. The dial word is last.
  it('drops the hint, then the model, then the duration', () => {
    const dropped = (room: number): readonly string[] =>
      ['ctrl+q ↩ ✳ #57', 'haiku-4-5', '2m10s'].filter((part) => !at(PLAIN, room).includes(part));
    expect(dropped(WIDE)).toEqual([]);
    expect(dropped(90)).toEqual(['ctrl+q ↩ ✳ #57']);
    expect(dropped(75)).toEqual(['ctrl+q ↩ ✳ #57', 'haiku-4-5']);
    expect(dropped(58)).toEqual(['ctrl+q ↩ ✳ #57', 'haiku-4-5', '2m10s']);
  });

  // The owner, 2026-10-16: a hint that is not a mode — not what Enter does right now — is prose, and goes before any fact.
  it('gives up a hint that is not a mode before the spend', () => {
    const prose: StatusLine = { ...RUNNING, hint: { item: null, text: 'the readme has two open lines', short: 'readme' } };
    // 90 columns hold every fact on the line, and not the hint with them: the hint goes, and every fact stays.
    expect(at(prose, 90)).not.toContain('readme');
    expect(at(prose, 90)).toContain('$0.12');
    expect(at(prose, 90)).toBe(at(RUNNING, 90));
    expect(at(RUNNING, 90)).toContain('5.4k tokens');
    expect(at(RUNNING, 90)).toContain('haiku-4-5 · ctx ');
  });

  it('the bar at 60 and at 40 columns, and the dial word last of all', () => {
    // 60: the dial's own key and what the worker is burning have gone with the hint, the tokens, the model and
    // the duration, and what is left is the dial, the state, and the gauge with the spend.
    expect(at(PLAIN, 58).trim()).toBe('⏸ manual  #61 working               ctx ━━━━━━ 34% · $0.12');
    // 40: the spend has gone too — the state and the gauge are the last two facts standing.
    expect(at(PLAIN, 38).trim()).toBe('⏸ manual  #61 working   ctx ━━━━━━ 34%');
    // Narrower still, in the fixed order — and the dial's own word is the last thing to leave the row.
    expect(at(PLAIN, 22).trim()).toBe('⏸ manual  #61 working');
    expect(at(PLAIN, 18).trim()).toBe('⏸ manual');
    expect(at(PLAIN, 2).trim()).toBe('⏸');
  });

  it('gives up a calm plan window before the gauge, and keeps one near its end past it', () => {
    const chat = (level: 'ok' | 'warn'): StatusLine => ({ ...RUNNING, spend: '', day: { text: '24h $2.52/$20', level: 'ok' }, limit: { text: '5-hour 62%', level } });
    expect(at(chat('ok'), WIDE).trimEnd().endsWith('  haiku-4-5 · ctx ━━━━━━ 34% · 24h $2.52/$20 · 5-hour 62%')).toBe(true);
    expect(at(chat('ok'), 52).trimEnd()).toBe('⏸ manual  #61 working    ctx ━━━━━━ 34% · 5-hour 62%');
    expect(at(chat('ok'), 38).trim()).toBe('⏸ manual  #61 working   ctx ━━━━━━ 34%');
    expect(at(chat('warn'), 38).trim()).toBe('⏸ manual  #61 working       5-hour 62%');
  });

  it('never wraps and never overruns the field it was given', () => {
    for (const room of [WIDE, 60, 40, 24, 12, 4, 1, 0]) expect(at(RUNNING, room).length).toBeLessThanOrEqual(room);
  });

  it('with nothing selected the row is where you are, and the front’s own window', () => {
    const front: StatusLine = { ...RUNNING, subject: { head: 'p-map', branch: 'main', duration: '', next: '' }, spend: '', hint: { item: null, text: '' } };
    const row = at(front, WIDE);
    expect(row).toContain('p-map · main');
    expect(row.trimEnd().endsWith('  haiku-4-5 · ctx ━━━━━━ 34%')).toBe(true);
  });
});

/** A canvas's rows, as the text drawn on them. */
const rowsOf = (canvas: Canvas): readonly string[] => canvas.rowsOut().map((r) => textOf(r.cells));

describe('where the bar is drawn, and where the pointer finds it', () => {
  const RECT = { x: 0, y: 0, w: 80, h: 12 };
  const bar = actionBar(RUNNING, RECT.w - 4);
  const strip: Strip = { composer: { text: '', placeholder: 'Ask briefy or describe a task' }, bar };
  const dock: Dock = { title: 'alpha', lines: [[{ ink: 'plain', text: 'briefy: two things are left.' }]], strip };

  /** A wide bar in a wide frame, and what a press on a column of it is: both clickable hints are on the row, the
   *  narrow work area sheds the hint before anything else. */
  const barAt = (s: StatusLine, around: Dock): { readonly wide: ReturnType<typeof actionBar>; readonly room: number; readonly hit: (column: number) => ReturnType<typeof targetAt> } => {
    const cols = 260;
    const rows = 40;
    const work = layout(cols, rows, { diff: true, dock: DOCK_DEFAULT }).dock;
    const wide = actionBar(s, work.w - 4);
    const v: View = { ...COCKPIT_DEMO, cols, rows, geometry: { ...COCKPIT_DEMO.geometry, dock: DOCK_DEFAULT }, dock: { ...around, strip: { ...around.strip, bar: wide } } };
    return { wide, room: work.w - 4, hit: (column) => targetAt(v, work.x + 2 + column, work.y + work.h - 2, { cols, rows }) };
  };

  const drawn = (h: number, d: Dock = dock): readonly string[] => {
    const canvas = canvasOf(RECT.w, h, 'none');
    drawDock(canvas, d, { ...RECT, y: h - DOCK_DEFAULT, h: DOCK_DEFAULT });
    return rowsOf(canvas);
  };

  it('is the dock’s last inner row, under the composer’s second rule', () => {
    const rows = drawn(RECT.h + DOCK_DEFAULT);
    const last = RECT.h + DOCK_DEFAULT - 1;
    // Bottom up (the reference CLI's composer, 2026-09-16): the dock's own bottom border, the bar straight over it (the
    // owner, 2026-11-26: the row of air between them "looks unnecessary"), a rule, the
    // row you type into — centred between the rules (the owner, 2026-10-01) — a rule, then the replies directly above.
    // The rules are the glass's edges now (the owner, 2026-10-13): its lit top edge, the line between its half-cell
    // sides, its foot — on the same rows the rules held.
    expect(rows[last]).toContain('└');
    expect(rows[last - 1]).toContain('manual');
    expect(rows[last - 2]).toMatch(/^│╰─+╯│$/u);
    expect(rows[last - 3]).toMatch(/^││❯ Ask briefy or describe a task +││$/u);
    expect(rows[last - 4]).toMatch(/^│╭─+╮│$/u);
    expect(rows[last - 5]).toContain('two things are left');
  });

  it('is the whole composer, and never grows past the dock it is drawn in', () => {
    // Four rows at its shortest — a rule, one to type into, a rule, the bar — and a dock with less than that
    // keeps whatever fits from its own foot rather than drawing off its bottom border.
    expect(composerRows(strip)).toBe(4);
    expect(composerRows(strip, { collapsed: true })).toBe(COMPOSER_COLLAPSED);
    expect(drawn(RECT.h + DOCK_DEFAULT)).toHaveLength(RECT.h + DOCK_DEFAULT);
  });

  it('grows to what the draft needs, and stops at six rows', () => {
    const lines = (n: number): number => composerRows({ ...strip, composer: { text: Array.from({ length: n }, (_, i) => `line ${String(i)}`).join('\n') } });
    // One line gets one row to type into; ten get six, and the eleventh is your editor's problem.
    expect(lines(1)).toBe(4);
    expect(lines(4)).toBe(7);
    expect(lines(10)).toBe(lines(6));
  });

  // E90 at 80x24: the dock beside a diff pane leaves the composer twenty-nine cells, and `A card is waiting —
  // Enter brings it back` came out as `A card is waiting — Enter b` — the word cut mid-token that §12 lists as a
  // defect wherever it appears. The hint is cut at a word and says so.
  it('cuts a hint longer than its row at a word, never mid-token', () => {
    const narrow = { x: 1, y: 1, w: 31, h: COMPOSER_COLLAPSED };
    const canvas = canvasOf(narrow.w + 2, DOCK_COLLAPSED, 'none');
    drawComposer(canvas, { ...strip, composer: { text: '', placeholder: 'A card is waiting — Enter brings it back' } }, narrow, { collapsed: true });
    // Folded, the line sits under its row of air: the canvas's third row.
    const row = rowsOf(canvas)[2] ?? '';
    expect(row).toContain('A card is waiting — Enter…');
    expect(row).not.toContain('Enter b');
  });

  // The owner's Ghostty (`window-padding-color = extend`) paints its margin with the edge row's grounds when every cell of
  // that row has one: the filled pill on the screen's last row stood stretched down into it (2026-12-11).
  it('draws the update pill with no ground of its own on the screen\'s last row, filled anywhere else', () => {
    const pill: Strip = { ...strip, bar: actionBar({ ...RUNNING, update: { kind: 'updated', version: '0.2.0', how: '' } }, RECT.w - 4) };
    const pillIn = (h: number): { readonly last: boolean; readonly surface: string | undefined; readonly ink: string | undefined } => {
      const canvas = canvasOf(RECT.w, h, 'none');
      drawComposer(canvas, pill, { x: 1, y: 0, w: RECT.w - 2, h });
      const rows = canvas.rowsOut();
      const at = rows.findIndex((r) => textOf(r.cells).includes('Updated to 0.2.0'));
      const mark = rows[at]?.cells.find((cell) => cell.text.includes('✓'));
      return { last: at === h - 1, surface: mark?.surface, ink: mark?.ink };
    };
    expect(pillIn(5)).toEqual({ last: false, surface: 'spot', ink: 'onaccent' });
    const edge = pillIn(4);
    expect([edge.last, edge.ink]).toEqual([true, 'accent']);
    expect(edge.surface).not.toBe('spot');
  });

  /** A folded composer drawn into `h` rows inside a box, as the canvas's rows of text. */
  const folded = (h: number, fit: Fit): readonly string[] => {
    const canvas = canvasOf(RECT.w, h + 2, 'none');
    drawComposer(canvas, strip, { x: 1, y: 1, w: RECT.w - 2, h }, fit);
    return rowsOf(canvas);
  };

  it('collapsed, keeps one line to type on — air over it, its rule under it — and the bar (P6, 2026-09-25)', () => {
    const rows = folded(COMPOSER_COLLAPSED, { collapsed: true });
    // Air, not a rule, over the line: a rule there would draw a second line under the dock's own top border.
    expect(rows[1]?.trim()).toBe('');
    expect(rows[2]).toContain('Ask briefy or describe a task');
    expect(rows[3]?.trim()).toMatch(/^─+$/u);
    expect(rows[4]).toContain('manual');
    expect(DOCK_COLLAPSED).toBe(COMPOSER_COLLAPSED + 2);
  });

  it('held — a terminal has the keys — draws no line to type on, and no box: the bar alone (2026-10-05)', () => {
    // The owner: "then what is the point of showing the composer?" (2026-10-01) — and, with its box and a row of air
    // left, "i can still see briefy composer when in a room" (2026-10-05).
    expect(composerRows(strip, { collapsed: true, held: true })).toBe(COMPOSER_HELD);
    expect(COMPOSER_HELD).toBe(1);
    const text = folded(COMPOSER_HELD, { collapsed: true, held: true });
    expect(text[1]).toContain('manual');
    expect(text.join('\n')).not.toContain('Ask briefy');
    expect(DOCK_HELD).toBe(COMPOSER_HELD);
    expect(dockRows({ want: DOCK_DEFAULT, work: 30, collapsed: true, held: true })).toBe(DOCK_HELD);
  });

  it('held, the dock draws no title, no border and no row of air — only the bar, where its box would have been', () => {
    const canvas = canvasOf(RECT.w, 3, 'none');
    drawDock(canvas, { title: 'p_new', lines: [], strip, collapsed: true, held: true }, { x: 0, y: 1, w: RECT.w, h: DOCK_HELD });
    const rows = rowsOf(canvas);
    expect(rows[1]).toContain('manual');
    expect(rows.join('\n')).not.toMatch(/p_new|collapsed|[─│┌└]/u);
  });

  it('collapsed on a dock too short for its air and rule, keeps the line and the bar bare', () => {
    expect(composerRows(strip, { collapsed: true, bare: true })).toBe(COMPOSER_COLLAPSED - 2);
    const rows = folded(COMPOSER_COLLAPSED - 2, { collapsed: true, bare: true });
    expect(rows[1]).toContain('Ask briefy or describe a task');
    expect(rows[2]).toContain('manual');
  });

  it('the hit test finds each word in the columns the frame drew it in', () => {
    // Wide, because both clickable words — the dial and the way back to a CLI you left — have to be *on* the row for
    // the pointer to be asked about them, and a narrow work area sheds the hint before anything else.
    const { wide, hit } = barAt(PLAIN, dock);
    expect(wide.spans.map((s) => s.item)).toEqual(['dial', 'leave']);
    for (const span of wide.spans) expect(hit(span.from)).toEqual({ kind: 'bar', item: span.item });
    // A column between two words is not a word: the row answers the dock itself there, which moves the keys
    // into the conversation and runs nothing.
    expect(hit(wide.spans[0]?.to ?? 0)).toEqual({ kind: 'pane', id: 'dock' });
  });

  // Task row 115: the plan's word, the gauge and its counts, and the model, open the card of what the agent has left — each a
  // word to click in the columns it was drawn in, and nothing to click where there is no card.
  it('the gauge, the plan’s word and the model are the card’s to open, where there is a card', () => {
    const s: StatusLine = { ...RUNNING, usage: true, day: { text: '24h $2.52/$20', level: 'ok' }, limit: { text: '5-hour 82% · resets 3:40 pm', level: 'warn' } };
    const { wide, hit, room } = barAt(s, dock);
    const text = wide.cells.map((cell) => cell.text).join('');
    const usage = wide.spans.filter((span) => span.item === 'usage');
    // With no key prose on the row (slice 6a), a wide bar has room for the plan's word and the counts beside the gauge.
    expect(usage.map((span) => text.slice(span.from, span.to))).toEqual(['haiku-4-5', 'ctx ━━━━━━ 34%', '24h $2.52/$20', '5-hour 82% · resets 3:40 pm']);
    for (const span of usage) expect(hit(span.from)).toEqual({ kind: 'bar', item: 'usage' });
    expect(wide.cells.find((cell) => cell.text.startsWith('5-hour'))?.ink).toBe('warn');
    expect(actionBar({ ...s, usage: false }, room).spans.some((span) => span.item === 'usage')).toBe(false);
  });
});

// A hint the bar never gives up whole (sign in on the fly, 2026-10-05): in a room you hold, an 80-column window with the
// sidebar open leaves the bar 29 columns, and `not signed in · ctrl+q l signs in for every agent` was dropped with the
// rest — the one line that said what was wrong, and the key that fixes it, never showed.
describe('a hint that waits for you, on a bar too narrow for it', () => {
  const OUT: StatusLine = { ...RUNNING, subject: { head: '#57 not signed in', branch: '', duration: '', next: '' }, hint: { item: 'leave', text: 'not signed in · ctrl+q l signs in for every agent', short: 'not signed in · ctrl+q l', waits: true } };
  // Held: a terminal whose keys you hold has no dial on its bar.
  const HELD: StatusLine = { subject: OUT.subject, ctx: OUT.ctx, model: OUT.model, spend: OUT.spend, hint: OUT.hint };

  it('is said whole where it fits, and in its own fewer words where only they do', () => {
    expect(at(HELD, 80)).toContain('not signed in · ctrl+q l signs in for every agent');
    expect(at(HELD, 29).trim()).toBe('not signed in · ctrl+q l');
  });

  it('is cut at a word, never dropped, where not even its fewer words fit — and stays the word a click runs', () => {
    expect(at(HELD, 16).trim()).toBe('not signed in…');
    expect(actionBar(HELD, 16).spans.map((s) => s.item)).toEqual(['leave']);
  });

  it('says nothing where not even its key fits, never a stump of it', () => {
    const way: StatusLine = { ...HELD, hint: { item: 'leave', text: 'ctrl+q to Briefy', short: 'ctrl+q', last: true } };
    expect([at(way, 6).trim(), at(way, 5).trim(), at(way, 3).trim()]).toEqual(['ctrl+q', '', '']);
  });

  it('leaves a standing hint as it was: given up first, whole', () => {
    expect(at(PLAIN, 29)).not.toContain('shortcuts');
  });
});

// Task row 109: a model on your API key says so on the bar — and gives that word up before the model, so a bar that had room
// for the model still has it.
describe('a model on your API key', () => {
  const KEYED: StatusLine = { ...RUNNING, billed: 'api' };
  it('says api after the model where there is room', () => {
    expect(at(KEYED, WIDE)).toContain(`${RUNNING.model} · api`);
    expect(at(RUNNING, WIDE)).not.toContain('· api');
  });

  it('gives up api before the model as the bar narrows', () => {
    const rooms = Array.from({ length: WIDE }, (_, i) => WIDE - i);
    // The widest bar that has given up `api`: the model is still on it.
    const first = rooms.find((room) => !at(KEYED, room).includes('· api')) ?? 0;
    expect(at(KEYED, first)).toContain(RUNNING.model);
  });
});

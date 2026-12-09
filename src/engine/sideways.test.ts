// The wheel's other axis over the diff (2026-09-25, the owner: "scroll horizontally only if something is growing
// horizontally"). A trackpad's sideways swipe — or shift and a mouse's wheel — slides the diff's code where a line
// in view runs past the pane, and moves nothing where nothing is cut; drift from the other axis never moves
// anything. Driven through the pointer the client wires, on the clock the pointer reads.
import { describe, expect, it } from 'vitest';
import { pointerStand, rectsIn, sgrReport, taskStarted } from './loop-fixture.js';
import { axisTakes, NO_AXIS } from './sideways.js';
import { BOARD_PANE, boardLocalOf, DIFF_PANE, DOCK_PANE, focusPane, selectBoardTab, selectedIn, tabOf } from '../ui/cockpit-tree.js';
import { NO_KEYS, routeKey } from '../ui/keymap.js';
import { foldKey } from '../ui/screens/diff.js';
import type { Rect } from '../ui/screens/layout.js';
import { UI } from '../core/budgets.js';
import type { ReviewHunk } from '../ui/review.js';

const COLS = 120;
const ROWS = 40;
const WHEEL_UP = 64;
const WHEEL_DOWN = 65;
const WHEEL_LEFT = 66;
const WHEEL_RIGHT = 67;
const SHIFT = 4;
/** Two milliseconds apart: one gesture, on one trackpad. */
const BURST_MS = 2;
/** Long enough apart that the next report starts a gesture of its own. */
const APART_MS = 1_000;
/** A mouse's notch, in columns: the first report of any gesture. */
const NOTCH = UI.wheelLines * UI.slideCols;

const REPO = '/demo';
const TASK = '7';
const START = 'banner = ';
const END = 'THE-END';
/** One line far wider than the pane, at the top of the change; the rest all fit. Context: a changed line is never
 *  cut, it wraps (the owner, 2026-11-28), so a line that runs past the edge and slides is one that only places it. */
const LONG = ` const ${START}'${'x'.repeat(150)}${END}'`;
const hunks = (o: { readonly long: boolean }): readonly ReviewHunk[] => [
  { index: 0, file: 'src/long.ts', added: 2, removed: 0, at: 1, lines: [o.long ? LONG : '+const banner = 1', '+short'] },
  ...Array.from({ length: 30 }, (_, i): ReviewHunk => ({ index: i + 1, file: `src/s${String(i)}.ts`, added: 1, removed: 0, at: 1, lines: ['+y()'] })),
];
/** A task on screen with its change open, every file unfolded — the long line the fourth row of the change. */
const slideStand = (o: { readonly long: boolean; readonly whole?: boolean; readonly front?: boolean } = { long: true }) => {
  const stand = pointerStand({ size: { cols: COLS, rows: ROWS } });
  const { s, painter, at } = stand;
  for (const e of taskStarted({ taskId: TASK, workerId: 'w7', repo: REPO, brief: 'the banner' })) s.event(e);
  const all = hunks(o).map((h) => o.whole === false && h.index === 0 ? { ...h, lines: [...h.lines, ...Array.from({ length: 60 }, () => '+short')] } : h);
  s.setExtra((x) => ({ ...x, diff: { taskId: TASK, hunks: all } }));
  s.patch({ selected: TASK, cockpit: focusPane(selectedIn(s.state().ui.cockpit, TASK), DIFF_PANE), diffFolds: Object.fromEntries(all.map((h) => [foldKey(TASK, h.file), true])) });
  const owner = o.front === true ? BOARD_PANE : DIFF_PANE;
  if (o.front === true) {
    s.patch({ cockpit: focusPane(selectBoardTab({ ...s.state().ui.cockpit, front: true }, 'changes'), owner), boardAt: TASK, diffPin: 'on' });
    s.setExtra((x) => ({ ...x, boardReads: { [s.state().ui.cockpit.briefy.id]: x.diff } }));
  }
  if (o.whole !== false) {
    const command = routeKey(s.keyContext('', { ...NO_KEYS, return: true })).find((c) => c.type === 'patch');
    if (command?.type !== 'patch') throw new Error('Changes did not expand its whole diff');
    s.patch(command.patch);
  }
  const onMouse = stand.build();
  const rects = () => rectsIn(s);
  /** The diff's rows as painted, cut to its own columns. */
  const diffRows = (): readonly string[] => {
    painter.paintNow();
    const r = rects().diff;
    return painter.frame().map((row) => row.slice(r.x, r.x + r.w));
  };
  /** A cell in the middle of the diff pane: the region under it whatever the pane is scrolled to. */
  const inDiff = (): { readonly x: number; readonly y: number } => {
    const r = rects().diff;
    return { x: r.x + Math.floor(r.w / 2), y: r.y + Math.floor(r.h / 2) };
  };
  const wheel = (code: number, where: { readonly x: number; readonly y: number } = inDiff()): boolean => onMouse(sgrReport(code, where.x, where.y));
  /** `n` reports of one code from `from` on the clock: a trackpad's two milliseconds apart, a mouse's notches
   *  a second apart. */
  const swipe = (code: number, n: number, from = 0, gap = BURST_MS): void => {
    for (let i = 0; i < n; i += 1) {
      at(from + i * gap);
      wheel(code);
    }
  };
  const left = (): number | undefined => tabOf(s.state().ui.cockpit).panes[owner]?.left;
  const back = (pane: string): number => pane === DIFF_PANE ? boardLocalOf(s.state().ui.cockpit)?.top ?? 0 : tabOf(s.state().ui.cockpit).panes[pane]?.back ?? 0;
  const bottom = (r: Rect): string => diffRows()[r.y + r.h - 1] ?? '';
  return { s, wheel, swipe, at, left, back, diffRows, rects, bottom };
};

describe('a sideways swipe over the diff', () => {
  it('slides the code of a line cut at the pane’s edge, and only the code: the head and the gutter stay where they were', () => {
    const { wheel, at, left, diffRows } = slideStand();
    const before = diffRows();
    const row = before.findIndex((r) => r.includes(START));
    const code = (before[row] ?? '').indexOf('const');
    wheel(WHEEL_RIGHT);
    at(BURST_MS);
    wheel(WHEEL_RIGHT);
    // A gesture's first report is a notch; a stream after it is one row a report, in columns.
    expect(left()).toBe(NOTCH + UI.slideCols);
    const after = diffRows();
    expect((after[row] ?? '').slice(0, code)).toBe((before[row] ?? '').slice(0, code));
    expect(after[row]).not.toContain('const');
    expect((after[row] ?? '').slice(code).startsWith('const banner = '.slice(NOTCH + UI.slideCols))).toBe(true);
    expect(after.findIndex((r) => r.includes('long.ts:1'))).toBe(before.findIndex((r) => r.includes('long.ts:1')));
  });

  it('stops where the widest line in view ends, and back at the first column', () => {
    const { s, swipe, left, diffRows } = slideStand();
    swipe(WHEEL_RIGHT, 200);
    const wide = s.rooms()[DIFF_PANE]?.wide ?? 0;
    expect(wide).toBeGreaterThan(0);
    expect(left()).toBe(wide);
    expect(diffRows().some((r) => r.includes(`${END}'`))).toBe(true);
    swipe(WHEEL_LEFT, 200, APART_MS);
    expect(left()).toBe(0);
    expect(diffRows().some((r) => r.includes(`  const ${START}`))).toBe(true);
  });

  it('moves nothing where every line in view fits — the pane never slides for nothing', () => {
    const { s, wheel, left } = slideStand({ long: false });
    expect(s.rooms()[DIFF_PANE]?.wide).toBeUndefined();
    expect(wheel(WHEEL_RIGHT)).toBe(true);
    expect(left()).toBeUndefined();
  });

  it('is drift inside a scroll down: the pane climbs and its code does not slide', () => {
    const { wheel, at, left, back } = slideStand();
    const reports = [WHEEL_DOWN, WHEEL_DOWN, WHEEL_RIGHT, WHEEL_DOWN, WHEEL_DOWN, WHEEL_RIGHT, WHEEL_DOWN];
    for (const [i, code] of reports.entries()) {
      at(i * BURST_MS);
      wheel(code);
    }
    expect(left() ?? 0).toBe(0);
    expect(back(DIFF_PANE)).toBeGreaterThan(0);
  });

  it('takes the gesture over when the finger really turns sideways, without waiting for a pause', () => {
    const { swipe, left } = slideStand();
    swipe(WHEEL_DOWN, 4);
    // Scrolled down a few rows the long line is still in view (it is the fourth row of the change).
    swipe(WHEEL_RIGHT, 6, 4 * BURST_MS);
    expect(left()).toBeGreaterThan(0);
  });

  it('is shift and a mouse’s wheel too — and shift with the wheel anywhere else still moves nothing', () => {
    const { wheel, at, left, back, rects } = slideStand();
    wheel(WHEEL_DOWN + SHIFT);
    expect(left()).toBe(NOTCH);
    at(APART_MS);
    wheel(WHEEL_UP + SHIFT);
    expect(left()).toBe(0);
    const dock = rects().dock;
    at(APART_MS + APART_MS);
    wheel(WHEEL_UP + SHIFT, { x: dock.x + 4, y: dock.y + 2 });
    expect(back(DOCK_PANE)).toBe(0);
    expect(back(DIFF_PANE)).toBe(0);
  });
});

describe('the slide as it is drawn and kept', () => {
  it.each([true, false])('slides Changes on the project front too, whole diff %s', (whole) => {
    const { s, swipe, left, diffRows } = slideStand({ long: true, whole, front: true });
    swipe(WHEEL_RIGHT, 200);
    expect(left()).toBe(s.rooms()[BOARD_PANE]?.wide);
    expect(diffRows().some((r) => r.includes(`${END}'`))).toBe(true);
    s.patch({ boardAt: 'missing', cockpit: { ...s.state().ui.cockpit, boardView: { query: 'no such task' } } });
    expect(left()).toBe(0);
  });

  it('slides the mounted file preview, clamps to its visible lines and keeps the gutter and file list fixed', () => {
    const { s, wheel, swipe, left, diffRows } = slideStand({ long: true, whole: false });
    const before = diffRows();
    const codeAt = before.findIndex((r) => r.includes(START));
    const code = (before[codeAt] ?? '').indexOf('const');
    wheel(WHEEL_RIGHT);
    expect(left()).toBe(NOTCH);
    const after = diffRows();
    expect((after[codeAt] ?? '').slice(code).startsWith('const banner = '.slice(NOTCH))).toBe(true);
    expect((after[codeAt] ?? '').slice(0, code)).toBe((before[codeAt] ?? '').slice(0, code));
    expect(after.slice(0, codeAt)).toEqual(before.slice(0, codeAt));
    expect(s.rooms()[DIFF_PANE]?.wide).toBeGreaterThan(0);
    swipe(WHEEL_RIGHT, 200, APART_MS);
    expect(diffRows()[codeAt]).toContain(`${END}'`);
  });

  it('draws a thumb on the diff’s bottom border while a line in view is cut, and moves it with the slide', () => {
    const { swipe, bottom, rects } = slideStand();
    const r = { ...rects().diff, x: 0 };
    const rest = bottom(r);
    expect(rest).toContain('━');
    expect(rest.indexOf('━')).toBe(1);
    swipe(WHEEL_RIGHT, 200);
    const end = bottom(r);
    // The last cell of the track: one of rule, then `»`, then the corner.
    expect(end.lastIndexOf('━')).toBe(r.w - 4);
    expect(end).toContain('»');
  });

  it('draws no thumb where nothing is cut', () => {
    const { bottom, rects } = slideStand({ long: false });
    expect(bottom({ ...rects().diff, x: 0 })).not.toContain('━');
  });

  it.each([true, false])('brings code back to its first column off the long line, and restores its slide, whole diff %s', (whole) => {
    const { s, wheel, swipe, left, diffRows } = slideStand({ long: true, whole });
    wheel(WHEEL_RIGHT);
    expect(left()).toBe(NOTCH);
    // Down past the long line: nothing in view is cut, so nothing is slid as drawn — the thumb goes too.
    swipe(WHEEL_DOWN, 10, APART_MS, APART_MS);
    expect(s.rooms()[DIFF_PANE]?.wide).toBeUndefined();
    expect(diffRows().some((r) => r.includes('━'))).toBe(false);
    swipe(WHEEL_UP, 10, 20 * APART_MS, APART_MS);
    expect(left()).toBe(NOTCH);
    expect(diffRows().some((r) => r.includes(`  ${'const banner = '.slice(NOTCH)}`))).toBe(true);
  });

  it('goes back to the first column when the selection moves to another task', () => {
    const { s, wheel, left } = slideStand();
    wheel(WHEEL_RIGHT);
    expect(left()).toBe(NOTCH);
    s.patch({ cockpit: selectedIn(s.state().ui.cockpit, '8') });
    expect(left()).toBe(0);
  });
});

describe('the axis a gesture is on', () => {
  const run = (axes: string, from = NO_AXIS): readonly boolean[] => {
    let axis = from;
    return axes.split('').map((a, i) => {
      const next = axisTakes(axis, a === 'x' ? 'x' : 'y', i * BURST_MS);
      axis = next.axis;
      return next.takes;
    });
  };

  it('is the first report’s, and a stray report on the other axis moves nothing', () => {
    expect(run('yyxyyyxy')).toEqual([true, true, false, true, true, true, false, true]);
    expect(run('xxyxx')).toEqual([true, true, false, true, true]);
  });

  it('turns when most of the last few reports have turned, and a tie keeps whoever had it', () => {
    expect(run('yyyyyyxxxx')).toEqual([true, true, true, true, true, true, false, false, false, true]);
  });

  it('starts again after a pause', () => {
    const settled = axisTakes(NO_AXIS, 'y', 0).axis;
    expect(axisTakes(settled, 'x', 1).takes).toBe(false);
    expect(axisTakes(settled, 'x', 1 + APART_MS).takes).toBe(true);
  });
});

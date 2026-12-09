// The things that were wrong with scrolling (§2, §3, §8): a region that opens at its top, a pane that stays
// where it is while rows arrive under it, the diff pane having no entry for the wheel to move at all — and
// `back` written with no upper bound, so it sat far above what the pane could show and every notch toward the
// live end ate invisible surplus before the picture moved. That is what "scrolling gets stuck" is.
import { describe, expect, it } from 'vitest';
import { anchorPanes, anchoredBack, atLiveEnd, boardLocalTo, DIFF_PANE, DOCK_PANE, emptyCockpit, focusPane, newTab, panesIn, scrolled, scrolledIn, selectedIn, tabOf, treeKept } from './cockpit-tree.js';
import { topOf, windowOf } from './screens/scroll.js';
import { paneRowsOf } from './screens/cockpit-live.js';
import { paneOnWorker, workerStarted } from '../evals/frame-fixture.js';
import { asStamped, type Stamped } from '../core/events.js';
import { WORKER } from '../core/budgets.js';

const ROWS = Array.from({ length: 10 }, (_, i) => i);

describe('a region opens at the end it is anchored to', () => {
  it('a terminal opens at its live end and reads back', () => {
    expect(windowOf(ROWS, { shown: 3, back: 0 })).toEqual([7, 8, 9]);
    expect(windowOf(ROWS, { shown: 3, back: 2 })).toEqual([5, 6, 7]);
    // Spun past the top costs nothing: `back` is clamped by every reader.
    expect(windowOf(ROWS, { shown: 3, back: 99 })).toEqual([0, 1, 2]);
  });

  it('a document opens at its top and reads down', () => {
    expect(windowOf(ROWS, { shown: 3, back: 0, anchor: 'top' })).toEqual([0, 1, 2]);
    expect(windowOf(ROWS, { shown: 3, back: 2, anchor: 'top' })).toEqual([2, 3, 4]);
    expect(windowOf(ROWS, { shown: 3, back: 99, anchor: 'top' })).toEqual([7, 8, 9]);
  });

  it('nothing to scroll is the same top either way', () => {
    for (const anchor of ['end', 'top'] as const) expect(topOf({ total: 3, shown: 10, back: 4, anchor })).toBe(0);
  });
});

/** A region with room to scroll: what every write is clamped against (§8). */
const ROOM = { total: 100, shown: 10 };
const TIGHT = { total: 10, shown: 10 };

describe('the diff pane, which the tree does not hold', () => {
  it('the wheel over it makes its entry rather than answering nothing', () => {
    const c = scrolledIn(emptyCockpit, DIFF_PANE, 1, ROOM);
    // Down the document: it opens at its top, so one row **up** is nowhere to go, and one row down is row one.
    expect(tabOf(c).boardLocal?.changes?.top).toBe(0);
    expect(tabOf(scrolledIn(emptyCockpit, DIFF_PANE, -1, ROOM)).boardLocal?.changes?.top).toBe(1);
    const stale = boardLocalTo(emptyCockpit, { top: 50 });
    expect(tabOf(scrolledIn(stale, DIFF_PANE, 1, { total: 3, shown: 2 })).boardLocal?.changes?.top).toBe(0);
  });

  it('a pane of the tree still moves the other way, and an id nothing holds moves nothing', () => {
    expect(tabOf(scrolledIn(emptyCockpit, 'p1', 1, ROOM)).panes['p1']?.back).toBe(1);
    expect(tabOf(scrolledIn(emptyCockpit, 'p9', 1, ROOM)).panes['p9']).toBeUndefined();
  });

  it('a new selection opens the diff at its summary again', () => {
    const scrolled = scrolledIn(emptyCockpit, DIFF_PANE, -5, ROOM);
    expect(tabOf(scrolled).boardLocal?.changes?.top).toBe(5);
    expect(tabOf(selectedIn(scrolled, '57')).boardLocal).toEqual({});
    expect(tabOf(selectedIn(scrolled, '57')).panes['p1']?.subject).toBe('57');
  });

  it('the page keys read `up` and the pane decides which sign that is', () => {
    const onDiff = { ...emptyCockpit, tabs: emptyCockpit.tabs.map((t) => ({ ...t, focused: DIFF_PANE, boardLocal: { changes: { top: 4 } } })) };
    expect(tabOf(scrolled(onDiff, 1, { [DIFF_PANE]: ROOM })).boardLocal?.changes?.top).toBe(3);
    // With the keys moved to the pane: they open in the dock now (T62 row 1), and the sign is the pane's.
    expect(tabOf(scrolled(focusPane(emptyCockpit, 'p1'), 1, { p1: ROOM })).panes['p1']?.back).toBe(1);
  });
});

describe('a pane scrolled back stays where it is while rows arrive', () => {
  it('the distance from the bottom grows by exactly what arrived, and following resumes at 0', () => {
    expect(anchoredBack(4, { appended: 6, room: ROOM })).toBe(10);
    expect(anchoredBack(0, { appended: 6, room: ROOM })).toBe(0);
    // Nothing arrived is nowhere to move: a redraw that rewrites in place must not push the view back.
    expect(anchoredBack(4, { appended: 0, room: ROOM })).toBe(4);
  });

  it('pins to the oldest row it still has once its content has fallen off the cap', () => {
    // Ninety rows above the window and sixty more arrive: the content is gone and the view is at the top, never
    // above it. Left unclamped, `back` sits at 150 and the next ninety notches down move nothing at all (§8).
    expect(anchoredBack(90, { appended: 60, room: ROOM })).toBe(ROOM.total - ROOM.shown);
  });

  it('every pane of the tab is anchored against what it retired, not against its row count', () => {
    const c = scrolledIn(emptyCockpit, 'p1', 3, ROOM);
    const rooms = { p1: ROOM };
    expect(tabOf(anchorPanes(c, { p1: 40 }, { p1: 47 }, rooms)).panes['p1']?.back).toBe(10);
    // **At the cap the row count does not move and the retired count does.** This is the case the count could
    // not see: a worker printing into a full scrollback left the anchor adding nothing and the view drifting.
    expect(tabOf(anchorPanes(c, { p1: 400 }, { p1: 412 }, rooms)).panes['p1']?.back).toBe(15);
  });
});

describe('every write to `back` is clamped, not only every read', () => {
  it('a wheel spun past the top stops at the oldest row rather than banking notches', () => {
    let c = emptyCockpit;
    for (let i = 0; i < 40; i += 1) c = scrolledIn(c, 'p1', 3, ROOM);
    expect(tabOf(c).panes['p1']?.back).toBe(ROOM.total - ROOM.shown);
    // …and one notch the other way moves the picture, which is the whole complaint (§8).
    expect(tabOf(scrolledIn(c, 'p1', -3, ROOM)).panes['p1']?.back).toBe(ROOM.total - ROOM.shown - 3);
  });

  it('a region that fits does not scroll at all', () => {
    expect(tabOf(scrolledIn(emptyCockpit, 'p1', 9, TIGHT)).panes['p1']?.back).toBe(0);
    expect(tabOf(scrolled(emptyCockpit, 9, { p1: TIGHT })).panes['p1']?.back).toBe(0);
  });
});

/** A headless worker's timeline: `n` calls, each with its one-line result under it — two rows a call, which is
 *  what `live-worker.ts kept()` counts when it trims the timeline at `WORKER.scrollbackRows`. */
const TASK = '7';
const timeline = (n: number): readonly Stamped[] => {
  const out: Stamped[] = [...workerStarted({ taskId: TASK, workerId: 'w7', at: 1 })];
  for (let i = 0; i < n; i += 1) {
    const seq = out.length + 1;
    out.push(asStamped({ type: 'worker.tool', taskId: TASK, workerId: 'w7', name: 'Bash', input: { command: `step ${String(i)}` }, parent: null, id: `c${String(i)}` }, { seq, repo: '' }));
    out.push(asStamped({ type: 'worker.result', taskId: TASK, workerId: 'w7', id: `c${String(i)}`, tail: 'ok', ok: true }, { seq: seq + 1, repo: '' }));
  }
  return out;
};
/** A call, its answer, and the blank row the pane lays under every block (the reference CLI's rhythm). */
const ROWS_A_CALL = 3;
const MORE = 10;
/** Sixty-six calls is two hundred rows, under the cap; four hundred is twelve hundred, three times it. */
const UNDER_CAP = Math.floor(WORKER.scrollbackRows / ROWS_A_CALL / 2);
const OVER_CAP = WORKER.scrollbackRows;
/** What the anchor reads for the pane a fixture puts the worker on, before and after `MORE` calls arrive. */
const grew = (calls: number): number => {
  const [was, now] = [calls, calls + MORE].map((n) => paneOnWorker({ events: timeline(n), taskId: TASK, now: 1, diffOff: true }));
  if (was === undefined || now === undefined) throw new Error('no frame');
  // The pane the fixture put the worker on — the first leaf of the tree, which is where `showIn` puts one; the
  // keys are the dock's (T62 row 1) and the dock is never given a worker.
  const pane = panesIn(tabOf(was.ui.cockpit).tree)[0] ?? '';
  return (paneRowsOf(now)[pane] ?? 0) - (paneRowsOf(was)[pane] ?? 0);
};

describe('a headless worker’s pane is anchored against what its timeline retired, not its row count', () => {
  it('under the cap the count grows by what arrived', () => {
    expect(grew(UNDER_CAP)).toBe(MORE * ROWS_A_CALL);
  });

  it('at the cap it still does — the rows dropped off the top are counted, as a terminal counts what it retired', () => {
    // Three hundred calls is six hundred rows against a cap of four hundred: the row count stopped moving here
    // and a scrolled-back pane drifted two rows a call (measured 2026-09-16: held `167 lines`, ten calls later
    // `177 lines`), the same disease 25.34 #8 cured on the vendor pane.
    expect(grew(OVER_CAP)).toBe(MORE * ROWS_A_CALL);
  });
});

describe('the keys open in the dock, and what arrives behind a reader is counted (T62)', () => {
  it('a fresh cockpit and a new tab both put the keys in the dock, not in a pane that holds nothing', () => {
    expect(tabOf(emptyCockpit).focused).toBe(DOCK_PANE);
    const two = newTab(emptyCockpit);
    expect(tabOf(two).focused).toBe(DOCK_PANE);
    // The page keys read the focused region, so this is what makes PgUp move the conversation from the first
    // frame: the drive of 2026-09-21 pressed it at a twenty-line answer and moved an empty work pane instead.
    expect(tabOf(scrolled(emptyCockpit, 4, { [DOCK_PANE]: ROOM })).panes[DOCK_PANE]?.back).toBe(4);
  });

  it('a kept layout leaves the keys in the dock, and takes them to a pane only when theirs is gone', () => {
    const tree = { dir: 'beside' as const, at: 0.5, a: { pane: 'p1' }, b: { pane: 'p2' } };
    expect(tabOf(treeKept(emptyCockpit, tree)).focused).toBe(DOCK_PANE);
    const onPane = focusPane(emptyCockpit, 'p1');
    expect(tabOf(treeKept(onPane, { dir: 'beside' as const, at: 0.5, a: { pane: 'p7' }, b: { pane: 'p8' } })).focused).toBe('p7');
  });

  it('rows that arrive under a reader who scrolled back are unseen, and the live end clears them', () => {
    const back = scrolledIn(emptyCockpit, DOCK_PANE, 4, ROOM);
    expect(tabOf(back).panes[DOCK_PANE]?.unseen).toBeUndefined();
    const arrived = anchorPanes(back, { [DOCK_PANE]: 100 }, { [DOCK_PANE]: 106 }, { [DOCK_PANE]: ROOM });
    expect(tabOf(arrived).panes[DOCK_PANE]?.unseen).toBe(6);
    // Six more, and the two are one count: what arrived while you were back there, not what arrived last.
    const again = anchorPanes(arrived, { [DOCK_PANE]: 106 }, { [DOCK_PANE]: 112 }, { [DOCK_PANE]: ROOM });
    expect(tabOf(again).panes[DOCK_PANE]?.unseen).toBe(12);
    expect(tabOf(atLiveEnd(again)).panes[DOCK_PANE]?.unseen).toBeUndefined();
    expect(tabOf(atLiveEnd(again)).panes[DOCK_PANE]?.back).toBe(0);
  });

  it('reading back down to the live end clears the count as `^End` does', () => {
    const back = anchorPanes(scrolledIn(emptyCockpit, DOCK_PANE, 4, ROOM), { [DOCK_PANE]: 100 }, { [DOCK_PANE]: 108 }, { [DOCK_PANE]: ROOM });
    expect(tabOf(back).panes[DOCK_PANE]?.unseen).toBe(8);
    expect(tabOf(scrolledIn(back, DOCK_PANE, -99, ROOM)).panes[DOCK_PANE]?.unseen).toBeUndefined();
  });
});

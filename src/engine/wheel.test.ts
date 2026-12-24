// The wheel's own feel (§2, T21): a trackpad flick is many reports inside one frame, and moving the desktop's
// whole step for each of them jumps the pane in multiples of three — and moving one row for each of them, all
// in the frame they came, jumps it by the chunk (the owner's trace, 2026-09-17). So a report owes, and the
// clock pays: the first at once, the rest a frame at a time by halves (`wheel.ts`). The clock is injected, so a
// burst two milliseconds apart and a notch two hundred are both exactly reproducible, and the frames are
// paid by hand.
import { describe, expect, it } from 'vitest';
import { pointerStand, rectsIn, taskStarted } from './loop-fixture.js';
import { regionUnder } from './pointing.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { BOOST, NO_GESTURE, paceOf, release, rowsOwed, stepAt, STREAM_MS, WHEEL_MS, type Gesture } from './wheel.js';
import { createStepper } from './motion-settle.js';
import { FLASH_FRAMES, flashed } from './motion.js';
import { GLOW, glowKey } from '../ui/screens/scroll.js';
import { boardLocalTo, BOARD_PANE, DIFF_PANE, DOCK_PANE, drawnTree, panesIn, selectBoardTab, selectedIn, tabOf } from '../ui/cockpit-tree.js';
import { foldKey } from '../ui/screens/diff.js';
import { UI } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import type { ReviewHunk } from '../ui/review.js';
import type { Rects } from '../ui/screens/layout.js';
import { boardOf, litRow } from '../ui/screens/board-model.js';
import { boardPane } from '../ui/screens/cockpit-board.js';
import { inspectorLines } from '../ui/screens/board-inspector.js';
import { windowInto } from '../ui/screens/cockpit-panes.js';

const COLS = 120;
const ROWS = 40;
/** Well inside the **dock**, which is where the conversation is (P6): clear of the sidebar, of its top border
 *  and of the composer's own rows at its foot. */
const IN_PANE = { col: 60, row: 30 };
const WHEEL_UP = 64;
const WHEEL_DOWN = 65;
/** The other axis (66 left, 67 right): what a trackpad's drift lands between the vertical reports. */
const WHEEL_LEFT = 66;
const WHEEL_RIGHT = 67;

const ESC = String.fromCharCode(27);
const sgr = (button: number, col: number, row: number): string => `${ESC}[<${String(button)};${String(col + 1)};${String(row + 1)}M`;

/** Enough conversation that the pane has somewhere to scroll back through. Without it `back` is clamped to zero
 *  as it is written (§8) — correctly: a pane that fits does not scroll, whatever the wheel says. */
const LINES = 200;

const wheelStand = (): { readonly spin: (up?: boolean) => void; /** A report on the other axis, consumed and moving nothing. */ readonly drift: (right?: boolean) => void; readonly back: () => number; readonly owed: () => number; readonly at: (ms: number) => void; /** The clock's frame at this millisecond: what `loop.ts tick` pays. */ readonly frame: (ms: number) => void; readonly stand: { readonly s: ReturnType<typeof pointerStand>['s']; readonly onMouse: (report: string) => boolean } } => {
  const { s, build, at } = pointerStand({ size: { cols: COLS, rows: ROWS } });
  for (let i = 0; i < LINES; i += 1) s.dispatch({ type: 'local.note', text: `line ${String(i)}` });
  const onMouse = build();
  return {
    spin: (up = true) => {
      onMouse(sgr(up ? WHEEL_UP : WHEEL_DOWN, IN_PANE.col, IN_PANE.row));
    },
    drift: (right = true) => {
      onMouse(sgr(right ? WHEEL_RIGHT : WHEEL_LEFT, IN_PANE.col, IN_PANE.row));
    },
    back: () => tabOf(s.state().ui.cockpit).panes[DOCK_PANE]?.back ?? 0,
    owed: () => s.state().motion.wheel.owed[DOCK_PANE] ?? 0,
    at,
    frame: (ms) => {
      at(ms);
      release(s, ms);
    },
    stand: { s, onMouse },
  };
};

/** Two milliseconds apart: one gesture, on one trackpad. */
const BURST_MS = 2;
/** Two hundred: a separate notch of a mouse wheel by anyone's reckoning. */
const APART_MS = 200;
const BURST = 5;
/** The owner's trackpad chunk: one report, then eight inside a millisecond. */
const CHUNK = 9;

describe('the wheel over a pane', () => {
  it('a sideways report inside a stream is consumed and never a reversal: the pane climbs, it does not see-saw', () => {
    // A two-finger scroll in a terminal that reports the other axis (iTerm2, Ghostty, kitty, WezTerm — never
    // Terminal.app) lands 67s and 66s between the 64s. Read as down and up, each was a reversal paid a whole
    // notch the other way at once, and the pane went 3, 4, 1, 4, 5 … — two rows a frame, for as long as the
    // finger moved (the owner's recording, 2026-09-21). Here `back` never falls while the finger goes one way.
    const w = wheelStand();
    const seq: readonly ('up' | 'right' | 'left')[] = ['up', 'up', 'right', 'up', 'up', 'left', 'up', 'right', 'up'];
    const climbed: number[] = [];
    seq.forEach((step, i) => {
      w.at(i * BURST_MS);
      if (step === 'up') w.spin();
      else w.drift(step === 'right');
      w.frame(i * BURST_MS);
      climbed.push(w.back());
    });
    for (let i = 1; i < climbed.length; i += 1) expect(climbed[i]).toBeGreaterThanOrEqual(climbed[i - 1] ?? 0);
    // Six vertical reports, one movement of the finger: a notch and five rows, whatever drifted between them.
    expect(w.back()).toBe(UI.wheelLines + (seq.filter((x) => x === 'up').length - 1));
    expect(w.owed()).toBe(0);
  });

  it('pays the first report of a flick at once and the rest by frames: one row a report, never a notch each', () => {
    const w = wheelStand();
    for (let i = 0; i < BURST; i += 1) {
      w.at(i * BURST_MS);
      w.spin();
    }
    // The first report is a notch and is paid in its own frame; the four behind it are owed, not leapt.
    expect(w.back()).toBe(UI.wheelLines);
    expect(w.owed()).toBe(BURST - 1);
    w.frame(FRAME_MS);
    expect(w.back()).toBe(UI.wheelLines + UI.wheelLines);
    w.frame(FRAME_MS + FRAME_MS);
    // Five reports of one flick are five rows in all — not five notches of three, which is what read as jerky.
    expect(w.back()).toBe(UI.wheelLines + (BURST - 1));
    expect(w.owed()).toBe(0);
    const flick = w.back();
    w.at(APART_MS + BURST * BURST_MS);
    w.spin();
    expect(w.back() - flick).toBe(UI.wheelLines);
  });

  it('a chunk of nine reports is one frame’s payment, then halves: five, three, one', () => {
    const w = wheelStand();
    w.spin();
    for (let i = 1; i < CHUNK; i += 1) w.spin();
    expect(w.back()).toBe(UI.wheelLines);
    const paid: number[] = [];
    for (let f = 1; w.owed() !== 0; f += 1) {
      const before = w.back();
      w.frame(f * FRAME_MS);
      paid.push(w.back() - before);
    }
    expect(paid).toEqual([4, 3, 1]);
    expect(w.back()).toBe(UI.wheelLines + (CHUNK - 1));
  });

  it('reads one picture for a burst, however many reports it is and however long the conversation', () => {
    const w = wheelStand();
    const { s } = w.stand;
    w.spin();
    const [frame, rooms, plan] = [s.frame(), s.rooms(), s.plan()];
    for (let i = 1; i < LINES; i += 1) {
      w.spin();
      expect(s.frame()).toBe(frame);
    }
    expect(s.rooms()).toBe(rooms);
    expect(s.plan()).toBe(plan);
    expect(w.owed()).toBe(LINES - 1);
    // Paid, the pane has moved, and that is a picture of its own.
    w.frame(WHEEL_MS);
    expect(w.back()).toBeGreaterThan(UI.wheelLines);
    expect(s.plan()).not.toBe(plan);
  });

  it('is paid on every tick while it owes, and the other moving values keep the frames they last', () => {
    const w = wheelStand();
    const { s } = w.stand;
    const step = createStepper(s);
    s.set({ motion: flashed(s.state().motion, 'row', 'ok') });
    const FRAMES = 2;
    const TICKS = FRAMES * Math.round(FRAME_MS / WHEEL_MS);
    for (let i = 1; i <= TICKS; i += 1) {
      for (let n = 0; n < CHUNK; n += 1) w.spin();
      const owed = w.owed();
      step(i * WHEEL_MS);
      expect(w.owed()).toBeLessThan(owed);
    }
    expect(s.state().motion.flashes['row']?.left).toBe(FLASH_FRAMES - FRAMES);
  });

  it('lights the scroll mark of the region it moved, and of none it could not move', () => {
    const w = wheelStand();
    const lit = (): number | undefined => w.stand.s.state().motion.flashes[glowKey(DOCK_PANE)]?.left;
    // Down at the live end moves nothing: no light.
    w.at(0);
    w.spin(false);
    expect(lit()).toBeUndefined();
    w.at(APART_MS);
    w.spin();
    expect(w.back()).toBe(UI.wheelLines);
    expect(lit()).toBe(GLOW.frames);
  });

  it('a reversal is a new gesture, paid at once, so one notch back undoes one notch up', () => {
    const w = wheelStand();
    w.spin();
    expect(w.back()).toBe(UI.wheelLines);
    // The other way, in the same frame. A direction change is not a continuation of the flick, so it is a whole
    // notch — without which every check that spins a region and spins it back would end up three rows out —
    // and it is not made to wait for the clock behind the frame just paid: the finger turned.
    w.at(BURST_MS);
    w.spin(false);
    expect(w.back()).toBe(0);
  });

  it('a reversal forgives the tail: what a flick still owed one way is not paid against the finger', () => {
    const w = wheelStand();
    for (let i = 0; i < CHUNK; i += 1) w.spin();
    expect(w.owed()).toBe(CHUNK - 1);
    w.at(BURST_MS);
    w.spin(false);
    expect(w.owed()).toBe(0);
    expect(w.back()).toBe(0);
  });

  it('stops at the pane’s end and forgives the rest, so the clock has nothing left to pay', () => {
    const w = wheelStand();
    for (let i = 0; i < LINES; i += 1) w.spin();
    w.frame(FRAME_MS);
    for (let f = 2; w.owed() !== 0 && f < LINES; f += 1) w.frame(f * FRAME_MS);
    expect(w.owed()).toBe(0);
    expect(w.back()).toBeGreaterThan(0);
  });
});

describe('the wheel over a pane with no room', () => {
  it('forgives what it was owed, so the clock does not run for a pane that cannot move', () => {
    const { s, build } = pointerStand({ size: { cols: COLS, rows: ROWS } });
    const onMouse = build();
    // An empty conversation: the dock has nothing to scroll and no room to pay into.
    for (let i = 0; i < CHUNK; i += 1) onMouse(sgr(WHEEL_UP, IN_PANE.col, IN_PANE.row));
    release(s, FRAME_MS);
    expect(s.state().motion.wheel.owed[DOCK_PANE] ?? 0).toBe(0);
  });
});

describe('the rule and the step', () => {
  it('reads a stream across the gaps a trackpad leaves, and a mouse’s notches as notches', () => {
    const key = 'dock:true';
    // Two reports inside a frame: a stream. The next chunk, fifty milliseconds on, still is (the owner's trace
    // has gaps of sixteen to sixty between chunks of one movement); after `STREAM_MS` of nothing it is over.
    const first = rowsOwed(NO_GESTURE, key, 0);
    expect(first.rows).toBe(UI.wheelLines);
    const second = rowsOwed(first.gesture, key, 1);
    expect(second.rows).toBe(1);
    const later = rowsOwed(second.gesture, key, 1 + FRAME_MS + FRAME_MS / 2);
    expect(later.rows).toBe(1);
    expect(rowsOwed(later.gesture, key, later.gesture.at + STREAM_MS).rows).toBe(UI.wheelLines);
    // A mouse: notches a frame and a half apart, never two inside a frame, so never a stream.
    const notch = rowsOwed(first.gesture, key, FRAME_MS + FRAME_MS / 2);
    expect(notch.rows).toBe(UI.wheelLines);
    expect(rowsOwed(notch.gesture, key, notch.gesture.at + FRAME_MS + FRAME_MS / 2).rows).toBe(UI.wheelLines);
    // The other way is a new gesture.
    expect(rowsOwed(second.gesture, 'dock:false', 2).rows).toBe(UI.wheelLines);
  });

  it('a long spin gathers pace: twice a notch from the eighth in a row, three times from the sixteenth', () => {
    const key = 'dock:true';
    const GAP = BOOST.gap - 1;
    const spun = (n: number, pace = paceOf({})): readonly number[] => {
      let g: Gesture = NO_GESTURE;
      return Array.from({ length: n }, (_, i) => {
        const owed = rowsOwed(g, key, i * GAP, pace);
        g = owed.gesture;
        return owed.rows;
      });
    };
    const rows = spun(BOOST.thrice);
    expect(rows.slice(0, BOOST.twice - 1).every((r) => r === UI.wheelLines)).toBe(true);
    expect(rows[BOOST.twice - 1]).toBe(UI.wheelLines * 2);
    expect(rows[BOOST.thrice - 1]).toBe(UI.wheelLines * 3);
    // Off in the settings, every notch is a notch; and a pause ends the run.
    expect(new Set(spun(BOOST.thrice, paceOf({ wheelBoost: false })))).toEqual(new Set([UI.wheelLines]));
    let g: Gesture = NO_GESTURE;
    for (let i = 0; i < BOOST.twice; i += 1) g = rowsOwed(g, key, i * GAP).gesture;
    expect(rowsOwed(g, key, g.at + BOOST.gap).rows).toBe(UI.wheelLines);
  });

  it('a notch is as many rows as this window’s setting says, and a frame pays that many whole', () => {
    expect(paceOf({})).toEqual({ rows: UI.wheelLines, boost: true });
    expect(rowsOwed(NO_GESTURE, 'dock:true', 0, paceOf({ wheelRows: 5 })).rows).toBe(5);
    expect(rowsOwed(NO_GESTURE, 'dock:true', 0, paceOf({ wheelRows: 1 })).rows).toBe(1);
    expect(stepAt(5, 5)).toBe(5);
    expect(stepAt(12, 5)).toBe(6);
    expect(stepAt(-2, 1)).toBe(-1);
  });

  it('pays a notch or less whole, more by halves, never under a notch, and keeps the sign', () => {
    expect([1, 2, 3, 4, 6, 9, 18, -9].map((owed) => stepAt(owed, UI.wheelLines))).toEqual([1, 2, 3, 3, 3, 5, 9, -5]);
  });
});

/** A worker pane whose every call has a result under it — which is what a real timeline looks like, and what
 *  gives every one of its rows a hit (`chat.ts target`): a row with something to fold stands for the call. */
const REPO = '/demo';
const TASK = '7';
const WORKER = 'w7';
const CALLS = 60;
const events = (): readonly Stamped[] => {
  const out: Stamped[] = [...taskStarted({ taskId: TASK, workerId: WORKER, repo: REPO, brief: 'put the limiter on the retry path' })];
  for (let i = 0; i < CALLS; i += 1) {
    const seq = out.length + 1;
    out.push({ type: 'worker.tool', id: `c${String(i)}`, taskId: TASK, workerId: WORKER, name: 'Bash', input: { command: `npm run step-${String(i)}` }, parent: null, seq, at: seq, repo: REPO });
    out.push({ type: 'worker.result', taskId: TASK, workerId: WORKER, id: `c${String(i)}`, tail: `${String(i)} ok`, ok: true, lines: [], seq: seq + 1, at: seq + 1, repo: REPO });
  }
  return out;
};
/** Enough hunks that the diff pane overflows and has a head row inside its window to point at. */
const HUNKS: readonly ReviewHunk[] = Array.from({ length: 20 }, (_, i): ReviewHunk => ({ index: i, file: `src/f${String(i)}.ts`, added: 40, removed: 0, at: 1, lines: Array.from({ length: 40 }, (_, n) => `+hunk line ${String(n)}`) }));

/** `open`: the dock unfolded, its line and conversation drawn — folded on a worker's tab with nothing typed, it is the
 *  bar alone (`breakpoint.ts barAlone`). */
const rowStand = (o: { readonly open?: boolean } = {}) => {
  const { s, painter, build, at } = pointerStand({ size: { cols: COLS, rows: ROWS } });
  const onMouse = build();
  for (const e of events()) s.event(e);
  for (let i = 0; i < LINES; i += 1) s.dispatch({ type: 'local.note', text: `line ${String(i)}` });
  s.patch({ selected: TASK, cockpit: selectedIn(s.state().ui.cockpit, TASK) });
  // Arriving at the worker's tab folds the dock (`ui-patch.ts arrived`); `^A -` opens it there.
  if (o.open === true) s.patch({ cockpit: { ...s.state().ui.cockpit, dockCollapsed: false } });
  s.setExtra((x) => ({ ...x, diff: { taskId: TASK, hunks: HUNKS } }));
  // Every file pressed open: the diff pane is an accordion, and a folded one has no head row and nothing to scroll.
  s.patch({ diffFolds: Object.fromEntries(HUNKS.map((h) => [foldKey(TASK, h.file), true])) });
  /** The screen row inside `rect`'s columns that says `needle`, and a column on the text itself. */
  const spot = (rect: { readonly x: number; readonly w: number }, needle: string): { readonly x: number; readonly y: number } => {
    painter.paintNow();
    const y = painter.frame().findIndex((r) => r.slice(rect.x, rect.x + rect.w).includes(needle));
    if (y < 0) throw new Error(`no row says ${needle}`);
    const x = rect.x + (painter.frame()[y] ?? '').slice(rect.x).indexOf(needle) + 1;
    return { x, y };
  };
  const rects = (): Rects => rectsIn(s);
  const back = (pane: string): number => pane === DIFF_PANE ? tabOf(s.state().ui.cockpit).boardLocal?.changes?.top ?? 0 : tabOf(s.state().ui.cockpit).panes[pane]?.back ?? 0;
  // The pane the worker's rows are in — which is the pane under the pointer, and not the region with the keys:
  // those open in the dock (T62 row 1) and the wheel has never read them anyway (§3).
  const pane = panesIn(drawnTree(tabOf(s.state().ui.cockpit)))[0] ?? '';
  return { s, onMouse, spot, rects, back, at, pane };
};

describe('the wheel over a row that stands for something', () => {
  it('scrolls the worker pane when the pointer is on a call row with a result under it', () => {
    const { onMouse, spot, rects, back, pane } = rowStand();
    const at = spot(rects().work, 'Ran step-');
    onMouse(sgr(WHEEL_UP, at.x, at.y));
    expect(back(pane)).toBe(UI.wheelLines);
  });

  it('pays a Changes burst, then forgives a hidden tab’s tail before another pane takes its region', () => {
    const { s, onMouse, spot, rects, back, at: clock } = rowStand();
    const at = spot(rects().diff, 'hunk line 0');
    onMouse(sgr(WHEEL_DOWN, at.x, at.y));
    expect(back(DIFF_PANE)).toBe(UI.wheelLines);
    clock(1);
    onMouse(sgr(WHEEL_DOWN, at.x, at.y));
    clock(2);
    onMouse(sgr(WHEEL_DOWN, at.x, at.y));
    expect(regionUnder(s, at.x, at.y)?.back).toBe(UI.wheelLines);
    release(s, FRAME_MS);
    expect(back(DIFF_PANE)).toBe(UI.wheelLines + 2);
    expect(s.state().motion.wheel.owed[DIFF_PANE]).toBe(0);
    clock(FRAME_MS * 2);
    onMouse(sgr(WHEEL_DOWN, at.x, at.y));
    clock(FRAME_MS * 2 + 1);
    onMouse(sgr(WHEEL_DOWN, at.x, at.y));
    expect(s.state().motion.wheel.owed[DIFF_PANE]).toBe(-1);
    const before = back(DIFF_PANE);
    s.patch({ cockpit: boardLocalTo(selectBoardTab(s.state().ui.cockpit, 'review'), { top: 0 }) });
    expect(s.state().motion.wheel.owed[DIFF_PANE]).toBe(0);
    release(s, FRAME_MS);
    expect(tabOf(s.state().ui.cockpit).boardLocal?.review?.top).toBe(0);
    s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'changes') });
    expect(back(DIFF_PANE)).toBe(before);
  });
});

/** The Briefy tab wide enough for the board beside the conversation, with more running tasks than fit in its list
 *  (the owner, 2026-10-17: "board is not scrollable"). The approved compact lanes now fit the original 22 tasks. */
const BOARD_SIZE = { cols: 160, rows: 45 };
const BOARD_TASKS = BOARD_SIZE.rows;
const FIRST_TASK = 682;
const boardStand = () => {
  const { s, painter, build, at } = pointerStand({ size: BOARD_SIZE });
  const onMouse = build();
  for (let i = 0; i < BOARD_TASKS; i += 1) {
    const id = String(FIRST_TASK + i);
    for (const e of taskStarted({ taskId: id, workerId: `w${id}`, repo: REPO, brief: `task ${id} does a thing` })) s.event({ ...e, seq: e.seq + i * 2, at: e.at + i * 2 });
  }
  // The approved board shows a calm inspector until a row is explicitly picked.
  s.patch({ boardAt: String(FIRST_TASK) });
  const r = rectsIn(s);
  const pane = boardPane(boardOf(s.frame(), { focused: false }), r.diff);
  const { field, top } = windowInto(pane, r.diff);
  const row = pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key === String(FIRST_TASK)) ?? -1;
  if (row < top || row >= top + field.h) throw new Error('first task is not drawn');
  const over = { x: field.x + 3, y: field.y + row - top };
  const drawn = (): readonly string[] => {
    painter.paintNow();
    return painter.frame().map((l) => l.slice(r.diff.x, r.diff.x + r.diff.w));
  };
  // Read the fixture's task titles only on list rows; the inspector repeats the selected title below the list.
  const ids = (): readonly number[] => {
    const lines = drawn();
    const pane = boardPane(boardOf(s.frame(), { focused: false }), r.diff);
    const { field } = windowInto(pane, r.diff);
    return (pane.hits ?? []).flatMap((hit, i) => hit?.kind === 'board'
      ? /task (\d+)/u.exec(lines[field.y - r.diff.y + i] ?? '')?.slice(1).map(Number) ?? []
      : []);
  };
  let ms = 0;
  /** One notch, apart from the last: a mouse's, paid whole at once. */
  const notch = (button: number): void => {
    ms += APART_MS;
    at(ms);
    onMouse(sgr(button, over.x, over.y));
  };
  return { s, r, over, drawn, ids, notch };
};

describe('the wheel over the board beside the Briefy tab', () => {
  it('scrolls its list down and back up through the region under the pointer, the light and its detail left alone', () => {
    const { s, r, over, drawn, ids, notch } = boardStand();
    const board = boardOf(s.frame(), { focused: false });
    const { width } = windowInto(boardPane(board, r.diff), r.diff);
    const head = inspectorLines(litRow(board), width, { air: false, full: false }, board)[0]
      ?.slice(3).map((cell) => cell.text).join('').trimEnd();
    const before = ids();
    const start = regionUnder(s, over.x, over.y);
    expect(before[0]).toBe(FIRST_TASK);
    // One list: the wheel anywhere over the board moves the board's own place.
    expect(start).toMatchObject({ id: BOARD_PANE, rect: r.diff });
    const from = start?.back ?? 0;
    for (let i = 0; i < 3; i += 1) notch(WHEEL_DOWN);
    expect(regionUnder(s, over.x, over.y)?.back).toBe(from + UI.wheelLines * 3);
    const first = ids()[0] ?? 0;
    expect(first).toBeGreaterThan(FIRST_TASK);
    // The lane scrolled into keeps its heading at the top of the list.
    expect(drawn().map((l) => l.replace(/[│\s]+/gu, ' ').trim())).toContain(`▼ Working ${String(BOARD_TASKS)}`);
    expect(s.state().ui.boardAt).toBe(String(FIRST_TASK));
    expect(drawn().filter((l) => head !== undefined && l.includes(head))).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) notch(WHEEL_UP);
    expect(regionUnder(s, over.x, over.y)?.back).toBe(from);
    expect(ids()).toEqual(before);
  });
});

describe('the wheel over the dock’s own parts', () => {
  it('scrolls the conversation from the dial word on the status line and from the line you type on', () => {
    const { onMouse, spot, rects, back, at } = rowStand({ open: true });
    const dial = spot(rects().dock, 'auto-edits');
    onMouse(sgr(WHEEL_UP, dial.x, dial.y));
    expect(back(DOCK_PANE)).toBe(UI.wheelLines);
    at(APART_MS);
    const draft = spot(rects().dock, 'Ask Briefy');
    onMouse(sgr(WHEEL_UP, draft.x, draft.y));
    expect(back(DOCK_PANE)).toBe(UI.wheelLines + UI.wheelLines);
  });
});

describe('the region under a cell, as the replay reads it (T21)', () => {
  it('names the dock, the diff and a sidebar half with their rectangles, how far back each stands, and nothing on the strip', () => {
    const { s, onMouse, spot, rects } = rowStand({ open: true });
    const r = rects();
    const draft = spot(r.dock, 'Ask Briefy');
    expect(regionUnder(s, draft.x, draft.y)).toEqual({ id: DOCK_PANE, rect: r.dock, back: 0, owed: 0, room: s.rooms()[DOCK_PANE] });
    onMouse(sgr(WHEEL_UP, draft.x, draft.y));
    expect(regionUnder(s, draft.x, draft.y)?.back).toBe(UI.wheelLines);
    const head = spot(r.diff, 'hunk line 0');
    expect(regionUnder(s, head.x, head.y)).toMatchObject({ id: DIFF_PANE, rect: r.diff, back: 0 });
    expect(regionUnder(s, 3, 3)).toEqual({ id: 'repos', rect: r.sidebar, back: 0, owed: 0, room: null });
    expect(regionUnder(s, r.work.x + 2, 0)).toBeNull();
  });
});

// A region scrolled back stays on its row while rows arrive under it — in **every frame that is painted**, not
// only in the frame after the next settle (§2, §8, row 18 of 2026-09-16). The anchor ran at the head of a
// settle, and a settle follows an input or a batch of events; but a worker's screen lands from the daemon on a
// promise and paints at once, `say` puts a line in the conversation and paints at once, and neither is a settle.
// So the frame painted from the landed rows was one the anchor had not seen: the view drifted by what arrived,
// and the next settle snapped it back. Measured on the fake terminal: four frames painted while rows arrived,
// all four with the top row moved by two or three. That flicker is what the owner called lagging.
//
// Read **without** `flush()`: a flush settles, and a settle is exactly what hid this.
import { describe, expect, it } from 'vitest';
import { atRest, createAnchor } from './anchor.js';
import { createSession } from './session.js';
import { DOCK_PANE, emptyCockpit, scrolledIn, tabOf, withTab, type Cockpit } from '../ui/cockpit-tree.js';
import { MAX_TRANSCRIPT_LINES } from '../ui/keys.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { fakeClient, TEST_CAPS } from '../evals/frame-fixture.js';
import { UI } from '../core/budgets.js';
import { asStamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { FRAME_MS } from '../ui/coalesce.js';
import { attached, IN_PANE_COLUMN, screenOf, sgr, TOP_CONTENT_ROW, topOf, WHEEL_UP, withCrew, WORK_PANE } from '../evals/shared/cockpit-stand.js';

/** The stand's own repo, so the event is this folder's and not a foreign one. */
const REPO = '/tmp/r0';
const NOTCHES = 3;
const POLL_MS = 2;
/** Long enough for the batch to drain, the screen to be asked for, the answer to land and the frame to paint: 200 ms of
 *  `POLL_MS` sleeps, longer on a loaded runner (rule 3: looks counted, not a stopwatch). */
const WATCH_POLLS = 100;
const ARRIVED = 5;
/** A row inside the work pane whatever the dock's height: under the whole suite's load the dock has been seen
 *  standing at row 17 rather than `DOCK_DEFAULT`'s 26, and a notch fed at the stand's `IN_PANE` (20) then scrolled
 *  the dock while the pane it was aimed at stood still. The pane's first content rows are its own on any layout. */
const IN_WORK_PANE = TOP_CONTENT_ROW + 1;
/** How many notches, a frame apart, the whole suite's load may hold the client's first frames back for before a notch
 *  can reach a pane: three seconds' worth on a quiet runner. */
const SCROLL_BACK_NOTCHES = 160;

describe('a frame is never painted unanchored', () => {
  it('rows landing on a scrolled-back worker pane leave every painted frame on the row it held', async () => {
    const screen = { grew: 0 };
    // The worker's terminal is opened by hand (P1), and the pane scrolled back three notches, a frame apart.
    const { app, term, emit, calls } = await attached(await withCrew({ screen: () => screenOf(screen.grew) }));
    app.flush();
    const live = topOf(app, WORK_PANE, TOP_CONTENT_ROW);
    // The precondition is asserted, not assumed: under the whole suite's load a notch fed before the client's
    // first frame is painted reaches no pane, and a pane that never scrolled back is anchored on nothing — the
    // rows then land in plain view and read exactly like the drift this test exists to catch (merge, 2026-09-16).
    for (let i = 0; i < NOTCHES || (topOf(app, WORK_PANE, TOP_CONTENT_ROW) === live && i < SCROLL_BACK_NOTCHES); i += 1) {
      term.feed(sgr(WHEEL_UP, IN_PANE_COLUMN, IN_WORK_PANE));
      await sleep(FRAME_MS + POLL_MS);
    }
    app.flush();
    const held = topOf(app, WORK_PANE, TOP_CONTENT_ROW);
    expect(held).toMatch(/^line \d+$/u);
    expect(held, 'the pane never scrolled back — no notch reached it').not.toBe(live);
    // Rows arrive: the daemon's screen has grown, and the client is told so and asks for it again.
    screen.grew = ARRIVED;
    const asked = calls.filter((c) => c === 'task.screen').length;
    let wrote = term.written.length;
    emit(asStamped({ type: 'worker.screen', workerId: 'w0', seq: 1 }, { seq: 1, repo: REPO }));
    // Every frame that reached the terminal while the rows landed, and the last frame planned — which may have
    // written nothing at all, because an anchored frame whose rows arrived below the window looks the same.
    const painted: string[] = [];
    for (let polls = 0; polls < WATCH_POLLS; polls += 1) {
      await sleep(POLL_MS);
      if (term.written.length === wrote) continue;
      wrote = term.written.length;
      painted.push(topOf(app, WORK_PANE, TOP_CONTENT_ROW));
    }
    painted.push(topOf(app, WORK_PANE, TOP_CONTENT_ROW));
    app.quit();
    // The screen was asked for again, so the rows did land — what is asserted is that no frame showed it.
    expect(calls.filter((c) => c === 'task.screen').length).toBeGreaterThan(asked);
    expect(painted).toEqual(painted.map(() => held));
  });
});

// 2026-10-23: every pane's rows were counted and every pane's room laid out before each paint, a keystroke's too — 18% of
// a key's cost on a 200-row board — while a pane at its live end with nothing unseen comes out of the anchor as it went
// in. The anchor counts nothing then; a pane read back, or holding rows unseen, is held as before.
describe('a cockpit at rest', () => {
  it('is every pane at its live end with nothing unseen, and nothing else', () => {
    const tab = tabOf(emptyCockpit);
    const pane = Object.keys(tab.panes)[0] ?? 'p1';
    const at = (back: number, unseen?: number): Cockpit => withTab(emptyCockpit, (t) => ({ ...t, panes: { ...t.panes, [pane]: { subject: null, back, ...(unseen === undefined ? {} : { unseen }) } } }));
    expect(atRest(at(0))).toBe(true);
    expect(atRest(at(3))).toBe(false);
    expect(atRest(at(0, 2))).toBe(false);
  });
});

/** A conversation at its caps, read back through: past `MAX_TRANSCRIPT_LINES` every new line drops the oldest one, and
 *  past `UI.streamLines` rows the dock cuts its top. What is asserted is the rows in view, counted from the bottom one. */
const IN_VIEW = 10;
const BACK = 60;
const TOP = 99_999;
/** So many one-row notes, the first of them as tall as `first` says. */
const tall = (lines: number, first: readonly number[] = []): readonly number[] => Array.from({ length: lines }, (_, i) => first[i] ?? 1);
const said = (name: string, rows: number): string => Array.from({ length: rows }, (_, i) => `${name} row ${String(i)}`).join('\n');
const chat = () => {
  const s = createSession({ repo: '/a', candidate: 'front', adapters: [], pending: [], fronts: null, board: [], profile: 'manual', tail: [], client: fakeClient(() => null).client, caps: TEST_CAPS }, { cols: 120, rows: 40 });
  const paint = createAnchor(s);
  const dock = () => tabOf(s.state().ui.cockpit).panes[DOCK_PANE];
  const room = () => s.rooms()[DOCK_PANE] ?? { total: 0, shown: 0 };
  let seq = 0;
  const back = (up: number): void => { s.patch({ cockpit: scrolledIn(s.state().ui.cockpit, DOCK_PANE, up, room()) }); paint(); };
  const view = (): readonly string[] => {
    paint();
    const rows = (cockpitFrom(s.frame()).dock?.lines ?? []).map((r) => r.map((cell) => cell.text).join('').trimEnd());
    const end = rows.length - (dock()?.back ?? 0);
    return rows.slice(Math.max(0, end - IN_VIEW), end);
  };
  return {
    s, paint, dock, room, back, view,
    /** Notes, each as many rows tall as `rows` says. */
    notes: (name: string, rows: readonly number[]): void => {
      for (const [i, height] of rows.entries()) s.dispatch({ type: 'local.note', text: said(`${name} ${String(i)}`, height) });
    },
    event: (e: Parameters<typeof asStamped>[0]): void => { seq += 1; s.event(asStamped(e, { seq })); },
    /** Scrolled back, and what is in view there. */
    readBack: (): readonly string[] => { back(BACK); return view(); },
  };
};

describe('a conversation at its caps, scrolled back', () => {
  it.each([
    { drops: 'a line of one row', old: [1, 1], added: [4], unseen: 5 },
    { drops: 'a line of three rows', old: [1, 3], added: [4], unseen: 5 },
    { drops: 'a line of six rows', old: [1, 6], added: [4], unseen: 5 },
    { drops: 'several lines between two paints', old: [1, 2, 5, 1, 4], added: [1, 3, 2, 6], unseen: 16 },
  ])('keeps its rows in view when what arrives drops $drops', ({ old, added, unseen }) => {
    const c = chat();
    c.notes('old', tall(MAX_TRANSCRIPT_LINES + 1, old));
    const held = c.readBack();
    expect(held.some((r) => r.includes('old '))).toBe(true);
    c.notes('new', added);
    expect(c.view()).toEqual(held);
    // The rows added and the blank one over each block, whatever left the top.
    expect(c.dock()?.unseen).toBe(unseen);
  });

  it('keeps them through the first drop, which puts the `older` row at the top', () => {
    const c = chat();
    c.notes('old', tall(MAX_TRANSCRIPT_LINES, [3]));
    const held = c.readBack();
    expect(c.s.state().screen.older).toBeUndefined();
    c.notes('new', [1]);
    expect(c.view()).toEqual(held);
    expect(c.s.state().screen.older).toBe(true);
    expect(c.dock()?.unseen).toBe(2);
  });

  it('keeps them while a reply grows in place and the oldest lines drop', () => {
    const c = chat();
    c.notes('old', tall(MAX_TRANSCRIPT_LINES + 1, [1, 4, 2, 5, 3]));
    c.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why' });
    const held = c.readBack();
    for (let i = 0; i < 4; i += 1) {
      c.event({ type: 'turn.delta', turnId: 't1', text: `${said(`reply ${String(i)}`, 3)}\n\n` });
      c.notes('beside', [1]);
      expect(c.view()).toEqual(held);
    }
  });

  it('keeps them past the rows the dock holds, with every line still in the room', () => {
    const c = chat(), rows = 6;
    c.notes('old', Array.from({ length: Math.ceil(UI.streamLines / rows) + 1 }, () => rows));
    const held = c.readBack();
    expect(c.room().total).toBe(UI.streamLines);
    expect(c.s.state().screen.older).toBeUndefined();
    c.notes('new', [4]);
    expect(c.view()).toEqual(held);
  });

  it('ends on the oldest row once the rows in view have left the top, and never above it', () => {
    const c = chat();
    c.notes('old', tall(MAX_TRANSCRIPT_LINES + 1));
    c.back(TOP);
    expect(c.dock()?.back).toBe(c.room().total - c.room().shown);
    c.notes('new', tall(20));
    c.paint();
    expect(c.dock()?.back).toBe(c.room().total - c.room().shown);
  });
});

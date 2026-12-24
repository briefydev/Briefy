// The docked supervisor (P6): on every tab, with the one composer inside it, and no worker pane drawing a
// composer or a status line of its own.
//
// The owner drove the supervisor as a leaf of the tab's tree and then a worker beside it and could not tell the
// two apart — "both look like a chat with a line to type into". This file is the assertion that only one of the
// regions on screen has a line to type into, whatever the tab holds.
import { describe, expect, it } from 'vitest';
import { rowTexts, wideFrame, withWorker } from '../../evals/frame-fixture.js';
import { cockpitFrom, dockRowsIn, dockRowsOf } from './cockpit-live.js';
import { cockpitScreen } from './cockpit.js';
import { composerRect, DOCK_COLLAPSED, DOCK_DEFAULT, DOCK_ID, dockRows, DOCK_MIN } from './cockpit-dock.js';
import { DOCK_PANE, focusPane, nextRegion, panesIn, showIn, split, tabOf, zoomDock, foldDock } from '../cockpit-tree.js';
import { layout } from './layout.js';
import { targetAt } from './cockpit-hit.js';
import type { FrameInput } from './frame.js';
import { asStamped } from '../../core/events.js';
import { initial, reduce } from '../state.js';

/** The prompt the composer draws on its first row: the one input affordance on the screen. */
const PROMPT = '❯ ';
/** The dial as the bar draws it, mark, word and the key that turns it: a fact the status line alone shows (the design of
 *  2026-10-22 put `shift+tab` back beside it, as the reference CLIs' footers say it). */
const DIAL = '▸ auto-edits · shift+tab  ';

const framed = (over: (f: FrameInput) => FrameInput = (f) => f): FrameInput => over(wideFrame());

/** The dock's rows on this frame, and the work area it could take at most. */
const dockOf = (f: FrameInput, ui: FrameInput['ui'] = f.ui): number => dockRowsOf({ columns: f.size.columns, rows: f.size.rows, ui });
const workRows = (f: FrameInput): number => layout(f.size.columns, f.size.rows, { sidebarWidth: f.ui.cockpitAt.width }).work.h;

const drawn = (f: FrameInput): readonly string[] => rowTexts(cockpitScreen(cockpitFrom(f)));

/** A tab of four panes, split beside and under, which is the shape the brief asks for a frame of. */
const fourPanes = (f: FrameInput): FrameInput => {
  let c = f.ui.cockpit;
  for (const how of ['beside', 'under', 'beside'] as const) c = split(c, how);
  return { ...f, ui: { ...f.ui, cockpit: c } };
};

describe('the dock is on every tab, and it is the only thing you can type into', () => {
  for (const [name, over] of [['one pane', (f: FrameInput): FrameInput => f], ['four panes', fourPanes]] as const) {
    it(`draws one composer and one status line on a tab of ${name}`, () => {
      const f = framed(over);
      const rows = drawn(f);
      // One prompt on the whole screen, and it is the dock's.
      expect(rows.filter((row) => row.includes(PROMPT))).toHaveLength(1);
      // One status line: the dial appears once, on the dock's last inner row.
      expect(rows.filter((row) => row.includes(DIAL))).toHaveLength(1);
      const at = layout(f.size.columns, f.size.rows, { ...cockpitFrom(f).geometry }).dock;
      expect(rows.findIndex((row) => row.includes(PROMPT))).toBeGreaterThanOrEqual(at.y);
      // …and the panes above it are pictures: none of them carries a composer of its own.
      const view = cockpitFrom(f);
      expect(view.panes.length).toBe(name === 'one pane' ? 1 : 4);
      for (const pane of view.panes) expect(pane.lines.slice(0, pane.lines.length).some((line) => line.map((cell) => cell.text).join('').includes(PROMPT))).toBe(false);
    });
  }

  it('a tab never holds a transcript leaf: a pane with no worker is an empty picture', () => {
    const view = cockpitFrom(framed());
    expect(view.panes[0]?.title).toBe('no worker');
    expect(view.dock?.title).toBe(view.sidebar.repos.find((r) => r.focused)?.name ?? view.dock?.title);
  });

  it('is a named region like the diff pane, and Tab walks in and out of it', () => {
    const f = framed((x) => withWorker(x));
    // The keys open in it (T62 row 1), so Tab's first step is out to the work pane — and its next is back.
    const out = nextRegion(f.ui.cockpit, { diff: false });
    expect(out).toBe(panesIn(tabOf(f.ui.cockpit).tree)[0]);
    expect(nextRegion(focusPane(f.ui.cockpit, out), { diff: false })).toBe(DOCK_PANE);
    expect(DOCK_PANE).toBe(DOCK_ID);
  });

  it('never shows a worker: a row picked while the dock has the keys lands in the pane above it', () => {
    const f = framed();
    const onDock = { ...f.ui.cockpit, tabs: f.ui.cockpit.tabs.map((t, i) => (i === f.ui.cockpit.at ? { ...t, focused: DOCK_PANE } : t)) };
    const after = showIn(onDock, '60');
    expect(tabOf(after).panes[DOCK_PANE]).toBeUndefined();
    expect(Object.values(tabOf(after).panes).map((p) => p.subject)).toEqual(['60']);
    // …and the keys stay in the dock, which is where you were typing.
    expect(tabOf(after).focused).toBe(DOCK_PANE);
  });
});

describe('collapsed, zoomed, and how many rows it takes', () => {
  it('collapsed leaves only the line you type on, its air and rule, and the bar', () => {
    const f = framed((x) => ({ ...x, ui: { ...x.ui, cockpit: foldDock(x.ui.cockpit) } }));
    const view = cockpitFrom(f);
    const at = layout(f.size.columns, f.size.rows, { ...view.geometry }).dock;
    expect(at.h).toBe(DOCK_COLLAPSED);
    const inner = composerRect(view.dock ?? { title: '', lines: [], strip: { composer: { text: '' } } }, at);
    // Four rows inside the box: air, the line, its rule, and the status line under them — no conversation.
    expect(inner.h).toBe(DOCK_COLLAPSED - 2);
    const rows = drawn(f).slice(at.y, at.y + at.h);
    expect(rows[1] ?? '').not.toContain(PROMPT);
    expect(rows[2] ?? '').toContain(PROMPT);
    expect(rows[3] ?? '').toMatch(/─{8}/u);
    expect(rows[4] ?? '').toContain(DIAL);
    expect(rows).toHaveLength(DOCK_COLLAPSED);
  });

  // The owner, 2026-09-25: four lines typed on a worker tab showed the last word alone. The fold keeps its one
  // line in the layout — the panes, and the worker's `stty` with them, never move while you type — and the box
  // rises over the panes to show the draft whole, up to the composer's six rows.
  const typed = (text: string, size?: FrameInput['size']): FrameInput =>
    framed((x) => ({ ...x, ...(size === undefined ? {} : { size }), ui: { ...x.ui, cockpit: foldDock(x.ui.cockpit) }, editor: { ...x.editor, text, cursor: text.length } }));
  const rectsOf = (f: FrameInput, rise?: number): ReturnType<typeof layout> =>
    layout(f.size.columns, f.size.rows, { ...cockpitFrom(f).geometry, ...(rise === undefined ? {} : { rise }) });

  it('collapsed, a draft of four lines rises over the panes whole, and the panes keep their rows', () => {
    const f = typed('one\ntwo\nthree\nfour');
    const view = cockpitFrom(f);
    const r = rectsOf(f);
    const laid = rectsOf(f, 0);
    expect(r.work).toEqual(laid.work);
    expect(r.dock.h).toBe(DOCK_COLLAPSED + 3);
    expect(r.dock.y + r.dock.h).toBe(laid.dock.y + laid.dock.h);
    const rows = drawn(f).slice(r.dock.y, r.dock.y + r.dock.h);
    expect(rows[0] ?? '').toContain('collapsed');
    expect(rows[2] ?? '').toContain(`${PROMPT}one`);
    for (const [i, word] of ['two', 'three', 'four'].entries()) expect(rows[3 + i] ?? '').toContain(word);
    expect(rows[6] ?? '').toMatch(/─{8}/u);
    expect(rows[7] ?? '').toContain(DIAL);
    // The caret on the last line, and a press on the first line is the composer's, not the pane's under it.
    expect(cockpitScreen(view).caret?.row).toBe(r.dock.y + 5);
    expect(targetAt(view, r.dock.x + 4, r.dock.y + 2, { cols: f.size.columns, rows: f.size.rows })).toMatchObject({ kind: 'composer', row: 0 });
  });

  it('collapsed, a draft past six rows is windowed on six, and the Briefy tab never rises', () => {
    const f = typed(Array.from({ length: 10 }, (_, i) => `line ${String(i + 1)}`).join('\n'));
    const r = rectsOf(f);
    expect(r.dock.h).toBe(DOCK_COLLAPSED + 5);
    const rows = drawn(f).slice(r.dock.y, r.dock.y + r.dock.h);
    expect(rows[2] ?? '').toContain(`${PROMPT}line 5`);
    expect(rows[7] ?? '').toContain('line 10');
    const front = { ...f, ui: { ...f.ui, cockpit: { ...f.ui.cockpit, front: true } } };
    expect(cockpitFrom(front).geometry?.rise).toBe(0);
  });

  it('collapsed on a short terminal, the rise stops short of the panes and the bar stays inside the box', () => {
    const f = typed('one\ntwo\nthree\nfour\nfive\nsix', { columns: 100, rows: 12 });
    const r = rectsOf(f);
    expect(r.work).toEqual(rectsOf(f, 0).work);
    expect(r.dock.y).toBeGreaterThanOrEqual(r.work.y + 2);
    const rows = drawn(f).slice(r.dock.y, r.dock.y + r.dock.h);
    expect(rows.at(-2) ?? '').toContain(DIAL);
    expect(rows.some((row) => row.includes('six'))).toBe(true);
  });

  it('zoomed it is the whole work area, and unzooming gives the panes back', () => {
    const f = framed((x) => ({ ...x, ui: { ...x.ui, cockpit: zoomDock(x.ui.cockpit) } }));
    expect(dockOf(f)).toBe(workRows(f));
    expect(cockpitFrom(framed((x) => withWorker(x))).geometry?.dock).toBeLessThan(workRows(f));
  });

  it('takes the work area while no pane has a worker, and gives it back the moment one does (2026-09-24 drive)', () => {
    const f = framed((x) => ({ ...x, ui: { ...x.ui, cockpitAt: { ...x.ui.cockpitAt, dock: DOCK_DEFAULT } } }));
    expect(dockOf(f)).toBe(workRows(f));
    // Tab has no empty picture to walk to; a folded dock stays folded.
    expect(nextRegion(f.ui.cockpit, { diff: false })).toBe(DOCK_PANE);
    expect(dockOf(f, { ...f.ui, cockpit: foldDock(f.ui.cockpit) })).toBe(DOCK_COLLAPSED);
    expect(dockOf(f, withWorker(f).ui)).toBeLessThan(workRows(f));
    // A size somebody dragged it to is theirs, empty tab or not.
    expect(dockOf(f, { ...f.ui, cockpitAt: { ...f.ui.cockpitAt, dock: 20 } })).toBe(20);
  });

  it('zooming clears the fold: one hides the conversation and the other exists to show it', () => {
    const folded = foldDock(framed().ui.cockpit);
    expect(zoomDock(folded).dockCollapsed).toBe(false);
    expect(zoomDock(folded).dockZoomed).toBe(true);
  });

  it('holds what the owner dragged it to, and always leaves the panes room', () => {
    expect(dockRows({ want: 20, work: 40 })).toBe(20);
    expect(dockRows({ want: 2, work: 40 })).toBe(DOCK_MIN);
    // Dragged past the ceiling it stops short, so a worker's picture never disappears entirely.
    expect(dockRows({ want: 99, work: 40 })).toBe(37);
    expect(dockRows({ want: 20, work: 0 })).toBe(0);
  });

  // The R20 review of pass 3. The panes' `PANE_KEEP` was the *high* bound and the high one wins where the two
  // bounds cross, so a short terminal squeezed the dock under its own collapsed floor and the composer went
  // with it: at six rows the dock was three, and `composerRect` had nothing at all once the box had its two.
  it('never falls under a collapsed dock, taking the rows off the panes instead', () => {
    // `PANE_KEEP` as the high bound used to win: at a work area of five the dock came out at two, which is its
    // two borders and nothing between them.
    for (const work of [1, 2, 3, 4, 5, 6, 8, 12, 20, 39]) expect(dockRows({ want: 14, work })).toBeGreaterThanOrEqual(Math.min(work, DOCK_COLLAPSED));
    // Where there is room for both, nothing moves: the panes still keep their three rows.
    expect(dockRows({ want: 14, work: 39 })).toBe(14);
    expect(dockRows({ want: 99, work: 40 })).toBe(37);
  });

  // The owner, 2026-10-22 ("A"): while you talk to Briefy the dock opens to half the work area — the conversation is the
  // screen, as in the reference CLIs — and stays so while the answer is read, then goes back to the size you gave it.
  it('opens to half the work area while you talk, and goes back 20 s after the answer', () => {
    const f = framed();
    const work = workRows(f);
    const resting = dockRowsIn(f);
    const typing = { ...f, editor: { ...f.editor, text: 'merge g125' } };
    expect(dockRowsIn(typing)).toBe(Math.max(resting, Math.round(work / 2)));
    const turn = [
      asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'merge g125' }, { seq: 1, at: 0, repo: '' }),
      asStamped({ type: 'turn.delta', turnId: 't1', text: 'Merged g125.' }, { seq: 2, at: 900, repo: '' }),
      asStamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 12_000 }, { seq: 3, at: 1_000, repo: '' }),
    ].reduce(reduce, initial('front'));
    const answered = (now: number): FrameInput => ({ ...f, conversation: { ...f.conversation, now, screen: turn } });
    expect(dockRowsIn(answered(5_000))).toBe(dockRowsIn(typing));
    expect(dockRowsIn(answered(30_000))).toBe(resting);
    // The panes' terminals are never told the taller size: the engine asks without `talking`.
    expect(dockOf(typing)).toBe(resting);
    // Its edge says why it is taller, and once answered how long it stays so, a second at a time (the design, 2026-10-22).
    const edge = (g: FrameInput): string => drawn(g).find((r) => r.includes(`┌ ${g.live.repo} `)) ?? '';
    // The long words where they end before the grip in the edge's middle, else the short ones: never under the grip.
    expect(edge(typing)).toMatch(/· (?:open to )?half the screen while you talk ─+━━━/u);
    expect(edge(answered(5_000))).toMatch(/· (?:answered · )?shrinks back (?:to the size you set )?in 16s ─+━━━/u);
    expect(edge(answered(30_000))).not.toContain('·');
    expect(edge(answered(30_000))).toContain(`┌ ${f.live.repo} `);
  });

  it.each([120, 80, 50])('stays small while a command runs, and opens to its answer for 20 s, at %i columns', (columns) => {
    const base = framed(), f = { ...base, size: { ...base.size, columns } };
    const running = reduce(initial('front'), asStamped({ type: 'turn.started', turnId: 't1', kind: 'command', input: '/pause 3' }, { seq: 1, at: 0, repo: '' }));
    const done = [
      asStamped({ type: 'turn.delta', turnId: 't1', text: 'paused #3' }, { seq: 2, at: 900, repo: '' }),
      asStamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, { seq: 3, at: 1_000, repo: '' }),
    ].reduce(reduce, running);
    const at = (screen: typeof running, now: number): FrameInput => ({ ...f, conversation: { ...f.conversation, now, screen } });
    expect(dockRowsIn(at(running, 500))).toBe(dockRowsIn(f));
    expect(dockRowsIn(at(done, 5_000))).toBe(Math.max(dockRowsIn(f), Math.round(workRows(f) / 2)));
    expect(dockRowsIn(at(done, 30_000))).toBe(dockRowsIn(f));
    const rows = drawn(at(done, 5_000));
    expect(rows.filter((r) => r.includes('❯ /pause 3'))).toHaveLength(1);
    expect(rows.filter((r) => r.includes('paused #3'))).toHaveLength(1);
    process.stdout.write([500, 5_000, 30_000].map((now) => drawn(at(now === 500 ? running : done, now)).join("\n")).join("\n\n"));
  });

  it('promises no shrinking on a dock that fills the work area anyway (the Briefy tab)', () => {
    // The first-time walk, 2026-11-28: on the Briefy tab the dock is the whole work area, and its edge read "back to your
    // size in 20s" after every answer, for a change that never came.
    const f = framed((g) => ({ ...g, ui: { ...g.ui, cockpit: { ...g.ui.cockpit, front: true } } }));
    const turn = [
      asStamped({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'what does this do' }, { seq: 1, at: 0, repo: '' }),
      asStamped({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1_000 }, { seq: 2, at: 1_000, repo: '' }),
    ].reduce(reduce, initial('front'));
    const answered: FrameInput = { ...f, conversation: { ...f.conversation, now: 5_000, screen: turn } };
    expect(dockRowsIn(answered)).toBe(dockRowsIn({ ...answered, conversation: { ...answered.conversation, now: 30_000 } }));
    const edge = drawn(answered).find((r) => r.includes(`┌ ${f.live.repo} `)) ?? '';
    expect(edge).toContain(`┌ ${f.live.repo} `);
    expect(edge).not.toContain('shrinks');
    expect(edge).not.toContain('·');
  });

  it('draws a composer and a status line on a terminal too short for a pane and a dock both', () => {
    const rows = drawn({ ...framed(), size: { columns: 100, rows: 6 } });
    expect(rows).toHaveLength(6);
    // Before this the whole frame was two pane boxes and a rule: nothing to type into, and no bar.
    expect(rows.some((r) => r.includes(PROMPT))).toBe(true);
    expect(rows.some((r) => r.includes(DIAL))).toBe(true);
  });
});

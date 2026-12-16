import { describe, expect, it } from 'vitest';
import { layout, MAX_WIDTH, MIN_WIDTH, MOBILE_MAX } from './layout.js';
import { DOCK_MIN } from './cockpit-dock.js';
import type { Stamped } from '../../core/events.js';
import type { Look } from '../caps.js';
import { cockpitScreen, type View } from './cockpit.js';
import { cockpitFrom } from './cockpit-live.js';
import { COCKPIT_BROWSE_DEMO } from './cockpit-demo.js';
import { transcriptBlocks, transcriptRows } from '../conversation.js';
import { initial, reduce } from '../state.js';
import { paintRow } from '../paint/paint.js';
import { CHAT_TURN, frameInput } from '../../evals/frame-fixture.js';
import { gridOfScreen } from '../../evals/shared/screens/capture.js';
import { containersOf } from '../../evals/shared/layout/containers.js';
import { RULES, type Failure } from '../../evals/shared/layout/rules.js';
import { b7, b8 } from '../../evals/shared/layout/prose.js';

describe('the cockpit layout', () => {
  it('80x24: sidebar 26, one tab row, work takes the rest and the diff is a rectangle of no size', () => {
    expect(layout(80, 24)).toEqual({
      header: { x: 0, y: 0, w: 0, h: 0 },
      sidebar: { x: 0, y: 0, w: 26, h: 24 },
      tabbar: { x: 26, y: 0, w: 54, h: 1 },
      work: { x: 26, y: 1, w: 54, h: 23 },
      dock: { x: 26, y: 24, w: 54, h: 0 },
      diff: { x: 80, y: 1, w: 0, h: 23 },
    });
  });

  it('120x40 with a diff: the work area takes 0.62 of the surface and the diff the remainder', () => {
    expect(layout(120, 40, { diff: true })).toEqual({
      header: { x: 0, y: 0, w: 0, h: 0 },
      sidebar: { x: 0, y: 0, w: 26, h: 40 },
      tabbar: { x: 26, y: 0, w: 94, h: 1 },
      work: { x: 26, y: 1, w: 58, h: 39 },
      dock: { x: 26, y: 40, w: 58, h: 0 },
      diff: { x: 84, y: 1, w: 36, h: 39 },
    });
  });

  it('160x50 with a diff', () => {
    expect(layout(160, 50, { diff: true })).toEqual({
      header: { x: 0, y: 0, w: 0, h: 0 },
      sidebar: { x: 0, y: 0, w: 26, h: 50 },
      tabbar: { x: 26, y: 0, w: 134, h: 1 },
      work: { x: 26, y: 1, w: 83, h: 49 },
      dock: { x: 26, y: 50, w: 83, h: 0 },
      diff: { x: 109, y: 1, w: 51, h: 49 },
    });
  });

  it('50x20 is mobile: two header rows, no sidebar and no tab bar', () => {
    expect(layout(50, 20)).toEqual({
      header: { x: 0, y: 0, w: 50, h: 2 },
      sidebar: { x: 0, y: 0, w: 0, h: 0 },
      tabbar: { x: 0, y: 0, w: 0, h: 0 },
      work: { x: 0, y: 2, w: 50, h: 18 },
      dock: { x: 0, y: 20, w: 50, h: 0 },
      diff: { x: 0, y: 0, w: 0, h: 0 },
    });
  });

  it('the mobile threshold is herdr’s 64, not the brief’s 60', () => {
    expect(MOBILE_MAX).toBe(64);
    expect(layout(64, 20).header.h).toBe(2);
    expect(layout(65, 20).header.h).toBe(0);
    expect(layout(61, 20).sidebar.w).toBe(0);
  });

  it('collapsed: the sidebar folds to four columns and the surface takes what it gave up', () => {
    const r = layout(120, 40, { collapsed: true });
    expect(r.sidebar).toEqual({ x: 0, y: 0, w: 4, h: 40 });
    expect(r.work).toEqual({ x: 4, y: 1, w: 116, h: 39 });
  });

  it('a single tab with the bar hidden spends no row on it', () => {
    const r = layout(120, 40, { tabs: 1, hideTabBarWhenSingleTab: true });
    expect(r.tabbar).toEqual({ x: 26, y: 0, w: 94, h: 0 });
    expect(r.work).toEqual({ x: 26, y: 0, w: 94, h: 40 });
  });

  it('two tabs keep the bar even when hiding it for one was asked for', () => {
    expect(layout(120, 40, { tabs: 2, hideTabBarWhenSingleTab: true }).tabbar.h).toBe(1);
  });

  it('no diff: the work area is the whole surface and the diff collapses to zero width', () => {
    const r = layout(120, 40, { diff: false });
    expect(r.work.w).toBe(94);
    expect(r.diff.w).toBe(0);
  });

  it('folded to its rail (T15): the diff keeps one column at the surface’s right edge and the work area gives it up', () => {
    const r = layout(120, 40, { diff: false, rail: true });
    expect(r.work.w).toBe(93);
    expect(r.diff).toEqual({ x: 119, y: 1, w: 1, h: 39 });
    // The two still add back to the surface exactly, as they do with the pane open.
    expect(r.work.w + r.diff.w).toBe(94);
    // An open pane has its own `»` and needs no rail: the flag is read only when the diff is off.
    expect(layout(120, 40, { diff: true, rail: true })).toEqual(layout(120, 40, { diff: true }));
  });

  it('the sidebar is clamped to 18..36 and then held under the terminal', () => {
    expect(layout(120, 40, { sidebarWidth: 99 }).sidebar.w).toBe(MAX_WIDTH);
    expect(layout(120, 40, { sidebarWidth: 2 }).sidebar.w).toBe(MIN_WIDTH);
    expect(layout(120, 40, { sidebarWidth: 30 }).sidebar.w).toBe(30);
  });

  it('a terminal one row tall spends it on the surface, not on the tab bar', () => {
    const r = layout(120, 1);
    expect(r.tabbar.h).toBe(0);
    expect(r.work).toEqual({ x: 26, y: 0, w: 94, h: 1 });
  });

  it('the regions tile the terminal exactly: no column and no row is drawn twice or lost', () => {
    for (const [cols, rows] of [[80, 24], [120, 40], [160, 50], [65, 3]] as const) {
      for (const dock of [0, DOCK_MIN, 12]) {
        const r = layout(cols, rows, { diff: true, dock });
        expect(r.sidebar.w + r.tabbar.w).toBe(cols);
        expect(r.work.w + r.diff.w).toBe(r.tabbar.w);
        expect(r.tabbar.h + r.work.h + r.dock.h).toBe(rows);
        expect(r.diff.x).toBe(r.work.x + r.work.w);
        // The dock is the work area's own foot: same columns, and it starts where the panes stop (P6).
        expect(r.dock.x).toBe(r.work.x);
        expect(r.dock.w).toBe(r.work.w);
        expect(r.dock.y).toBe(r.work.y + r.work.h);
      }
    }
  });

  it('the dock takes its rows off the panes, never off the diff (P6)', () => {
    const bare = layout(120, 40, { diff: true });
    const docked = layout(120, 40, { diff: true, dock: 12 });
    expect(docked.work.h).toBe(bare.work.h - 12);
    expect(docked.dock.h).toBe(12);
    // A change is a document and the conversation is not about it: the diff keeps its full height beside both.
    expect(docked.diff).toEqual(bare.diff);
  });

  it('a dock taller than the work area takes the work area and no more', () => {
    const r = layout(120, 10, { dock: 99 });
    expect(r.dock.h).toBe(9);
    expect(r.work.h).toBe(0);
  });
});

// The spacing rules, scanned over the live frame, two turns of the conversation and the folder browser.
describe('E76 — breathing over the actual cockpit and transcript', () => {
  const look: Look = { depth: 'truecolor', theme: 'clay' };
  const chat: readonly Stamped[] = [
    ...CHAT_TURN,
    { type: 'turn.started', turnId: 't2', kind: 'chat', input: 'extract the limiter then', seq: 5, at: 0 },
    { type: 'turn.delta', turnId: 't2', text: 'Filed as a task.', seq: 6, at: 0 },
  ];
  const state = chat.reduce(reduce, initial('front'));
  const talkAt = (width: number): ReturnType<typeof transcriptRows> => transcriptRows(state, width, [], { look });
  const failuresOn = (view: View, cols: number, rows: number): readonly Failure[] => {
    const size = { cols, rows };
    const grid = gridOfScreen(cockpitScreen(view), { ...size, look });
    return containersOf(view, grid, size).flatMap((container) =>
      RULES.flatMap((rule) => rule(grid, container).map((failure) => ({ ...failure, rule: `${failure.rule} (${container.name})` }))));
  };

  it.each([[120, 40], [80, 24]])('e76-live — scans the live frame at %ix%i', (cols, rows) => {
    const view = cockpitFrom(frameInput({
      size: { rows, columns: cols },
      look,
      talk: talkAt(cols - 2),
      extra: { ...frameInput().extra, repos: [{ repo: '/a/p-map', name: 'p-map', attached: true, tasks: 1, counts: {}, branch: 'main', parent: '', git: 'repo' }] },
    }));
    // The dock alone closes on its status line, not on air (the owner, 2026-11-26: the blank row under the composer
    // "looks unnecessary"): B3 is waived on that one row — the dock's last inner row — and nowhere else.
    const dockFoot = (f: { readonly row: number; readonly rule: string }): boolean => f.row === rows - 2 && f.rule === 'B3 no blank row above the bottom border or footer (overlay)';
    expect(failuresOn(view, cols, rows).filter((f) => !dockFoot(f))).toEqual([]);
  });

  it.each([120, 80])('e76-transcript — scans two turns at %i columns', (cols) => {
    const width = cols - 2;
    const lines = talkAt(width).map((row) => paintRow(row, look));
    expect(b7(lines, transcriptBlocks(state, width, [], { look }))).toEqual([]);
    expect(b8(lines, width)).toEqual([]);
  });

  it('e76-browse — scans our folder browser', () => {
    const failures = failuresOn({ ...COCKPIT_BROWSE_DEMO, cols: 120, rows: 40 }, 120, 40);
    // A dialog's title sits on the row under its border, so B3's blank row is waived there.
    expect(failures.filter((f) => f.rule !== 'B3 no blank row under the top border (overlay)')).toEqual([]);
  });
});

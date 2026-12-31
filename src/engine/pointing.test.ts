// The pane's rows answer the pointer (slice #2), through the frame that was drawn: a press on a call folds or
// unfolds it, a press on a file's row opens the diff pane at that file, a press on the border between two panes
// picks it up and a move resizes them — and the first press on a pane that has not got the keys only gives it
// them. Every case feeds SGR bytes at a cell the frame put the thing in, and asserts the patch.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import type { ReviewHunk } from '../ui/review.js';
import { BOARD_PANE, DIFF_PANE, DOCK_PANE, boardLocalTo, boardTabOf, drawnTree, focusPane, selectBoardTab, selectedIn, split, tabOf } from '../ui/cockpit-tree.js';
import { foldKey } from '../ui/screens/diff.js';
import { paneRects, splitEdges } from '../ui/screens/cockpit-panes.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { foldGlyphAt } from '../ui/screens/cockpit.js';
import { gripsOf } from '../ui/screens/grips.js';
import { layout } from '../ui/screens/layout.js';
import { pointerStand, rectsIn } from './loop-fixture.js';
import { pressHovered } from './presses.js';

const NO_COPY = { copy: (): void => undefined, attach: (): void => undefined, run: (): void => undefined, picture: (): void => undefined };
import { routeKey } from '../ui/keymap.js';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { copyText, jumpTurn, selectedText, sendCopy } from './select.js';
import { cockpitScreen } from '../ui/screens/cockpit.js';

const ESC = String.fromCharCode(27);
const SIZE = { cols: 160, rows: 44 };
const ID = '60';
const WORKER = 'w60';
const at = 1_757_000_000_000;
const REPO = '/demo';
/** SGR's motion flag on the left button: a move while it is held. */
const MOVE = 32;
const WHEEL_UP = 64;
const SHIFT = 4;

const events: readonly Stamped[] = [
  { type: 'task.created', taskId: ID, brief: 'put the limiter on the retry path', compiled: null, seq: 1, at, repo: REPO },
  { type: 'task.started', taskId: ID, workerId: WORKER, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 2, at, repo: REPO },
  { type: 'worker.tool', id: 't1', taskId: ID, workerId: WORKER, name: 'Bash', input: { command: 'npm test' }, parent: null, seq: 3, at: at + 1, repo: REPO },
  { type: 'worker.result', taskId: ID, workerId: WORKER, id: 't1', tail: 'ok', ok: true, lines: ['ok'], seq: 4, at: at + 2, repo: REPO },
  { type: 'worker.tool', id: 'e1', taskId: ID, workerId: WORKER, name: 'Edit', input: { file_path: 'src/a.ts', old_string: 'const a = 1;', new_string: 'const a = 2;' }, parent: null, seq: 5, at: at + 3, repo: REPO },
];

/** Enough files that the diff pane's accordion has something to scroll to even folded, the worker's own file last. */
const HUNKS: readonly ReviewHunk[] = [
  ...Array.from({ length: 40 }, (_, i): ReviewHunk => ({ index: i, file: `src/f${String(i)}.ts`, added: 1, removed: 0, at: 1, lines: ['+x'] })),
  { index: 40, file: 'src/a.ts', added: 1, removed: 1, at: 1, lines: ['-const a = 1;', '+const a = 2;'] },
];

const report = (code: number, col: number, row: number, end: 'M' | 'm' = 'M'): string => `${ESC}[<${String(code)};${String(col + 1)};${String(row + 1)}${end}`;

/** A stand with a worker pane on #60, its two calls drawn, and the pointer over it. */
const onWorker = (over: Parameters<ReturnType<typeof pointerStand>['build']>[0] = {}, size = SIZE) => {
  const { s, painter, build } = pointerStand({ size });
  const said: string[] = [];
  const folds: { count: number } = { count: 0 };
  const onMouse = build({ say: (text) => { said.push(text); }, foldDiff: () => { folds.count += 1; }, ...over });
  for (const e of events) s.event(e);
  s.patch({ selected: ID, cockpit: selectedIn(s.state().ui.cockpit, ID) });
  const frame = (): readonly string[] => {
    painter.paintNow();
    return painter.frame();
  };
  const rects = (): ReturnType<typeof layout> => {
    return layout(size.cols, size.rows, cockpitFrom(s.frame()).geometry);
  };
  /** The first pane's rectangle. */
  const paneRect = (): ReturnType<typeof paneRects>[number]['rect'] => {
    const rect = paneRects(drawnTree(tabOf(s.state().ui.cockpit)), rects().work)[0]?.rect;
    if (rect === undefined) throw new Error('no pane');
    return rect;
  };
  /** The screen row inside the first pane that says `needle`. */
  const rowOf = (needle: string): { readonly x: number; readonly y: number } => {
    const rect = paneRect();
    const y = frame().findIndex((r) => r.slice(rect.x, rect.x + rect.w).includes(needle));
    if (y < 0) throw new Error(`no row says ${needle}`);
    return { x: rect.x + 5, y };
  };
  const click = (x: number, y: number): boolean => onMouse(report(0, x, y)) && onMouse(report(0, x, y, 'm'));
  /** A press on a row of a pane that has not got the keys: the first click only gives it them (`rowPressed`),
   *  and the keys open in the dock (T62 row 1) — so a case about what a row *does* clicks it twice. */
  const pressRow = (x: number, y: number): boolean => {
    click(x, y);
    return click(x, y);
  };
  return { s, said, folds, onMouse, frame, rects, paneRect, rowOf, click, pressRow };
};

// An open pane stays put, with a close icon.
describe('a press on a pane’s close mark', () => {
  it('draws `✕` on the worker pane’s top border, and one press there closes the pane and its tab', () => {
    const { s, frame, paneRect, click } = onWorker();
    const rect = paneRect();
    const x = rect.x + rect.w - 3;
    expect(frame()[rect.y]?.slice(x - 1, x + 2)).toBe(' ✕ ');
    expect(s.state().ui.cockpit).toMatchObject({ front: false });
    click(x, rect.y);
    // Its last pane closes the tab, and the last tab lands on the Briefy tab (`closePane`). The worker runs on.
    expect(s.state().ui.cockpit).toMatchObject({ tabs: [], front: true });
    expect(s.state().tree.tasks[ID]?.state).toBe('running');
  });
});

describe('a press on a call row', () => {
  it('opens the matching raw command and closes it through the existing fold map', () => {
    const { s, rowOf, pressRow, click, frame, rects } = onWorker();
    // The rows of the pane, not its live line: the line under them says the hovered call's why, command and all (T18
    // row 4), and since 2026-10-22 it sits under the last row rather than at the pane's foot.
    const paneText = (): string => {
      const r = rects().work;
      return frame().slice(r.y, r.y + r.h).map((row) => row.slice(r.x, r.x + r.w)).filter((row) => !row.includes(' · why: ')).join('\n');
    };
    expect(paneText()).not.toContain('npm test');
    expect(paneText()).toContain('⎿  ok');
    const spot = rowOf('Ran tests ▸');
    pressRow(spot.x, spot.y);
    expect(s.state().ui.callFolds).toEqual({ [`${ID}:t1:command`]: true });
    expect(s.state().motion.flashes[`${ID}:t1`]?.ink).toBe('accent');
    expect(paneText()).toContain('npm test');
    expect(paneText()).toContain('⎿  ok');
    const open = rowOf('Ran tests ▾');
    click(open.x, open.y);
    expect(s.state().ui.callFolds).toEqual({ [`${ID}:t1:command`]: false });
    expect(paneText()).not.toContain('npm test');
    expect(paneText()).toContain('⎿  ok');
  });

  it('the first press on a pane without the keys only gives it them; the second folds the call', () => {
    const { s, rowOf, click } = onWorker();
    s.patch({ cockpit: focusPane(s.state().ui.cockpit, DOCK_PANE) });
    const spot = rowOf('Editing a.ts');
    const foldsAfterClick = (): Readonly<Record<string, boolean>> => {
      click(spot.x, spot.y);
      return s.state().ui.callFolds;
    };
    expect(foldsAfterClick()).toEqual({});
    expect(tabOf(s.state().ui.cockpit).focused).not.toBe(DOCK_PANE);
    // Every edit is open by default (the design, 2026-10-22); the press folds it, keyed by the task and the call, and
    // lights the row.
    expect(foldsAfterClick()).toEqual({ [`${ID}:e1`]: false });
    expect(s.state().motion.flashes[`${ID}:e1`]).toBeDefined();
    expect(foldsAfterClick()).toEqual({ [`${ID}:e1`]: true });
  });

  it('a wheel over the rows scrolls and never folds', () => {
    const { s, rowOf, onMouse } = onWorker();
    const spot = rowOf('Editing a.ts');
    onMouse(report(WHEEL_UP, spot.x, spot.y));
    expect(s.state().ui.callFolds).toEqual({});
  });

  it('a shift-modified press is the terminal’s own selection: consumed, and nothing moves', () => {
    const { s, rowOf, onMouse } = onWorker();
    const spot = rowOf('Editing a.ts');
    const before = s.state().ui;
    expect(onMouse(report(SHIFT, spot.x, spot.y))).toBe(true);
    expect(s.state().ui).toBe(before);
  });
});

describe('a press on a file row', () => {
  it('selects the pane’s worker and opens Changes at that file’s change', () => {
    const { s, rowOf, pressRow, frame } = onWorker();
    s.setExtra((x) => ({ ...x, diff: { taskId: ID, hunks: HUNKS } }));
    const spot = rowOf('+ const a = 2;');
    pressRow(spot.x, spot.y);
    const view = cockpitFrom(s.frame());
    expect(view.board?.tab).toBe('changes');
    expect(s.state().ui.selected).toBe(ID);
    expect(tabOf(s.state().ui.cockpit).boardLocal?.changes).toEqual({ selected: 'src/a.ts', top: 0 });
    expect(frame().join('\n')).toContain('const a = 2;');
  });

  it('says so when git has no change for the file yet', () => {
    const { s, said, rowOf, pressRow } = onWorker();
    s.setExtra((x) => ({ ...x, diff: { taskId: ID, hunks: HUNKS.slice(0, 2) } }));
    const spot = rowOf('+ const a = 2;');
    pressRow(spot.x, spot.y);
    expect(said.join('\n')).toContain('src/a.ts');
    expect(tabOf(s.state().ui.cockpit).panes[DIFF_PANE]?.back ?? 0).toBe(0);
  });
});

describe('a press on the border between two panes', () => {
  /** The split's own grip (T20): the three cells `gripsOf` centred on the border, the only cells that drag it. */
  const dragged = () => {
    const stand = onWorker();
    stand.s.patch({ cockpit: split(stand.s.state().ui.cockpit, 'beside') });
    const work = stand.rects().work;
    const edge = splitEdges(drawnTree(tabOf(stand.s.state().ui.cockpit)), work)[0];
    if (edge === undefined) throw new Error('no split');
    const grip = gripsOf(cockpitFrom(stand.s.frame()), layout(SIZE.cols, SIZE.rows, { ...cockpitFrom(stand.s.frame()).geometry, diff: true })).find((g) => g.edge.kind === 'split');
    const cell = grip?.cells[1];
    if (cell === undefined) throw new Error('no grip on the split');
    return { ...stand, work, edge, y: cell.y, x: cell.x };
  };
  const ratio = (s: ReturnType<typeof onWorker>['s']): number => {
    const t = tabOf(s.state().ui.cockpit).tree;
    return 'at' in t ? t.at : -1;
  };

  it('picks the grip up, moves the split with the pointer, clamps, and lets go on release', () => {
    const { s, onMouse, work, x, y } = dragged();
    expect(onMouse(report(0, x, y))).toBe(true);
    expect(s.state().ui.dragging).toMatchObject({ edge: { kind: 'split', dir: 'beside', path: [] }, offset: 0 });
    onMouse(report(MOVE, work.x + Math.round(work.w * 0.2), y));
    expect(ratio(s)).toBeCloseTo(0.2, 1);
    onMouse(report(MOVE, work.x + 1, y));
    expect(ratio(s)).toBe(0.1);
    onMouse(report(0, work.x + 1, y, 'm'));
    expect(s.state().ui.dragging).toBeNull();
    expect(ratio(s)).toBe(0.1);
  });

  it('a bare press and release on the grip moves nothing', () => {
    const { s, onMouse, x, y } = dragged();
    const before = s.state().ui.cockpit;
    onMouse(report(0, x, y));
    onMouse(report(0, x, y, 'm'));
    expect(s.state().ui.cockpit).toEqual(before);
    expect(s.state().ui.dragging).toBeNull();
  });

  it('the rest of the border is a rule: a press on it beside the grip picks nothing up', () => {
    const { s, onMouse, edge, y } = dragged();
    onMouse(report(0, edge.at, y + 6));
    expect(s.state().ui.dragging).toBeNull();
    onMouse(report(0, edge.at, y + 6, 'm'));
  });
});

describe('a press on the retained pane tabs', () => {
  const headOf = (stand: ReturnType<typeof onWorker>, needle: string): { readonly x: number; readonly y: number } => {
    const diff = stand.rects().diff;
    const frame = stand.frame();
    const y = frame.findIndex((r) => r.slice(diff.x, diff.x + diff.w).includes(needle));
    if (y < 0) throw new Error(`no row says ${needle}`);
    return { x: (frame[y] ?? '').indexOf(needle, diff.x), y };
  };

  it.each([false, true])('cycles the compact 80x24 title with project front %s without moving selection', (front) => {
    const stand = onWorker({}, { cols: 80, rows: 24 });
    const { s, click } = stand;
    s.patch({ boardAt: ID, diffPin: 'on', cockpit: selectBoardTab({ ...s.state().ui.cockpit, front }, 'board') });
    for (const [tab, label] of [['changes', 'Changes'], ['review', 'Review'], ['checks', 'Checks'], ['board', 'Board']] as const) {
      const next = headOf(stand, '[ ]');
      expect(click(next.x, next.y)).toBe(true);
      expect(boardTabOf(s.state().ui.cockpit)).toBe(tab);
      const active = headOf(stand, label);
      expect(click(active.x, active.y)).toBe(true);
      expect(boardTabOf(s.state().ui.cockpit)).toBe(tab);
      expect(s.state().ui).toMatchObject({ boardAt: ID, selected: ID, cockpit: { front } });
      expect(tabOf(s.state().ui.cockpit).focused).toBe(front ? BOARD_PANE : DIFF_PANE);
    }
  });

  it.each([false, true])('switches every label and bracket with project front %s, preserving the row and worker', (front) => {
    const stand = onWorker();
    const { s, click } = stand;
    s.patch({ cockpit: { ...s.state().ui.cockpit, front }, boardAt: ID });
    s.patch({ cockpit: boardLocalTo(selectBoardTab(s.state().ui.cockpit, 'changes'), { selected: 'src/f1.ts', top: 0 }) });
    const before = tabOf(s.state().ui.cockpit);
    const reading = { taskId: ID, hunks: HUNKS.slice(0, 3) };
    s.setExtra((x) => ({ ...x, diff: reading, boardReads: { [before.id]: reading } }));
    const workers = s.state().ui.cockpit.tabs;
    const pane = front ? BOARD_PANE : DIFF_PANE;
    const expectHeld = (): void => {
      expect(s.state().ui).toMatchObject({ boardAt: ID, selected: ID, cockpit: { front } });
      expect(s.state().ui.cockpit.tabs).toHaveLength(workers.length);
      expect(tabOf(s.state().ui.cockpit).tree).toBe(before.tree);
      expect(tabOf(s.state().ui.cockpit).boardLocal?.changes).toEqual({ selected: 'src/f1.ts', top: 0 });
      expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe(ID);
    };
    const key = (input: string, flags = NO_KEYS): void => {
      const commands = routeKey(s.keyContext(input, flags));
      expect(commands).toHaveLength(1);
      for (const command of commands) {
        if (command.type !== 'patch') throw new Error('board keys must only patch the UI');
        s.patch(command.patch);
      }
    };
    for (const [label, tab, content] of [
      ['Review', 'review', 'Not reviewed'],
      ['Checks', 'checks', 'no verification recorded'],
      ['Board', 'board', 'put the limiter'],
      ['Changes', 'changes', 'f1.ts'],
    ] as const) {
      const spot = headOf(stand, label);
      expect(click(spot.x, spot.y)).toBe(true);
      expect(boardTabOf(s.state().ui.cockpit)).toBe(tab);
      expect(tabOf(s.state().ui.cockpit).focused).toBe(pane);
      expect(stand.frame().join('\n')).toContain(content);
      expectHeld();
    }
    for (const [input, order] of [
      [']', ['review', 'checks', 'board', 'changes']],
      ['[', ['board', 'checks', 'review', 'changes']],
    ] as const) {
      for (const tab of order) {
        key(input);
        expect(boardTabOf(s.state().ui.cockpit)).toBe(tab);
        expectHeld();
      }
    }
    if (front) {
      s.event({ type: 'task.created', taskId: '61', brief: 'follow this board row', compiled: null, seq: 6, at: at + 5, repo: REPO });
      s.event({ type: 'task.started', taskId: '61', workerId: 'w61', adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: 7, at: at + 6, repo: REPO });
      const spot = headOf(stand, 'Board');
      click(spot.x, spot.y);
      key('', { ...NO_KEYS, downArrow: true });
      expect(s.state().ui.boardAt).toBe('61');
      expect(s.state().ui.selected).toBe(ID);
      const changes = headOf(stand, 'Changes');
      click(changes.x, changes.y);
      expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('61');
      expect(tabOf(s.state().ui.cockpit).boardLocal).toEqual({});
      // The newly selected task is running: retain its watching state while its own git answer is pending.
      expect(stand.frame().join('\n')).toContain('no changes yet · watching');
    }
  });
});

describe('a press on a file’s row in Changes', () => {
  it.each([true, false])('folds the whole diff inside Changes on the project front %s', (front) => {
    const { s, click, frame } = onWorker();
    const owner = front ? BOARD_PANE : DIFF_PANE;
    s.patch({ cockpit: focusPane(selectBoardTab({ ...s.state().ui.cockpit, front }, 'changes'), owner), boardAt: ID, diffPin: 'on' });
    s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { whole: true }) });
    const diffRead = { taskId: ID, hunks: HUNKS };
    s.setExtra((x) => ({ ...x, diff: diffRead, boardReads: { [tabOf(s.state().ui.cockpit).id]: diffRead } }));
    const diff = rectsIn(s).diff;
    const y = frame().findIndex((r) => r.slice(diff.x, diff.x + diff.w).includes('▸ f0.ts'));
    expect(y, frame().join('\n')).toBeGreaterThan(0);
    click(diff.x + 4, y);
    expect(s.state().ui.diffFolds[foldKey(ID, 'src/f0.ts')]).toBe(true);
    expect(frame().some((r) => r.slice(diff.x, diff.x + diff.w).includes('f0.ts:1'))).toBe(true);
    click(diff.x + 4, y);
    expect(s.state().ui.diffFolds[foldKey(ID, 'src/f0.ts')]).toBe(false);
    expect(frame().some((r) => r.slice(diff.x, diff.x + diff.w).includes('f0.ts:1'))).toBe(false);
  });

  it('selects that file’s preview without changing another tab’s cursor', () => {
    const stand = onWorker();
    const { s, click, rects, frame } = stand;
    s.setExtra((x) => ({ ...x, diff: { taskId: ID, hunks: HUNKS.slice(0, 3).map((h, i) => ({ ...h, lines: [`+preview ${String(i)}`] })) } }));
    const diff = rects().diff;
    const rowOf = (needle: string): number => frame().findIndex((r) => r.slice(diff.x, diff.x + diff.w).includes(needle));
    const y = rowOf('f1.ts');
    expect(y).toBeGreaterThan(0);
    expect(rowOf('preview 0')).toBeGreaterThan(y);
    click(diff.x + 3, y);
    expect(tabOf(s.state().ui.cockpit).boardLocal?.changes).toEqual({ selected: 'src/f1.ts', top: 0 });
    expect(rowOf('preview 1')).toBeGreaterThan(y);
    expect(rowOf('preview 0')).toBe(-1);
    expect(tabOf(s.state().ui.cockpit).focused).not.toBe(DIFF_PANE);
    click(diff.x + 3, y);
    expect(tabOf(s.state().ui.cockpit).boardLocal?.changes?.selected).toBe('src/f1.ts');
    expect(rowOf('preview 1')).toBeGreaterThan(y);
  });
});

// T15: the diff pane's `»` and the rail's `«` are the sidebar's own pair turned round, and a press on either is what `^A d`
// does — handed to the loop, which runs the chord's own commands, so the click and the key are one path.
describe('a press on the diff pane’s fold glyph', () => {
  /** The glyph is one cell: a press beside it hands nothing to the loop, a press on it hands the fold once. */
  const oneCell = (stand: ReturnType<typeof onWorker>, at: { readonly x: number; readonly y: number }, beside: { readonly x: number; readonly y: number }): readonly number[] => {
    stand.click(beside.x, beside.y);
    const missed = stand.folds.count;
    stand.click(at.x, at.y);
    return [missed, stand.folds.count];
  };

  it('`»` on the pane’s last row hands the fold to the loop; the border beside it is the pane’s', () => {
    const stand = onWorker();
    const at = foldGlyphAt(stand.rects().diff, { folded: false });
    // The frame drew the glyph in that cell, in the diff pane's own bottom border.
    expect(stand.frame()[at.y]?.[at.x]).toBe('»');
    expect(oneCell(stand, at, { x: at.x - 1, y: at.y })).toEqual([0, 1]);
    // A press on the glyph is not a press on the pane: the keys stay where they were.
    expect(tabOf(stand.s.state().ui.cockpit).focused).not.toBe(DIFF_PANE);
  });

  it('`«` on the rail a folded pane leaves hands the unfold to the loop, and the pane beside it widened', () => {
    const stand = onWorker();
    const open = stand.rects();
    stand.s.patch({ diffPin: 'off' });
    const folded = stand.rects();
    // The rail is the diff's rectangle, one column wide at the surface's edge; the work area took the rest.
    expect(folded.diff.w).toBe(1);
    expect(folded.work.w).toBe(open.work.w + open.diff.w - 1);
    const at = foldGlyphAt(folded.diff, { folded: true });
    expect(at).toEqual({ x: SIZE.cols - 1, y: SIZE.rows - 1 });
    expect(stand.frame()[at.y]?.[at.x]).toBe('«');
    expect(oneCell(stand, at, { x: at.x, y: at.y - 1 })).toEqual([0, 1]);
  });
});

describe('the pointer resting on a row (T18 row 4)', () => {
  // SGR's motion flag with no button: the hand looking, not holding.
  const HOVER = 35;

  it('lifts the row under it and patches only when the row changes', () => {
    const { s, rowOf, onMouse, frame } = onWorker();
    const spot = rowOf('Editing a.ts');
    expect(s.state().ui.hover).toBeNull();
    onMouse(report(HOVER, spot.x, spot.y));
    const hover = s.state().ui.hover;
    expect(hover?.row).toBe(spot.y);
    expect(hover?.hit).toMatchObject({ kind: 'call', id: 'e1' });
    // Along the same row, the state is the very same object: no patch, no frame.
    onMouse(report(HOVER, spot.x + 3, spot.y));
    expect(s.state().ui.hover).toBe(hover);
    // The frame lifts that row and no other: its ground is the raised step across the pane's field.
    const view = cockpitFrom(s.frame());
    const pane = view.panes.find((p) => p.lift !== undefined);
    expect(pane?.lift).toBeDefined();
    expect(view.panes.filter((p) => p.lift !== undefined)).toHaveLength(1);
    // The status row says the call's why while the pointer rests there.
    expect(frame().join('\n')).toMatch(/why: put the limiter on the retry path/u);
    // Off the rows, the hover goes and the why with it.
    onMouse(report(HOVER, 1, 1));
    expect(s.state().ui.hover).toBeNull();
    expect(frame().join('\n')).not.toContain('why:');
  });

  it('Enter with nothing typed presses the row the pointer rests on', () => {
    const { s, rowOf, onMouse } = onWorker();
    const { x, y } = rowOf('Editing a.ts');
    onMouse(report(HOVER, x, y));
    expect(s.state().ui.callFolds).toEqual({});
    // The keymap sends the press; the engine folds by the hovered pane's subject, never the selection.
    const hover = s.state().ui.hover;
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true }, ui: { ...keyContext().ui, hover } }))).toEqual([{ type: 'press-hovered' }]);
    expect(routeKey(keyContext({ key: { ...NO_KEYS, return: true } }))).toEqual([{ type: 'submit' }]);
    pressHovered(s, NO_COPY);
    expect(s.state().ui.callFolds).toEqual({ [`${ID}:e1`]: false });
    pressHovered(s, NO_COPY);
    expect(s.state().ui.callFolds).toEqual({ [`${ID}:e1`]: true });
  });
});

describe('text selected in a pane (T18 row 7)', () => {
  /** `rowOf` presses five columns into the pane: past its border and its air, three cells into the row. */
  const PANE_INSET = 5;
  const withSelection = () => {
    const w = onWorker();
    const from = w.rowOf('Ran tests ▸');
    const to = w.rowOf('Editing a.ts');
    w.onMouse(report(0, from.x, from.y));
    w.onMouse(report(MOVE, to.x + 7, to.y));
    return { ...w, from, to };
  };

  it('a press arms it, a drag makes it, and the rows between wear the focus ground', () => {
    const { s, from, to, onMouse } = withSelection();
    const sel = s.state().ui.selection;
    expect(sel).not.toBeNull();
    expect(sel?.from.index).toBeLessThan(sel?.to.index ?? 0);
    // The press on the call row did not fold it: the click waits for a release that never moved.
    expect(s.state().ui.callFolds).toEqual({});
    const view = cockpitFrom(s.frame());
    expect(view.panes.filter((p) => p.selection !== undefined)).toHaveLength(1);
    const rows = cockpitScreen(view).rows;
    // Inside the pane's own columns: the sidebar's focused entry wears the same ground on its own rows.
    const focused = (y: number): boolean => {
      let col = 0;
      return (rows[y]?.cells ?? []).some((cell) => {
        const here = col;
        col += cell.text.length;
        return here >= from.x - PANE_INSET && cell.surface === 'focus';
      });
    };
    expect(focused(from.y)).toBe(true);
    expect(focused(to.y)).toBe(true);
    expect(focused(from.y - 1)).toBe(false);
    // The release keeps it, and the text is the cells', the last line cut where the drag reached.
    onMouse(report(0, to.x + 7, to.y, 'm'));
    expect(s.state().ui.selecting).toBeNull();
    expect(s.state().ui.selection).not.toBeNull();
    const text = selectedText(s);
    expect(text.split('\n')[0]).toMatch(/^an tests ▸ +1 ms$/u);
    // The edit is still out: its dot blinks (the design, 2026-10-22), so on this frame's beat it is drawn or a space.
    expect(text.split('\n').at(-1)).toMatch(/^[⏺ ] Editing a$/u);
  });

  it('`y` with nothing typed copies it as OSC 52 and to the platform command, then lets it go', () => {
    const { s } = withSelection();
    expect(routeKey(keyContext({ input: 'y', ui: { ...keyContext().ui, selection: s.state().ui.selection } }))).toEqual([{ type: 'copy-selection' }]);
    expect(routeKey(keyContext({ input: 'y' }))).toContainEqual({ type: 'edit', action: { type: 'insert', text: 'y' } });
    const wrote: string[] = [];
    const ran: string[] = [];
    copyText(selectedText(s), { write: (b) => { wrote.push(b); }, platform: 'darwin', run: (cmd, text) => { ran.push(`${cmd.join(' ')}:${text}`); } });
    const head = `${ESC}]52;c;`;
    expect(wrote[0]?.startsWith(head)).toBe(true);
    expect(Buffer.from((wrote[0] ?? '').slice(head.length, -1), 'base64').toString('utf8')).toBe(selectedText(s));
    expect(ran[0]?.startsWith('pbcopy:')).toBe(true);
    copyText('x', { write: () => undefined, platform: 'plan9', run: () => { ran.push('never'); } });
    expect(ran).toHaveLength(1);
    // A pane program's copy is the same sequence to the terminal, and nothing else.
    const passed: string[] = [];
    sendCopy('x', (b) => { passed.push(b); });
    expect(passed).toEqual([`${head}${Buffer.from('x').toString('base64')}\u0007`]);
  });

  it('on Linux copies with the first clipboard command that runs, trying the next when one is missing', () => {
    const tried: string[] = [];
    const installed = new Set(['xsel']);
    copyText('x', { write: () => undefined, platform: 'linux', run: (argv, _text, failed) => { tried.push(argv.join(' ')); if (!installed.has(argv[0] ?? '')) failed(); } });
    expect(tried).toEqual(['wl-copy', 'xclip -selection clipboard', 'xsel --clipboard --input']);
  });
});

describe('the timeline’s jump (T18 row 6)', () => {
  /** A second turn on top of the two calls, so the first one folds and has a line to jump to. */
  const secondTurn = (s: ReturnType<typeof onWorker>['s']): void => {
    s.event({ type: 'worker.text', taskId: ID, workerId: WORKER, text: 'Edited it.', seq: 6, at: at + 4, repo: REPO });
    // Commands, not reads: a run of reads folds to one line, and the turn must stand taller than the pane.
    for (let i = 0; i < 30; i += 1) s.event({ type: 'worker.tool', id: `x${String(i)}`, taskId: ID, workerId: WORKER, name: 'Bash', input: { command: `make step${String(i)}` }, parent: null, seq: 7 + i, at: at + 5 + i, repo: REPO });
    s.event({ type: 'worker.text', taskId: ID, workerId: WORKER, text: 'Built it.', seq: 40, at: at + 40, repo: REPO });
    s.event({ type: 'worker.tool', id: 'y1', taskId: ID, workerId: WORKER, name: 'Read', input: { file_path: 'f.ts' }, parent: null, seq: 41, at: at + 41, repo: REPO });
  };
  const backOf = (s: ReturnType<typeof onWorker>['s'], pane: string): number => tabOf(s.state().ui.cockpit).panes[pane]?.back ?? 0;

  // Changed on purpose (the design, 2026-10-22): turns no longer fold, so the jump scrolls to the row a turn begins on —
  // here the line its run of reads folded to — and opens nothing.
  it('scrolls the pane so the row the turn begins on is at the top; a turn in view leaves it at the live end', () => {
    const { s } = onWorker();
    secondTurn(s);
    jumpTurn(s, ID, 0);
    // The pane **showing that worker**, which is what the jump scrolls: the keys are the dock's until you move
    // them (T62 row 1), and the dock is never given a worker.
    const pane = Object.keys(tabOf(s.state().ui.cockpit).panes).find((id) => tabOf(s.state().ui.cockpit).panes[id]?.subject === ID) ?? '';
    expect(s.state().ui.callFolds).toEqual({});
    expect(backOf(s, pane)).toBeGreaterThan(0);
    const drawn = cockpitFrom(s.frame()).panes.find((p) => p.id === pane);
    // The turn's own line is the first row shown.
    const top = (drawn?.lines.length ?? 0) - (s.rooms()[pane]?.shown ?? 0) - backOf(s, pane);
    expect(drawn?.hits?.[top]).toMatchObject({ kind: 'call', id: 't1' });
    // Read back through, the pane says where you are in the row of air under its title.
    expect(hereIn(s, pane)).toMatch(/^0: turn 1 of \d+ · /u);
    jumpTurn(s, ID, 2);
    expect(backOf(s, pane)).toBe(0);
    expect(hereIn(s, pane)).toBe('');
  });
});

/** A pane's `here` row as drawn — `turn: words` — or nothing where it has none. */
const hereIn = (s: Parameters<typeof jumpTurn>[0], pane: string): string => {
  const here = cockpitFrom(s.frame()).panes.find((p) => p.id === pane)?.here;
  return here === undefined ? '' : `${String(here.turn)}: ${here.cells.map((cell) => cell.text).join('')}`;
};

const TALL_DOCK = 44;

describe('a press on a row of the dock’s own conversation (T19 rows 6–7)', () => {
  // Twenty-three lines after the answer's first: past twenty-four, what follows is the long tail `why ▸` holds (`foldAt`).
  const REPLY = `Because retry() calls handle() directly.\n\n${Array.from({ length: 23 }, (_, i) => `step ${String(i + 1)}`).join('\n')}\n\n- on a 5xx it calls retry — #60 filed it\n- g125 holds the rest\n\n\`\`\`ts\nconst r = await fn(req)\n\`\`\``;
  /** The worker stand with a settled reply in the dock, the keys on the dock, and a way to find the dock's row
   *  that says `needle` — at the column it says it, since a task id answers only on its own cells. */
  const onDock = (goalName?: string) => {
    const copied: string[] = [];
    const ran: string[] = [];
    const stand = onWorker({ copy: (text) => { copied.push(text); }, runLine: (line) => { ran.push(line); } });
    const { s, frame, rects } = stand;
    if (goalName !== undefined) s.event({ type: 'goal.planning', goalId: 'g125', line: goalName, step: '', seq: 9, at, repo: REPO });
    s.event({ type: 'turn.started', turnId: 't1', kind: 'chat', input: 'why', seq: 10, at, repo: REPO });
    s.event({ type: 'turn.delta', turnId: 't1', text: REPLY, seq: 11, at, repo: REPO });
    s.event({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 12, at, repo: REPO });
    // The dock dragged tall enough to show the whole answer open, and the keys on it.
    s.patch({ cockpit: focusPane(s.state().ui.cockpit, DOCK_PANE), cockpitAt: { ...s.state().ui.cockpitAt, dock: TALL_DOCK } });
    const rowOf = (needle: string, o: { readonly whole?: boolean } = {}): { readonly x: number; readonly y: number } => {
      const rect = rects().dock;
      const inDock = (r: string): string => r.slice(rect.x, rect.x + rect.w).replace(/[│┃▕]/gu, ' ');
      const y = frame().findIndex((r) => (o.whole === true ? inDock(r).trim() === needle : inDock(r).includes(needle)));
      if (y < 0) throw new Error(`no dock row says ${needle}`);
      return { x: frame()[y]?.indexOf(needle) ?? -1, y };
    };
    return { ...stand, copied, ran, rowOf };
  };

  it('drags and copies the conversation text without running its row action', () => {
    const { s, onMouse, rowOf } = onDock();
    const at = rowOf('why ▸');
    onMouse(report(0, at.x, at.y));
    onMouse(report(MOVE, at.x + 2, at.y));
    onMouse(report(0, at.x + 2, at.y, 'm'));
    expect(s.state().ui.callFolds).toEqual({});
    expect(selectedText(s)).toBe('why');
    expect(cockpitFrom(s.frame()).dock?.selection).toBeDefined();
  });

  it('`why ▸` opens the rest of the answer under it, keyed as the front’s fold, and shuts it again', () => {
    const { s, frame, rowOf, click } = onDock();
    // The list is folded; the code the answer ends on stands after the fold, shut or open (`screens/streamed.ts writtenFold`).
    const shown = (): readonly boolean[] => ['#60 filed it', 'const r = await fn(req)'].map((text) => frame().some((r) => r.includes(text)));
    expect(shown()).toEqual([false, true]);
    const why = rowOf('why ▸');
    click(why.x, why.y);
    expect(s.state().ui.callFolds).toEqual({ 'front:why:t1': true });
    expect(shown()).toEqual([true, true]);
    const open = rowOf('why ▾');
    click(open.x, open.y);
    expect(s.state().ui.callFolds).toEqual({ 'front:why:t1': false });
    expect(shown()).toEqual([false, true]);
  });

  it('a code block’s caption copies its lines; a task id selects the task', () => {
    const { s, copied, rowOf, click } = onDock();
    s.patch({ callFolds: { 'front:why:t1': true } });
    const caption = rowOf('ts', { whole: true });
    click(caption.x, caption.y);
    expect(copied).toEqual(['const r = await fn(req)']);
    s.patch({ selected: null });
    // `#60` is drawn as the agent wrote it, not swapped for its task's title, and a press on it is a press on #60.
    const id = rowOf('#60 filed it');
    for (const x of [id.x, id.x + '#60'.length - 1]) {
      s.patch({ selected: null });
      click(x, id.y);
      expect(s.state().ui.selected).toBe(ID);
    }
    // A press on the same row beside the id is the row's air, not the id.
    s.patch({ selected: null });
    click(id.x - 6, id.y);
    expect(s.state().ui.selected).toBeNull();
  });

  // A goal has no row to select: its id in the chat opens what `/report` says of it.
  it('a goal id opens its report, as `/report g125` typed would', () => {
    const { s, ran, rowOf, click } = onDock('Repair retry handling');
    s.patch({ callFolds: { 'front:why:t1': true }, selected: null });
    const goal = rowOf('g125 holds the rest');
    click(goal.x, goal.y);
    expect([ran, s.state().ui.selected]).toEqual([['/report g125'], null]);
  });
});

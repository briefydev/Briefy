// The board under the pointer (the Briefy tab, 2026-09-24): a press on a row lights it and gives the board the keys,
// a press on the lit row opens its task on a worker tab — the Briefy tab steps aside, as it does for a crew row.
// Every case feeds SGR bytes at the cell the frame drew the row in.
import { describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Stamped } from '../core/events.js';
import { dropCommand } from '../core/board.js';
import type { BoardRow } from '../core/rpc.js';
import { BOARD_FACTS, boardRow } from '../evals/board-fixture.js';
import { reduceTree, restoreTree } from '../ui/tree.js';
import { BOARD_PANE, boardLocalOf, boardTabOf, focusPane, openingCockpit, sizedOf, tabOf, withTab } from '../ui/cockpit-tree.js';
import { dockRowsOf } from '../ui/screens/cockpit-live.js';
import { layout } from '../ui/screens/layout.js';
import { pointerStand, rectsIn, sgrReport } from './loop-fixture.js';
import { createCall } from './say.js';
import { createMenus } from './menus.js';
import { NO_KEYS, routeKey, type Command, type KeyFlags } from '../ui/keymap.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { boardPane } from '../ui/screens/cockpit-board.js';
import { paneInner, windowInto } from '../ui/screens/cockpit-panes.js';
import { rowMenuLayout } from '../ui/screens/row-menu.js';
import { BOARD_SECTIONS } from '../ui/screens/board-types.js';
import { release } from './wheel.js';
import * as inspector from '../ui/screens/board-inspector.js';
import type { Session } from './session.js';
import type { BoardSection } from '../ui/screens/board-types.js';
import type { Painter } from './paint.js';
import { leftPlace, placeUi } from './attach.js';
import { boardDetails, boardFold } from '../ui/board-actions.js';

const SIZE = { cols: 160, rows: 44 };
const at = 1_757_000_000_000;
const REPO = '/demo';
const done = (id: string, seq: number): readonly Stamped[] => [
  { type: 'task.created', taskId: id, brief: `task ${id}`, compiled: null, seq, at, repo: REPO },
  { type: 'task.started', taskId: id, workerId: `w${id}`, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, seq: seq + 1, at, repo: REPO },
  { type: 'task.done', taskId: id, summary: 'ok', confidence: 1, workerId: `w${id}`, kept: { facts: 0, decisions: 0 }, branch: `b${id}`, firstDone: false, reviewOf: null, seq: seq + 2, at, repo: REPO },
];

const standing = () => {
  const { s, painter, build } = pointerStand({ size: SIZE });
  const onMouse = build();
  for (const e of [...done('60', 1), ...done('61', 10)]) s.event(e);
  /** The screen cell of the board's row for `id`: inside the board's own rectangle, off the frame that was drawn. */
  const rowOf = (id: string): { readonly x: number; readonly y: number } => {
    const st = s.state();
    const rect = layout(SIZE.cols, SIZE.rows, { ...sizedOf(st.ui, SIZE.cols), dock: dockRowsOf({ columns: SIZE.cols, rows: SIZE.rows, ui: st.ui }) }).diff;
    painter.paintNow();
    const y = painter.frame().findIndex((r) => r.slice(rect.x, rect.x + rect.w).includes(` ${id} `));
    if (y < 0) throw new Error(`no board row for ${id}`);
    return { x: rect.x + 4, y };
  };
  const click = (p: { readonly x: number; readonly y: number }): void => {
    onMouse(sgrReport(0, p.x, p.y));
    onMouse(sgrReport(0, p.x, p.y, 'm'));
  };
  return { s, rowOf, click, painter, build };
};

/** A stand with the board's row for `id` pressed once: lit, and the board holding the keys. */
const litOn = (id: string) => {
  const stand = standing();
  stand.click(stand.rowOf(id));
  return stand;
};
/** A board of `rows` tasks, the first `done` of them waiting on you and the rest working. */
const laneStand = (size: { readonly cols: number; readonly rows: number }, rows: number, done: number) => {
  const stand = pointerStand({ size });
  stand.s.set({ tree: restoreTree(Array.from({ length: rows }, (_, i) => boardRow(i, i < done ? 'done' : 'running'))) });
  return stand;
};
const boardPlace = (s: Session): number | undefined => tabOf(s.state().ui.cockpit).panes[BOARD_PANE]?.back;
const firstInLane = (s: Session, section: BoardSection): string => {
  const selected = cockpitFrom(s.frame()).board?.rows.find((row) => row.section === section)?.key;
  if (selected === undefined) throw new Error(`missing ${section}`);
  return selected;
};
const drawnBoard = (s: Session, painter: Painter, size: { readonly cols: number; readonly rows: number }) => {
  painter.paintNow();
  const view = cockpitFrom(s.frame());
  if (view.board === undefined) throw new Error('board not drawn');
  const rect = layout(size.cols, size.rows, view.geometry).diff;
  const pane = boardPane(view.board, rect);
  return { pane, field: windowInto(pane, rect).field, rows: view.board.rows, frame: painter.frame() };
};
const band = (frame: ReturnType<typeof drawnBoard>) => frame.pane.lines.slice(0, frame.pane.lines.length)
  .filter((line) => line.some((cell) => cell.surface === 'inspect')).map((line) => line.map((cell) => cell.text).join(''));
const drawnKeys = (frame: ReturnType<typeof drawnBoard>): readonly string[] =>
  frame.pane.hits?.flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []) ?? [];
const headingY = (frame: ReturnType<typeof drawnBoard>, section: BoardSection): number => {
  const y = frame.pane.hits?.findIndex((hit) => hit?.kind === 'board-lane' && hit.section === section) ?? -1;
  if (y < 0) throw new Error(`no drawn heading for ${section}`);
  return frame.field.y + y;
};
const applyBoardCommands = (s: Session, commands: readonly Command[]): void => {
  for (const command of commands) if (command.type === 'patch') s.patch(command.patch);
};
const pressBoardKey = (s: Session, key: Partial<KeyFlags>): void => {
  applyBoardCommands(s, routeKey(s.keyContext('', { ...NO_KEYS, ...key })));
};
/** A caption can also occur in a task's words; aim only inside the sheet the real frame drew. */
const menuCell = (s: Session, painter: Painter, label: string): { readonly x: number; readonly y: number } => {
  const sheet = cockpitFrom(s.frame()).boardMenu?.sheet;
  if (sheet === undefined) throw new Error('Board menu is not drawn');
  const { rect } = rowMenuLayout(paneInner(rectsIn(s).diff, { bleed: true }), sheet);
  const drawn = painter.frame().slice(rect.y, rect.y + rect.h).map((line) => line.slice(rect.x, rect.x + rect.w));
  const y = drawn.findIndex((line) => line.includes(label));
  const line = drawn[y];
  if (line === undefined) throw new Error(`Board menu does not show ${label}`);
  return { x: rect.x + line.indexOf(label), y: rect.y + y };
};
const tracePresentations = (s: Session, run: (built: MockInstance<typeof inspector.inspectorHead>) => void): void => {
  const built = vi.spyOn(inspector, 'inspectorHead');
  const calls = vi.spyOn(s.props.client, 'call');
  try {
    run(built);
    expect(calls.mock.calls).toEqual([]);
  } finally { built.mockRestore(); calls.mockRestore(); }
};
const restDeadline = (s: Session): number => {
  const rest = s.state().ui.boardRest;
  if (rest === undefined) throw new Error('rest deadline missing');
  return rest.due;
};

const restOnDrawnRow = (s: Session, pointer: ReturnType<ReturnType<typeof pointerStand>['build']>, drawn: () => ReturnType<typeof drawnBoard>, built: MockInstance<typeof inspector.inspectorHead>) => {
  const before = drawn();
  const selected = s.state().ui.boardAt;
  const hovered = before.pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key !== selected) ?? -1;
  const hoverHit = before.pane.hits?.[hovered];
  if (hoverHit?.kind !== 'board') throw new Error('no unselected drawn row');
  const move = () => pointer(sgrReport(35, before.field.x + 4, before.field.y + hovered));
  const unchanged = () => {
    expect(band(drawn())).toEqual(band(before));
    expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual([]);
  };
  move();
  const due = restDeadline(s);
  unchanged();
  s.set({ now: due - 1 });
  unchanged();
  s.set({ now: due });
  const rested = drawn();
  expect(band(rested).join('\n')).toContain(hoverHit.key);
  expect(band(rested)).not.toEqual(band(before));
  expect(s.state().ui.boardAt).toBe(selected);
  const keys = (frame: ReturnType<typeof drawn>) => frame.pane.hits?.flatMap((hit) => hit?.kind === 'board' && !hit.key.startsWith('#') ? [hit.key] : []) ?? [];
  expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual(keys(rested).filter((key) => !keys(before).includes(key)));
  built.mockClear();
  drawn();
  expect(built.mock.calls).toEqual([]);
  pointer(sgrReport(35, 0, 0));
  expect(s.state().ui.boardRest).toBeUndefined();
  unchanged();
  move();
  return keys(rested);
};
type Hide = 'width' | 'fold' | 'tab' | 'screen' | 'overlay' | 'peek' | 'remove';
const hideInspectedRow = (s: Session, hide: Hide): void => {
  if (hide === 'width') { s.patch({ diffPin: 'auto' }); s.set({ size: { cols: 80, rows: 44 } }); }
  else if (hide === 'fold') s.patch({ diffPin: 'off' });
  else if (hide === 'tab') s.patch({ selected: '60' });
  else if (hide === 'screen') s.patch({ focus: 'help' });
  else if (hide === 'overlay') s.patch({ dial: true });
  else if (hide === 'peek') s.patch({ cockpit: { ...s.state().ui.cockpit, boardView: { peek: '60' } } });
  else s.set({ tree: restoreTree([boardRow(59, 'done')]) });
};
const inspecting = () => {
  const stand = standing();
  const point = stand.rowOf('61');
  stand.build()(sgrReport(35, point.x, point.y));
  return stand;
};
const transitionStand = (mode: 'rest' | 'pick' | 'peek') => {
  const stand = inspecting();
  const { s, painter } = stand;
  s.set({ now: restDeadline(s) });
  if (mode === 'rest') return stand;
  s.event({ type: 'task.alert', taskId: '60', kind: 'queued', detail: 'already waiting on the merge gate', seq: 19, at, repo: REPO });
  drawnBoard(s, painter, SIZE);
  s.patch({ boardAt: '61' });
  applyBoardCommands(s, boardFold(s.keyContext('', NO_KEYS), 'landing'));
  expect(s.state().ui.cockpit.boardView?.folded?.landing).toBe(true);
  if (mode === 'peek') applyBoardCommands(s, boardDetails(s.keyContext('', NO_KEYS), '61'));
  return stand;
};

// F-e35 ledger: src/evals/e35/run.ts drags + src/evals/sets/e35.jsonl
// {"id":"e35-01","input":"a click on a row selects it"}; M8/§11l step 8
// (ed486cc7f, 2026-08-27), rendered-owner regression §12 phase 2 (e7935ae96, 2026-08-27).
// Move e35-01 to its exact kept name below and all four original [from,to,want] triples to
// src/engine/board-pointer.test.ts / E35 pointer dispatch / "drag $from → $to".
// Retirement reason: retain the original dropCommand predicate AND exercise createPointing → screenPointer
// → createPointer → createCall → client.call. A merge needs confirmation; refusal and confirmation send no RPC.
// Its own one-row dataset has no consumer beyond E35; E3's borrowed corpus is retained unchanged.
const recordedBoard = (source: BoardRow['state'], target: BoardRow['state']) => {
  const { s, painter, build } = pointerStand({ size: { cols: 62, rows: 40 } });
  s.set({ tree: restoreTree([{ ...boardRow(6, 'running'), state: source }, { ...boardRow(7, 'running'), state: target }]) });
  s.patch({ focus: 'agents' });
  const say = vi.fn();
  const wire = vi.spyOn(s.props.client, 'call');
  const pointer = build({ say, call: createCall(s.props.client, say) });
  const rowOf = (kind: 'task' | 'group', id: string): number => {
    painter.paintNow();
    const row = painter.lastPlan().findIndex(({ hit }) => hit?.kind === kind && (hit.kind === 'task' ? hit.id : hit.group) === id);
    if (row < 0) throw new Error(`missing rendered ${kind}: ${id}`);
    return row;
  };
  return { s, say, wire, pointer, rowOf };
};

describe('E35 pointer dispatch', () => {
  it('e35-01: a click on a row selects it', () => {
    const { s, wire, pointer, rowOf } = recordedBoard('running', 'done');
    const row = rowOf('task', '7');
    expect(pointer(sgrReport(0, 39, row))).toBe(true);
    expect(s.state().ui.selected).toBe('7');
    expect(pointer(sgrReport(0, 39, row, 'm'))).toBe(true);
    expect(wire.mock.calls).toEqual([]);
  });
  it.each([
    { from: 'ready', to: 'done', want: 'task.merge', source: 'done', target: 'merged', group: 'done', message: '#7: merge needs your word — Merge this task into the branch its line names? Use /merge 7.', calls: [] },
    { from: 'inbox', to: 'running', want: 'task.resume', source: 'queued', target: 'running', group: 'working', message: null, calls: [['task.resume', { taskId: '7' }]] },
    { from: 'running', to: 'inbox', want: 'task.pause', source: 'running', target: 'queued', group: 'queued', message: null, calls: [['task.pause', { taskId: '7' }]] },
    { from: 'done', to: 'running', want: 'refused', source: 'merged', target: 'running', group: 'working', message: '#7: nothing moves a task from "done" to "running"', calls: [] },
  ] as const)('drag $from → $to', ({ from, to, want, source, target, group, message, calls }) => {
    const drop = dropCommand(from, to);
    expect('refused' in drop ? 'refused' : drop.method).toBe(want);
    const { s, say, wire, pointer, rowOf } = recordedBoard(source, target);
    expect(pointer(sgrReport(0, 39, rowOf('task', '7')))).toBe(true);
    expect(s.state().ui.selected).toBe('7');
    expect(wire.mock.calls).toEqual([]);
    expect(pointer(sgrReport(0, 39, rowOf('group', group), 'm'))).toBe(true);
    expect(wire.mock.calls).toEqual(calls);
    expect(say.mock.calls).toEqual(message === null ? [] : [[message]]);
  });
});

describe('the board under the pointer', () => {
  it('folds from the whole heading on 2,000 rows, keeps project choices and reveals arrow selections', () => {
    const size = { cols: 200, rows: 50 };
    const { s, painter, build } = laneStand(size, 2_002, 2_000);
    s.patch({ diffPin: 'on', boardAt: '2001', cockpit: focusPane(s.state().ui.cockpit, BOARD_PANE) });
    const drawn = () => drawnBoard(s, painter, size);
    const initial = drawn();
    const pointer = build();
    tracePresentations(s, (built) => {
      const y = headingY(initial, 'needs you');
      const x = initial.field.x + initial.field.w - 1;
      pointer(sgrReport(0, x, y));
      pointer(sgrReport(0, x, y, 'm'));
      const closed = drawn();
      expect(s.state().ui.cockpit.boardView?.folded).toEqual({ 'needs you': true });
      expect(drawnKeys(closed)).toEqual(['2001', '2002']);
      expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual([]);
      expect(band(closed)).toEqual(band(initial));
      const kept = leftPlace(s.state(), s.frame());
      expect(placeUi(openingCockpit, undefined, undefined, s.state().tree).cockpit.boardView?.folded).toBeUndefined();
      expect(placeUi(openingCockpit, kept, undefined, s.state().tree).cockpit.boardView?.folded).toEqual({ 'needs you': true });
      pressBoardKey(s, { upArrow: true });
      const opened = drawn();
      expect(s.state().ui.boardAt).toBe('2000');
      expect(s.state().ui.cockpit.boardView?.folded).toEqual({ 'needs you': false });
      const keys = drawnKeys(opened);
      expect(keys).toContain('2000');
      const already = new Set(drawnKeys(initial));
      // The new pick builds its inspector first; the previous pick then changes to an unselected row.
      expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual(['2000', ...keys.filter((key) => !already.has(key) && key !== '2000'), ...(keys.includes('2001') ? ['2001'] : [])]);
      built.mockClear();
      drawn();
      expect(built.mock.calls).toEqual([]);
    });
  });

  it.each([[200, 50], [120, 40]])('opens peek from the drawn details word at %ix%i without calls or a tab change', (cols, rows) => {
    const { s, painter, build } = pointerStand({ size: { cols, rows } });
    s.set({ tree: restoreTree([{ ...boardRow(0, 'running'), ...BOARD_FACTS, at: 1_000, adapter: 'codex', contextTokens: 82_000, costUsd: 1.24 }]) });
    s.patch({ diffPin: 'on', boardAt: '1', cockpit: focusPane(s.state().ui.cockpit, BOARD_PANE) });
    const calls = vi.spyOn(s.props.client, 'call');
    const pointer = build();
    const drawn = () => drawnBoard(s, painter, { cols, rows });
    const before = drawn();
    const click = (frame: ReturnType<typeof drawn>): void => {
      const y = frame.pane.hits?.findIndex((hit) => hit?.kind === 'board-details') ?? -1;
      const hit = frame.pane.hits?.[y];
      if (hit?.kind !== 'board-details' || hit.span === undefined) throw new Error('details action missing');
      pointer(sgrReport(0, frame.field.x + hit.span.from, frame.field.y + y));
      pointer(sgrReport(0, frame.field.x + hit.span.from, frame.field.y + y, 'm'));
    };
    try {
      click(before);
      const opened = drawn();
      expect(s.state().ui.cockpit.boardView?.peek).toBe('1');
      expect(band(opened).join('\n')).toContain('#1 · codex · live');
      expect(band(opened).join('\n')).toContain('+212 −40 in 6 files');
      expect(opened.pane.hits?.filter((hit) => hit?.kind === 'board')).toEqual([]);
      expect(opened.frame.join('\n')).toContain('esc close');
      expect(opened.frame).not.toEqual(before.frame);
      expect(boardTabOf(s.state().ui.cockpit)).toBe('board');
      expect(tabOf(s.state().ui.cockpit).id).toBe('briefy');
      for (const command of routeKey(s.keyContext('', { ...NO_KEYS, escape: true }))) if (command.type === 'patch') s.patch(command.patch);
      expect(s.state().ui.cockpit.boardView?.peek).toBeUndefined();
      expect(drawn().frame).toEqual(before.frame);
      expect(calls.mock.calls).toEqual([]);
    } finally { calls.mockRestore(); }
  });

  it.each(BOARD_SECTIONS)('wheels the whole list from the %s lane on a 2,000-row board, without calls or offscreen builds', (section) => {
    vi.useFakeTimers();
    vi.setSystemTime(at);
    vi.stubEnv('BRIEFY_MOTION', 'on');
    vi.stubEnv('BRIEFY_REDUCE_MOTION', 'off');
    const { s, painter, build, at: clock } = pointerStand({ size: { cols: 200, rows: 50 } });
    const count = 2_000, laneSize = 400;
    const now = s.state().now;
    const wire = Array.from({ length: count }, (_, i) => ({
      ...boardRow(i, i >= laneSize && i < laneSize * 2 ? 'running' : 'done'),
      ...(i >= laneSize * 3 ? { state: 'merged', mergedAt: now } : {}),
    }));
    const tree = wire.slice(laneSize * 2, laneSize * 3).reduce((tree, row, i) => reduceTree(tree, {
      type: 'task.alert', taskId: row.id, kind: 'queued', detail: 'waiting on the merge gate', seq: i, at: now, repo: REPO,
    }), restoreTree(wire));
    s.set({ tree });
    s.patch({ diffPin: 'on' });
    s.setExtra((extra) => ({ ...extra, prs: Array.from({ length: laneSize }, (_, i) => ({
      workId: '1', number: i + 1, url: `https://example.test/pull/${String(i + 1)}`, branch: `fix/${String(i)}`, base: 'main', state: 'open', fixing: '',
    })) }));
    const selected = firstInLane(s, section);
    s.patch({ boardAt: selected });
    const call = vi.spyOn(s.props.client, 'call');
    const built = vi.spyOn(inspector, 'inspectorHead');
    const pointer = build();
    const drawn = () => drawnBoard(s, painter, { cols: 200, rows: 50 });
    const keys = (frame: ReturnType<typeof drawn>) => (frame.pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []);
    try {
      expect(s.alive).toBe(true);
      const before = drawn();
      const index = before.pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key === selected) ?? -1;
      expect(index).toBeGreaterThanOrEqual(0);
      built.mockClear();
      const warmed = restOnDrawnRow(s, pointer, drawn, built);
      // A new pending rest is cancelled by the first wheel notch, before it moves the list.
      clock(1_000);
      pointer(sgrReport(65, before.field.x, before.field.y + index));
      expect(s.state().ui.boardRest).toBeUndefined();
      release(s, 2_000, { whole: true });
      const after = drawn();
      expect(after.frame).not.toEqual(before.frame);
      expect(boardPlace(s)).toBeGreaterThan(0);
      // The lane scrolled into keeps its heading on the list's first line.
      const lane = after.rows.find((row) => row.key === keys(after)[0])?.section;
      expect(after.pane.hits?.find((hit, i) => i < 2 && hit?.kind === 'board-lane')).toEqual({ kind: 'board-lane', section: lane });
      const newlyShown = keys(after).filter((key) => !keys(before).includes(key) && !warmed.includes(key) && !key.startsWith('#'));
      expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual(newlyShown);
      expect(call.mock.calls).toEqual([]);
      expect(s.state().ui.boardAt).toBe(selected);
      // A pending burst cannot undo arrow navigation or leak into the next tab.
      pointer(sgrReport(65, after.field.x, after.field.y + 2));
      expect(s.state().motion.wheel.owed[BOARD_PANE]).toBeLessThan(0);
      // The click gives neither the worker nor the composer the board's arrow; focus it explicitly.
      s.patch({ cockpit: { ...s.state().ui.cockpit, briefy: { ...s.state().ui.cockpit.briefy, focused: BOARD_PANE } } });
      for (const command of routeKey(s.keyContext('', { ...NO_KEYS, downArrow: true }))) if (command.type === 'patch') s.patch(command.patch);
      release(s, 2_000, { whole: true });
      const followed = drawn();
      expect(followed.pane.hits?.filter((hit) => hit?.kind === 'board' && hit.lit)).toHaveLength(1);
      expect(s.state().motion.wheel.owed[BOARD_PANE]).toBe(0);
      expect(boardPlace(s)).toBeUndefined();
      expect(call.mock.calls).toEqual([]);
    } finally { built.mockRestore(); call.mockRestore(); vi.unstubAllEnvs(); vi.useRealTimers(); }
  });

  // The owner, 2026-10-25 and 2026-10-28: the wheel under Landing scrolled only Needs you; then "let the sections grow
  // vertically with scrolling allowed". One list: the wheel anywhere on the board — a heading, a blank between lanes,
  // an empty lane, the details band — moves the whole list, and every lane moves with it.
  it('wheels the whole list from a heading, a blank between lanes or the details band', () => {
    const size = { cols: 200, rows: 50 };
    const { s, painter, build } = laneStand(size, 60, 10);
    s.patch({ diffPin: 'on', boardAt: firstInLane(s, 'needs you') });
    const pointer = build();
    const before = drawnBoard(s, painter, size);
    const lines = before.pane.lines.slice(0, before.pane.lines.length);
    const needs = headingY(before, 'needs you') - before.field.y;
    const working = headingY(before, 'running') - before.field.y;
    const band = lines.findIndex((line) => line.some((cell) => cell.surface === 'inspect'));
    expect(lines[working - 1]).toEqual([]);
    for (const y of [needs, working - 1, working, band]) {
      expect(y).toBeGreaterThan(0);
      s.patch({ cockpit: withTab(s.state().ui.cockpit, (t) => ({ ...t, panes: Object.fromEntries(Object.entries(t.panes).filter(([id]) => id !== BOARD_PANE)) })) });
      pointer(sgrReport(65, before.field.x + 10, before.field.y + y));
      release(s, 2_000, { whole: true });
      // The board's own place moved: the whole list, whichever lane or line the pointer was over.
      expect(boardPlace(s)).toBeGreaterThan(0);
      expect(drawnBoard(s, painter, size).frame).not.toEqual(before.frame);
    }
  });

  it.each(['pending', 'active'] as const)('discards %s inspection when a structural change hides its row', (phase) => {
    for (const hide of ['width', 'fold', 'tab', 'screen', 'overlay', 'peek', 'remove'] as const) {
      const { s, painter } = inspecting();
      const due = restDeadline(s);
      if (phase === 'active') {
        s.set({ now: due });
        expect(cockpitFrom(s.frame()).board?.inspect).toBe('61');
      }
      hideInspectedRow(s, hide);
      expect(s.state().ui.boardRest).toBeUndefined();
      s.patch({ diffPin: 'on', dial: false, focus: 'input', selected: null, cockpit: { ...s.state().ui.cockpit, front: true, boardView: {} } });
      s.set({ size: SIZE, now: due });
      painter.paintNow();
      expect(cockpitFrom(s.frame()).board?.inspect).toBeUndefined();
      expect(s.state().ui.boardAt).toBeNull();
    }
  });

  it.each(['rest', 'pick', 'peek'] as const)('keeps the %s task current when an event enters a manually folded lane', (mode) => {
    const { s, painter } = transitionStand(mode);
    painter.paintNow();
    tracePresentations(s, (built) => {
      s.event({ type: 'task.alert', taskId: '61', kind: 'queued', detail: 'waiting on the current merge gate', seq: 20, at, repo: REPO });
      const after = drawnBoard(s, painter, SIZE);
      expect(cockpitFrom(s.frame()).board?.inspect).toBe(mode === 'rest' ? '61' : undefined);
      expect(after.rows.find((r) => r.key === '61')?.section).toBe('landing');
      expect(s.state().ui.boardAt).toBe(mode === 'rest' ? null : '61');
      if (mode !== 'rest') expect(s.state().ui.cockpit.boardView?.folded?.landing).toBe(false);
      if (mode === 'peek') {
        expect(s.state().ui.cockpit.boardView?.peek).toBe('61');
        expect(band(after).join('\n')).toContain('#61 · raw-op · live');
        pressBoardKey(s, { escape: true });
      }
      const revealed = drawnBoard(s, painter, SIZE);
      expect(band(revealed).join('\n')).toContain('waiting on the current merge gate');
      expect(drawnKeys(revealed)).toContain('61');
      expect(built.mock.calls.map(([, task]) => task.taskId)).toEqual(['61']);
      built.mockClear();
      drawnBoard(s, painter, SIZE);
      expect(built.mock.calls).toEqual([]);
    });
  });

  it.each(['fold', 'width', 'height', 'tab'] as const)('closes its menu when %s hides the board, before another input can take it', (hide) => {
    const { s, rowOf, painter, build } = standing();
    const point = rowOf('60');
    const runMenu = vi.fn();
    const pointer = build({ runMenu });
    pointer(sgrReport(2, point.x, point.y));
    expect(s.state().ui.rowMenu).toMatchObject({ kind: 'board', key: '60' });
    const press = (input: string, key: Partial<KeyFlags> = {}) => {
      const commands = routeKey(s.keyContext(input, { ...NO_KEYS, ...key }));
      for (const command of commands) if (command.type === 'patch') s.patch(command.patch);
      return commands;
    };
    if (hide === 'fold') {
      press('a', { ctrl: true });
      press('d');
    } else if (hide === 'tab') s.patch({ selected: '60' });
    else {
      s.patch({ diffPin: 'auto' });
      s.set({ size: hide === 'width' ? { cols: 80, rows: 44 } : { cols: 160, rows: 3 } });
    }
    expect(s.state().ui.rowMenu).toBeNull();
    painter.paintNow();
    expect(painter.frame().join('\n')).not.toContain('merge it');
    expect(press('', { return: true }).filter((command) => command.type === 'row-menu')).toEqual([]);
    pointer(sgrReport(0, point.x, point.y));
    expect(runMenu.mock.calls).toEqual([]);
    if (hide !== 'tab') {
      s.set({ size: SIZE });
      s.patch({ diffPin: 'on' });
      painter.paintNow();
      expect(s.state().ui.rowMenu).toBeNull();
      expect(painter.frame().join('\n')).not.toContain('merge it');
    }
  });

  it.each([
    { label: 'merge it', item: 0, title: 'Merge #60' },
    { label: 'open a pull request', item: 3, title: 'Pull request for #60' },
    { label: 'changes', item: 1, title: null },
    { label: 'remove from the crew', item: 6, title: 'Remove #60' },
  ])('dispatches the drawn grouped $label by its original identity and asks before irreversible work', ({ label, item, title }) => {
    const { s, rowOf, painter, build } = standing();
    const point = rowOf('60');
    const call = vi.fn();
    const runLine = vi.fn();
    const attach = vi.fn(() => {
      expect(s.state().ui).toMatchObject({ selected: null, attached: '110', focus: 'pty' });
      s.patch({ attached: null, focus: 'input' });
    });
    const menus = createMenus(s, { call, runLine, apply: vi.fn(), attach, clip: vi.fn(), link: vi.fn(), say: vi.fn(), crew: () => [] });
    const runMenu = vi.fn(menus.run);
    const pointer = build({ runMenu });
    pointer(sgrReport(2, point.x, point.y));
    const open = s.state().ui.rowMenu;
    expect(open).toMatchObject({ kind: 'board', key: '60', of: 'merge' });
    const sheet = cockpitFrom(s.frame()).boardMenu?.sheet;
    if (sheet === undefined) throw new Error('missing task menu');
    painter.paintNow();
    const caption = menuCell(s, painter, sheet.caption);
    pointer(sgrReport(0, caption.x, caption.y));
    expect(s.state().ui.rowMenu).toEqual(open);
    expect(runMenu.mock.calls).toEqual([]);
    const action = menuCell(s, painter, label);
    // Changes opens the worker tab; only a typed /diff opens the whole change. Leave held keys first.
    if (title === null) s.patch({ attached: '110', focus: 'pty' });
    pointer(sgrReport(0, action.x, action.y));
    expect(runMenu.mock.calls).toEqual([[open, item]]);
    expect(call.mock.calls).toEqual([]);
    expect(runLine.mock.calls).toEqual([]);
    if (title === null) {
      expect(s.state().ui.rowMenu).toBeNull();
      expect(s.state().ui.confirm ?? null).toBeNull();
      expect(attach).toHaveBeenCalledTimes(1);
      expect(s.state().ui).toMatchObject({ selected: '60', attached: null, focus: 'input' });
      expect(s.state().ui.cockpit.front).toBe(false);
      expect(boardTabOf(s.state().ui.cockpit)).toBe('changes');
      expect(boardLocalOf(s.state().ui.cockpit)).toMatchObject({ whole: false, top: 0 });
      painter.paintNow();
      expect(painter.frame().join('\n')).toContain('#60 ·');
    } else if (item === 0) {
      expect(s.state().ui.rowMenu).toMatchObject({ ...open, at: item, confirm: { title, at: 0 } });
      expect(s.state().ui.confirm ?? null).toBeNull();
      painter.paintNow();
      expect(painter.frame().join('\n')).toContain('Merge into your branch?');
      expect(painter.frame().join('\n')).toContain('⏎ yes · esc no');
      expect(routeKey(s.keyContext('', { ...NO_KEYS, return: true }))).toContainEqual({
        type: 'menu-act', act: { kind: 'line', text: '/merge 60', shown: '/merge 60', finish: false, asks: { kind: 'merge', taskId: '60' } },
      });
    } else {
      expect(s.state().ui.rowMenu).toBeNull();
      expect(s.state().ui.confirm).toMatchObject({ title, at: 0 });
    }
  });

  it('lights the row pressed and gives the board the keys, on the first press — lighting acts on nothing', () => {
    expect(standing().s.state().ui.cockpit.front).toBe(true);
    const { s } = litOn('61');
    expect(s.state().ui.boardAt).toBe('61');
    expect(tabOf(s.state().ui.cockpit).focused).toBe(BOARD_PANE);
    // Nothing opened, nothing selected: the Briefy tab is still in front.
    expect(s.state().ui.cockpit.front).toBe(true);
    expect(s.state().ui.selected).toBeNull();
  });

  it('opens the lit row’s task on a worker tab on the second press, as ⏎ does', () => {
    const { s, rowOf, click } = litOn('61');
    click(rowOf('61'));
    expect(s.state().ui.selected).toBe('61');
    expect(s.state().ui.cockpit.front).toBe(false);
  });

  it('moves this window to another repo on the second press of the row that says it waits', () => {
    const { s, rowOf, build } = standing();
    const went: string[] = [];
    const onMouse = build({ attachRepo: (path) => { went.push(path); } });
    s.event({ type: 'question.asked', questionId: 'q1', text: 'reach unpkg.com?', options: ['once', 'no'], seq: 30, at, repo: '/w/kanban' });
    const press = (): void => { const p = rowOf('kanban'); for (const up of [undefined, 'm'] as const) onMouse(sgrReport(0, p.x, p.y, up)); };
    press();
    expect(went).toEqual([]);
    press();
    expect(went).toEqual(['/w/kanban']);
  });

  it('brings up the card of a chat’s row on the second press, one put away included, and opens no task', () => {
    const { s, rowOf, click } = standing();
    s.event({ type: 'question.asked', questionId: 'q1', text: 'reach unpkg.com?', options: ['y', 'n'], seq: 30, at });
    s.patch({ cardHidden: 'q1' });
    click(rowOf('reach'));
    expect(s.state().ui.cardHidden).toBe('q1');
    click(rowOf('reach'));
    expect([s.state().ui.cardHidden, s.state().ui.summoned, s.state().ui.selected, s.state().ui.cockpit.front]).toEqual([null, 'q1', null, true]);
  });

  it('moves the light rather than opening, when the press is on another row', () => {
    const { s, rowOf, click } = litOn('61');
    click(rowOf('60'));
    expect(s.state().ui.boardAt).toBe('60');
    expect(s.state().ui.cockpit.front).toBe(true);
  });
});

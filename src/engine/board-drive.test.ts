// The board, driven through the real client (the owner, 2026-09-24: "make sure up, down and enter, esc … all work in
// board"). Every key goes in as the bytes a terminal sends — Tab, the arrows, Enter, a lone Esc, `^A 0`, letters —
// through the byte reader, the keymap and the session, and every check reads the frame the client painted.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { boardRow } from '../evals/board-fixture.js';
import { asStamped, type Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { askedFor, click, clickOn, everyFrame, litBoardId as lit, mount, paintedAt, settle, type Mounted } from './drive-fixture.js';
import { until } from './loop-fixture.js';
import { DOCK_COLLAPSED } from '../ui/screens/cockpit-dock.js';
import { columnOf } from '../core/board.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { fakeTerm } from './fake.js';
import { runClient } from './loop.js';
import * as taskDrawing from '../ui/screens/board-task-pane.js';
import * as rowDrawing from '../ui/screens/board-cells.js';
import * as hueDrawing from '../ui/hue.js';

const ESC = '\u001b';
const TAB = '\t';
const DOWN = `${ESC}[B`;
const UP = `${ESC}[A`;
const ENTER = '\r';
const PREFIX = '\u0001';
/** What a task's checks are read from: its own runs, and each merge, which runs them again. */
const CHECKS = ['task.verified', 'merge.red', 'task.merged'];
/** One finished row, one running, one finished: tasks 1, 2 and 3 — and a pull request task 2 opened. */
const CREW = [boardRow(0, 'done'), boardRow(1, 'running'), boardRow(2, 'done')];
const PR = { workId: '2', number: 7, url: 'https://github.com/o/r/pull/7', base: 'main', branch: 'feat/two', state: 'open', fixing: '' };

// F-e34 ledger: src/evals/e34/run.ts, e34/board/rules, R25 (14e34e407, 2026-08-27; owner 2026-10-22).
// Move its pure columnOf predicate here: all eight STATES fixtures and the waiting=false/true twin stay below.
// Destination: src/engine/board-drive.test.ts, exact kept name template "rules/R25: $state waiting=$waiting maps to $column".
// Retirement reason: every original column must match independently; eight passing rows replace columnsRight===8.
it.each([
  { state: 'queued', waiting: false, column: 'inbox' }, { state: 'paused', waiting: false, column: 'inbox' },
  { state: 'running', waiting: false, column: 'running' }, { state: 'verifying', waiting: false, column: 'running' },
  { state: 'running', waiting: true, column: 'needs you' }, { state: 'done', waiting: false, column: 'ready' },
  { state: 'merged', waiting: false, column: 'done' }, { state: 'failed', waiting: false, column: 'failed' },
] as const)('rules/R25: $state waiting=$waiting maps to $column', ({ state, waiting, column }) => {
  expect(columnOf(state, { waiting })).toBe(column);
});

/** A booted client, on the Briefy tab — where it opens, and stays, whatever its crew is doing (the owner,
 *  2026-09-25) — with the pull request on its board. */
const onBoard = async (): Promise<Mounted> => {
  const m = booted();
  await until(() => strip(m) === 'briefy + ▸ agents' && /Pull requests +1/u.test(text(m)));
  return m;
};
const booted = (): Mounted => mount({ board: CREW, answer: (method) => (method === 'prs.list' ? [PR] : method === 'task.hunks' ? { hunks: [] } : null) });
const text = (m: Mounted): string => m.frame().join('\n');
const press = (m: Mounted, ...keys: readonly string[]): string => {
  for (const k of keys) m.term.feed(k);
  return text(m);
};
/** The strip — the frame's first row, the sidebar's columns left off. */
const strip = (m: Mounted): string => (m.frame()[0] ?? '').slice(26).trim().replace(/\s+/gu, ' ');
/** Task 1's merge reached the daemon: the line the reply's chip would send, as a turn. */
const mergedOne = async (m: Mounted): Promise<void> => {
  await until(() => askedFor(m, 'turn.run').length > 0);
  expect(askedFor(m, 'turn.run')).toContainEqual(expect.objectContaining({ input: '/merge 1' }));
};
const BOARD_LABELS = ['Board', 'Changes', 'Review', 'Checks'] as const;
const labelCell = (label: string, cell: string): number =>
  cell === 'first' ? 0 : cell === 'last' ? label.length - 1 : Math.floor(label.length / 2);
const tabTitle = (m: Mounted): number => m.app.frame().findIndex((line) => line.includes('Board') && line.includes('Changes'));
const chooseBoardTab = (m: Mounted, label: string, offset = 0, band = 0): void => {
  const title = tabTitle(m);
  const col = (m.app.frame()[title] ?? '').indexOf(label);
  expect(col).toBeGreaterThan(0);
  click(m, col + offset, title + band, { unflushed: true });
};
const awayFromBoard = async (m: Mounted, o: { readonly focused: boolean }): Promise<void> => {
  if (o.focused) return;
  click(m, 30, 3, { unflushed: true });
  await vi.advanceTimersByTimeAsync(20);
};
const pendingTabs = async (m: Mounted): Promise<void> => {
  const calls = m.fake.asked.length;
  const tabs = [true, false].flatMap((focused) => [
    ['Changes', 'reading the diff…'], ['Review', 'reading the review…'], ['Checks', 'reading checks…'],
  ].map(([label = '', loading = '']) => ({ focused, label, loading })));
  for (const { focused, label, loading } of tabs) {
    await awayFromBoard(m, { focused });
    const writes = m.term.written.length;
    chooseBoardTab(m, label);
    await vi.advanceTimersByTimeAsync(20);
    expect(m.app.frame().join('\n')).toContain(loading);
    expect(m.term.written).toHaveLength(writes + 1);
    expect(m.fake.asked).toHaveLength(calls);
  }
};
const slowBoardAnswer = (method: string): Promise<unknown> => {
  const answer = method === 'repo.state' ? { branch: 'main', dirty: [], moreDirty: 0, commits: [], ahead: 0 }
    : method === 'task.hunks' ? { hunks: [{ index: 0, file: 'retry.ts', added: 1, removed: 0, at: 1, lines: ['+held retry code'] }] }
    : method === 'task.events' || method === 'task.timeline' ? [] : null;
  return new Promise((resolve) => { setTimeout(() => { resolve(answer); }, 1_500); });
};
const holdLabelCells = async (m: Mounted, shows: readonly string[], before: number): Promise<void> => {
  const cells = [true, false].flatMap((focused) => BOARD_LABELS.flatMap((label, index) =>
    [0, 1].flatMap((band) => Array.from({ length: label.length }, (_, offset) => ({ focused, label, index, band, offset })))));
  for (const { focused, label, index, band, offset } of cells) {
      chooseBoardTab(m, label === 'Board' ? 'Checks' : 'Board');
      await vi.advanceTimersByTimeAsync(20);
      await awayFromBoard(m, { focused });
      const writes = m.term.written.length;
      // Inspect the down report's own paint before releasing: selection must never eat a tab press.
      const title = tabTitle(m), col = (m.app.frame()[title] ?? '').indexOf(label);
      m.term.feed(`${ESC}[<0;${String(col + offset + 1)};${String(title + band + 1)}M`);
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame()[title + 1]?.[col], `${label} cell ${String(offset)}, band ${String(band)}, focused=${String(focused)}`).toBe('─');
      expect(m.app.frame().join('\n')).toContain(shows[index]);
      expect(m.term.written).toHaveLength(writes + 1);
      expect(m.fake.asked.slice(before)).toEqual([]);
      m.term.feed(`${ESC}[<0;${String(col + offset + 1)};${String(title + band + 1)}m`);
      await vi.advanceTimersByTimeAsync(20);
  }
};

// F-e24 ledger — E24/R11 (a8013ee7c, 2026-09-17). Original sample "keys":
// each of the eleven original STEPS.name strings below maps to "E24 composer > %s".
// Same bytes, sequential editor/history/menu/mention/shell state, 62x30 terminal,
// actual rendered client and wire. The three turn inputs are now exact strings;
// /help checks zero turn.run calls, the original no-model predicate (Enter still
// notifies draft.begun). Shared E3 data and every board test survive.
// Removal reason: the unit drives the same runClient seam. mount always answers
// repo.files with [], so this fixture uses fakeClient's original two-file answer.
describe('E24 composer', { concurrent: false }, () => {
  let m: Mounted;
  let beforeHelp = 0;
  const home = (): void => { press(m, PREFIX, PREFIX); };
  const slashMenu = (): readonly string[] => text(m).split('\n').filter((r) => !r.includes('❯') && /\s\/[a-z-]+(?:\s\S+)?\s{2,}\S/u.test(r));
  const sent = async (input: string): Promise<void> => {
    await until(() => askedFor(m, 'turn.run').some((p) => typeof p === 'object' && p !== null && 'input' in p && p.input === input));
    expect(askedFor(m, 'turn.run')).toContainEqual(expect.objectContaining({ input }));
  };
  beforeAll(async () => {
    const fake = fakeClient((method) => method === 'repo.files' ? ['src/index.js', 'README.md'] : null);
    const term = fakeTerm({ cols: 62, rows: 30 });
    const app = runClient({ client: fake.client, candidate: 'f', repo: 'demo', pending: [], fronts: null, board: [], profile: 'auto-edits', adapters: ['codex'], tail: [],
      caps: { depth: '16', mouse: true, links: true, notify: false, reader: false, ascii: false, images: 'none', pointer: false, theme: 'clay' } }, term);
    m = { fake, term, app, frame: () => { app.flush(); return app.frame(); } };
    await until(() => text(m).includes('demo'));
  });
  afterAll(() => { m.app.quit(); });
  const steps: readonly (readonly [string, () => void, () => void | Promise<void>])[] = [
    ['typing shows in the box', () => { press(m, 'add a test'); }, () => { expect(text(m)).toContain('add a test'); }],
    ['^A ^A then typing inserts at the start', () => { home(); press(m, 'please '); }, () => { expect(text(m)).toContain('please add a test'); }],
    ['^K kills to the end, ^Y pastes it back', () => {
      home(); press(m, '\u000b');
      expect(text(m)).not.toContain('please add a test');
      press(m, '\u0019');
    }, () => { expect(text(m)).toContain('please add a test'); }],
    ['Enter sends turn.run', () => { press(m, ENTER); }, () => sent('please add a test')],
    ['↑ recalls the line', () => { press(m, UP); }, () => { expect(text(m)).toContain('please add a test'); }],
    ['/ opens the menu, prefix filters', () => { home(); press(m, '\u000b', '/statu'); }, () => { expect(slashMenu().some((r) => r.includes('/status'))).toBe(true); }],
    ['Tab runs a command without arguments', () => { press(m, TAB); }, () => sent('/status')],
    ['@ offers files', () => { press(m, 'explain @src/in'); }, async () => {
      await until(() => text(m).includes('src/index.js'));
      expect(text(m)).toContain('files');
      expect(text(m)).toContain('src/index.js');
    }],
    ['Tab completes the path', () => { press(m, TAB); }, () => { expect(text(m)).toContain('@src/index.js'); }],
    ['! sends a shell line', () => { home(); press(m, '\u000b', '! git status', ENTER); }, () => sent('! git status')],
    ['/help leaves the palette for the command menu and asks no model', () => {
      home(); press(m, '\u000b');
      expect(text(m)).toContain('New task');
      expect(text(m)).toContain('Settings');
      press(m, '/help'); beforeHelp = m.fake.asked.length; press(m, ENTER);
    }, async () => {
      await settle();
      expect(m.app.state().ui.deck).toBe(false);
      expect(m.app.state().editor.text).toBe('/');
      expect(slashMenu().length).toBeGreaterThan(0);
      expect(m.fake.asked.slice(beforeHelp).filter((call) => call.method === 'turn.run')).toEqual([]);
    }],
  ];
  it.each(steps)('%s', async (_name, act, check) => { act(); await check(); });
});

describe('the board, driven through the real client', () => {
  it.each([
    ['Changes', 'no changes yet · watching'],
    ['Review', 'Not reviewed'],
    ['Checks', 'no verification recorded'],
  ])('keeps a queued task’s %s empty state when no hunks read is requested', (label, expected) => {
    const m = mount({ board: [{ ...boardRow(0, 'running'), state: 'queued' }], size: { cols: 200, rows: 50 } });
    try {
      m.fake.emit(asStamped({ type: 'task.created', taskId: '1', brief: 'edit the planned file', compiled: null, files: ['src/index.ts'] }, { seq: 1, at: 1, repo: '/r/triage' }));
      press(m, TAB, DOWN);
      chooseBoardTab(m, label);
      expect(text(m)).toContain(expected);
      if (label === 'Changes') expect(text(m)).toContain('src/index.ts');
      expect(askedFor(m, 'task.hunks')).toEqual([]);
      expect(askedFor(m, 'task.events')).toEqual([]);
    } finally { m.app.quit(); }
  });

  it.each([
    { name: 'recorded checks', events: [asStamped({ type: 'task.verified', taskId: '1', passed: true, checks: [{ name: 'types', ok: true, evidence: 'types clean', rule: '' }] }, { seq: 1, at: 1, repo: '/r/triage' })], shown: 'types clean' },
    { name: 'no recorded checks', events: [], shown: 'no verification recorded' },
  ])('asks for an ended task and shows $name when its checks answer lands', async ({ events, shown }) => {
    vi.useFakeTimers();
    const firstEvents = Promise.withResolvers<readonly Stamped[]>();
    const m = mount({ board: [boardRow(0, 'done')], size: { cols: 200, rows: 50 }, answer: (method) =>
      method === 'prs.list' ? [] : method === 'task.events' ? firstEvents.promise : slowBoardAnswer(method) });
    try {
      expect(askedFor(m, 'task.hunks')).toEqual([]);
      chooseBoardTab(m, 'Changes');
      await vi.advanceTimersByTimeAsync(20);
      expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '1' }]);
      for (const [label, waiting] of [['Changes', 'reading the diff…'], ['Review', 'reading the review…']] as const) {
        chooseBoardTab(m, label);
        await vi.advanceTimersByTimeAsync(20);
        expect(m.app.frame().join('\n'), `${label} while reading`).toContain(waiting);
        expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '1' }]);
      }
      press(m, TAB, DOWN);
      await vi.advanceTimersByTimeAsync(1_600);
      expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '1' }]);
      chooseBoardTab(m, 'Changes');
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame().join('\n')).toContain('held retry code');
      chooseBoardTab(m, 'Checks');
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame().join('\n')).toContain('reading checks…');
      expect(askedFor(m, 'task.events')).toEqual([{ taskId: '1', types: CHECKS }]);
      firstEvents.resolve(events);
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain(shown);
      expect(text(m)).not.toContain('reading checks…');
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it('reads a selected row again after same-task reattachment rests', async () => {
    vi.useFakeTimers();
    const nextHunks = Promise.withResolvers<unknown>();
    const nextEvents = Promise.withResolvers<readonly Stamped[]>();
    const row = boardRow(0, 'done');
    const next = fakeClient((method) =>
      method === 'repo.attach' ? { repo: '/r/triage', candidate: 'fake:model', adapters: [] }
        : method === 'status' ? { candidate: 'fake:model', prefixHash: '', busy: false, pending: [], adapters: [] }
        : method === 'board.list' ? [row]
          : method === 'transcript.tail' ? []
            : method === 'profile.get' ? 'auto-edits'
              : method === 'prs.list' ? []
                : method === 'task.hunks' ? nextHunks.promise
                  : method === 'task.events' ? nextEvents.promise
                    : method === 'repo.state' ? slowBoardAnswer(method) : null);
    const m = mount({ board: [row], size: { cols: 200, rows: 50 }, answer: (method) =>
      method === 'prs.list' ? [] : slowBoardAnswer(method),
    again: () => Promise.resolve(ok(next.client)) });
    try {
      press(m, TAB, DOWN);
      expect(text(m)).toContain('#1 ·');
      await vi.advanceTimersByTimeAsync(1_800);
      chooseBoardTab(m, 'Changes');
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain('held retry code');
      chooseBoardTab(m, 'Board');
      await vi.advanceTimersByTimeAsync(150);
      m.fake.die();
      await vi.advanceTimersByTimeAsync(1_020);
      expect(next.asked.filter((call) => call.method === 'board.list')).toHaveLength(1);
      expect(next.asked.filter((call) => call.method === 'task.hunks' || call.method === 'task.events')).toEqual([]);
      await vi.advanceTimersByTimeAsync(150);
      expect(next.asked.filter((call) => call.method === 'task.hunks' || call.method === 'task.events').map((call) => [call.method, call.params]))
        .toEqual([['task.hunks', { taskId: '1' }], ['task.events', { taskId: '1', types: CHECKS }]]);
      chooseBoardTab(m, 'Checks');
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain('reading checks…');
      chooseBoardTab(m, 'Changes');
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain('reading the diff…');
      nextHunks.resolve({ hunks: [{ index: 0, file: 'retry.ts', added: 1, removed: 0, at: 1, lines: ['+fresh retry code'] }] });
      nextEvents.resolve([]);
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain('fresh retry code');
      expect(text(m)).not.toContain('reading the diff…');
      chooseBoardTab(m, 'Checks');
      await vi.advanceTimersByTimeAsync(20);
      expect(text(m)).toContain('no verification recorded');
      expect(text(m)).not.toContain('reading checks…');
      expect(next.asked.filter((call) => call.method === 'task.hunks')).toHaveLength(1);
      expect(next.asked.filter((call) => call.method === 'task.events')).toHaveLength(1);
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it('reads hunks and checks for the last board selection after it rests', async () => {
    vi.useFakeTimers();
    const m = mount({ board: [boardRow(0, 'done'), boardRow(1, 'done'), boardRow(2, 'done')], size: { cols: 200, rows: 50 }, answer: (method) => method === 'prs.list' ? [] : slowBoardAnswer(method) });
    try {
      press(m, TAB);
      const before = m.fake.asked.length;
      for (const row of ['#2 ·', '#3 ·']) {
        press(m, DOWN);
        expect(text(m)).toContain(row);
        expect(m.fake.asked.slice(before)).toEqual([]);
        await vi.advanceTimersByTimeAsync(50);
      }
      expect(m.fake.asked.slice(before)).toEqual([]);
      await vi.advanceTimersByTimeAsync(150);
      expect(m.fake.asked.slice(before).filter((a) => a.method === 'task.hunks' || a.method === 'task.events'))
        .toEqual([
          expect.objectContaining({ method: 'task.hunks', params: { taskId: '3' } }),
          expect.objectContaining({ method: 'task.events', params: { taskId: '3', types: CHECKS } }),
        ]);
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it('waits for a new rest before rereading a revisited board row', async () => {
    vi.useFakeTimers();
    const m = mount({ board: [boardRow(0, 'done'), boardRow(1, 'done'), boardRow(2, 'done')], size: { cols: 200, rows: 50 }, answer: (method) =>
      method === 'prs.list' ? [] : slowBoardAnswer(method) });
    const reads = () => m.fake.asked.filter((call) => call.method === 'task.hunks' || call.method === 'task.events').map((call) => [call.method, call.params]);
    try {
      press(m, TAB, DOWN);
      expect(text(m)).toContain('#2 ·');
      await vi.advanceTimersByTimeAsync(150);
      expect(reads()).toEqual([['task.hunks', { taskId: '2' }], ['task.events', { taskId: '2', types: CHECKS }]]);

      const beforeB = m.fake.asked.length;
      press(m, DOWN);
      expect(text(m)).toContain('#3 ·');
      expect(m.fake.asked.slice(beforeB)).toEqual([]);
      m.fake.emit(asStamped({ type: 'worker.text', taskId: '2', workerId: 'w1', text: 'reading the next file' }, { seq: 1, at: 1_000, repo: '/r/triage' }));
      m.app.flush();

      const beforeA = m.fake.asked.length;
      press(m, UP);
      expect(text(m)).toContain('#2 ·');
      expect(m.fake.asked.slice(beforeA)).toEqual([]);
      await vi.advanceTimersByTimeAsync(150);
      expect(reads()).toEqual([
        ['task.hunks', { taskId: '2' }],
        ['task.events', { taskId: '2', types: CHECKS }],
        ['task.hunks', { taskId: '2' }],
      ]);
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it.each([80, 120, 200].flatMap((cols) => [false, true].flatMap((worker) => [false, true].flatMap((focused) =>
    ['first', 'middle', 'last'].map((cell) => ({ cols, worker, focused, cell }))))))
  ('switches from whole Changes on one $cell click at $cols columns, worker=$worker focused=$focused', async ({ cols, worker, focused, cell }) => {
    vi.useFakeTimers();
    const m = mount({ board: [boardRow(0, 'done')], size: { cols, rows: 50 }, answer: (method) => method === 'prs.list' ? [] : slowBoardAnswer(method) });
    try {
      if (cols < 200) press(m, PREFIX, 'd');
      if (worker) press(m, TAB, DOWN, ENTER);
      if (cols >= 120) chooseBoardTab(m, 'Changes');
      else if (!(m.frame()[1] ?? '').includes('Changes  [ ]')) clickOn(m, '[ ]');
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame().join('\n')).toContain('reading the diff…');
      press(m, ENTER);
      expect(m.app.frame().join('\n')).toContain('Changes');
      await awayFromBoard(m, { focused });
      const label = cols >= 120 ? 'Review' : '[ ]';
      const offset = labelCell(label, cell);
      const calls = m.fake.asked.length;
      if (cols >= 120) chooseBoardTab(m, label, offset);
      else click(m, (m.frame()[1] ?? '').indexOf(label) + offset, 1, { unflushed: true });
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame().join('\n')).toContain('reading the review');
      expect(m.fake.asked).toHaveLength(calls);
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it('switches the worker board tab on one press while its CLI has the keys', async () => {
    vi.useFakeTimers();
    const worker = { ...boardRow(0, 'running'), adapter: 'codex' };
    const m = mount({ board: [worker], terminals: ['codex'], size: { cols: 200, rows: 50 }, answer: (method) => method === 'prs.list' ? [] : slowBoardAnswer(method) });
    try {
      press(m, TAB, DOWN, ENTER, PREFIX, 'a');
      expect(askedFor(m, 'task.attach')).toEqual([{ taskId: '1' }]);
      const at = tabTitle(m), col = (m.app.frame()[at] ?? '').indexOf('Review');
      expect(col).toBeGreaterThan(0);
      m.term.feed(`${ESC}[<0;${String(col + 1)};${String(at + 1)}M`);
      await vi.advanceTimersByTimeAsync(20);
      expect(m.app.frame()[at + 1]?.[col]).toBe('─');
      expect(askedFor(m, 'task.detach')).toEqual([{ taskId: '1' }]);
      expect(askedFor(m, 'task.keys')).toEqual([]);
      m.term.feed(`${ESC}[<0;${String(col + 1)};${String(at + 1)}m`);
    } finally { m.app.quit(); vi.useRealTimers(); }
  });

  it.each([false, true])('draws held tabs on the next paint without calls or row builds after slow read-ahead, worker=%s', async (worker) => {
    vi.useFakeTimers();
    vi.stubEnv('BRIEFY_MOTION', 'on');
    vi.stubEnv('BRIEFY_REDUCE_MOTION', 'off');
    const taskRows = vi.spyOn(taskDrawing, 'boardTaskRows');
    const listRows = vi.spyOn(rowDrawing, 'boardRowCells');
    const hues = vi.spyOn(hueDrawing, 'huesOf');
    const builds = (): number => taskRows.mock.calls.length + listRows.mock.calls.length;
    const prs = Promise.withResolvers<readonly unknown[] | null>();
    const m = mount({ board: [boardRow(0, 'done')], size: { cols: 200, rows: 50 }, answer: (method) => method === 'prs.list' ? prs.promise : slowBoardAnswer(method) });
    const frames = everyFrame(m, []);
    try {
      press(m, TAB, DOWN);
      // Selection starts the retained reads before any inner tab opens, even with a 1.5 s wire.
      await vi.advanceTimersByTimeAsync(200);
      expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '1' }]);
      expect(askedFor(m, 'task.events')).toContainEqual({ taskId: '1', types: CHECKS });
      if (worker) press(m, ENTER);
      chooseBoardTab(m, 'Board');
      await pendingTabs(m);
      chooseBoardTab(m, 'Board');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(askedFor(m, 'task.timeline')).toEqual([{ taskId: '1' }]);
      expect(askedFor(m, 'task.hunks')).toEqual([{ taskId: '1' }]);
      const checkoutReads = askedFor(m, 'repo.state').length;
      // Both events fit in one batch: settlement must refresh before any navigation, even with no new row.
      m.fake.emit(asStamped({ type: 'task.merged', taskId: '1', branch: 'feat/1', files: [] }, { seq: 1, at: Date.now(), repo: '/r/triage' }));
      m.fake.emit(asStamped({ type: 'turn.done', turnId: 'merge', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 }, { seq: 2, repo: '/r/triage' }));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(askedFor(m, 'repo.state')).toHaveLength(checkoutReads + 1);
      const labels = BOARD_LABELS;
      const shows = ['Needs you', 'held retry code', 'Not reviewed', 'no verification recorded'] as const;
      for (let i = 1; i <= labels.length; i += 1) {
        press(m, ']');
        await vi.advanceTimersByTimeAsync(20);
        expect(text(m)).toContain(shows[i % labels.length]);
      }
      expect(taskRows.mock.calls.length).toBeGreaterThan(0);
      expect(listRows.mock.calls.length).toBeGreaterThan(0);
      if (worker) expect(hues.mock.calls.length).toBeGreaterThan(0);
      const before = m.fake.asked.length;
      // Surface a deferred failure inside the measured window. Its conversation line must not make the
      // next tab key fetch checkout state: reporting a read failure does not change git.
      prs.resolve(null);
      const switches = [1, -1].flatMap((direction) => Array.from({ length: labels.length * 2 }, (_, i) => ({ direction, step: i + 1 })));
      for (const { direction, step } of switches) {
        const at = ((direction * step) % labels.length + labels.length) % labels.length;
        const label = labels[at], content = shows[at];
        if (label === undefined || content === undefined) throw new Error('missing tab expectation');
        const writes = m.term.written.length;
        const built = builds();
        const hued = hues.mock.calls.length;
        const shown = paintedAt(m, (rows) => rows.join('\n').includes(content), 1_000);
        if (step <= labels.length) m.term.feed(direction === 1 ? ']' : '[');
        else chooseBoardTab(m, label);
        // Observe the loop's own first scheduled paint, without frame()/flush() painting for the test.
        await vi.advanceTimersByTimeAsync(20);
        expect(m.app.frame().join('\n')).toContain(content);
        expect(await shown).toBe(writes + 1);
        expect(builds() - built, `${label} rows built on a held switch`).toBe(0);
        expect(hues.mock.calls.length - hued, `${label} crew hues built on a held switch`).toBe(0);
        expect(m.fake.asked.slice(before)).toEqual([]);
      }
      await holdLabelCells(m, shows, before);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(m.fake.asked.slice(before)).toEqual([]);
      expect(frames.writes()).toBeGreaterThan(0);
      expect(frames.broken()).toEqual([]);
    } finally { m.app.quit(); taskRows.mockRestore(); listRows.mockRestore(); hues.mockRestore(); vi.unstubAllEnvs(); vi.useRealTimers(); }
  });

  it('marks a batch and routes each ready row through the existing merge queue', async () => {
    const m = await onBoard();
    try {
      press(m, TAB, 'x', DOWN, 'x');
      expect(text(m)).toContain('2 marked, both ready');
      press(m, 'm');
      await until(() => askedFor(m, 'turn.run').length >= 2);
      expect(askedFor(m, 'turn.run')).toMatchObject([{ input: '/merge 1' }, { input: '/merge 3' }]);
    } finally { m.app.quit(); }
  });

  it('narrows navigation, clears back to the board and peeks without opening a worker tab', async () => {
    const stored = asStamped({ type: 'worker.tool', taskId: '2', workerId: 'w1', id: 'stored-read', name: 'Read', input: { file_path: 'peek-history-proof.ts' }, parent: null }, { seq: 50, at: 50, repo: '/r/triage' });
    const m = mount({ board: CREW, answer: (method, params) => {
      if (method === 'prs.list') return [PR];
      return method === 'task.timeline' && typeof params === 'object' && params !== null && 'taskId' in params && params.taskId === '2' ? [stored] : null;
    } });
    try {
      await until(() => /Pull requests +1/u.test(text(m)));
      press(m, TAB, '/', 'task 3');
      expect(text(m)).toMatch(/\/ task 3▏\s+1 of 4/u);
      press(m, DOWN);
      expect(lit(m)).toBe('#3');
      press(m, ESC);
      await until(() => text(m).includes('. menu  esc back'));
      press(m, DOWN, ' ');
      expect(text(m)).toContain('· live');
      expect(text(m)).toContain('esc close');
      await until(() => text(m).includes('peek-history-proof.ts'));
      expect(text(m)).toContain('peek-history-proof.ts');
      expect(askedFor(m, 'task.timeline').filter((p) => typeof p === 'object' && p !== null && 'taskId' in p && p.taskId === '2')).toEqual([{ taskId: '2' }]);
      expect(strip(m)).toBe('briefy + ▸ agents');
      press(m, ' ');
      expect(text(m)).toContain('. menu  esc back');
    } finally { m.app.quit(); }
  });

  // The owner, 2026-09-25: "go with your recommendation of staying put". A worker opening its tab under you pulled
  // you out of the conversation with every task you filed there.
  it('boots on the Briefy tab with a worker running, and stays there when another starts — the board shows it', async () => {
    const m = await onBoard();
    expect(text(m)).toMatch(/Working +1/u);
    m.fake.emit({ type: 'task.created', taskId: '9', brief: 'task 9', compiled: null, seq: 90, at: 90, repo: '/r/triage' });
    m.fake.emit({ type: 'task.started', taskId: '9', workerId: 'w-9', adapter: 'codex', cwd: '/r/triage', rulesHash: '', cardHash: '', reason: '', light: false, seq: 91, at: 91, repo: '/r/triage' });
    await until(() => /Working +2/u.test(text(m)));
    // No worker tab opened for either: one opens when you pick a worker (2026-10-04).
    expect(strip(m)).toBe('briefy + ▸ agents');
    expect(text(m)).not.toMatch(/#\d+ ·/u);
    m.app.quit();
  });

  it('is home on ^A 0: the board beside the chat, the chat holding the keys', async () => {
    const m = await onBoard();
    expect(strip(m)).toBe('briefy + ▸ agents');
    const f = text(m);
    expect(f).toContain('Needs you');
    expect(f).toContain('Working');
    expect(f).toContain('Pull requests');
    expect(f).toContain('tab moves the keys here');
    m.app.quit();
  });

  it('takes the keys on Tab, walks with ↓ and ↑ and stops at the ends', async () => {
    const m = await onBoard();
    expect(press(m, TAB)).toContain('↑↓ move');
    expect(lit(m)).toBe('#1');
    press(m, DOWN);
    expect(lit(m)).toBe('#3');
    press(m, DOWN);
    expect(lit(m)).toBe('#2');
    press(m, DOWN, DOWN, DOWN);
    expect(lit(m)).toBe('#7');
    expect(text(m)).toContain(PR.url);
    press(m, UP, UP, UP, UP, UP, UP);
    expect(lit(m)).toBe('#1');
    m.app.quit();
  });

  it('runs the lit row’s chip by its letter, as the line the reply’s chip would send', async () => {
    const m = await onBoard();
    press(m, TAB, 'm');
    await mergedOne(m);
    m.app.quit();
  });

  it('opens the lit row on a worker tab with Enter, counts what waits on the Briefy chip, and ^A 0 comes home', async () => {
    const m = await onBoard();
    press(m, TAB, DOWN, ENTER);
    // The tab nobody named says what it shows, `#3`, not its number (task row 105).
    expect(strip(m)).toBe('briefy · 2 #3 + ▸ agents');
    expect(text(m)).toContain('Changes');
    await until(() => text(m).includes('#3 ·'));
    expect(text(m)).toContain('#3 ·');
    // Two keypresses, two chunks, as a terminal sends them: one chunk is one key to the byte reader (`input.ts`).
    press(m, PREFIX, '0');
    expect(strip(m)).toBe('briefy #3 + ▸ agents');
    expect(text(m)).toContain('Pull requests');
    // The row you opened waited on you, so it is in your hands now (task row 80): back on the board the light is on what
    // needs you first. A row opened to watch would have kept it.
    expect(lit(m)).toBe('#1');
    m.app.quit();
  });

  it('gives the worker the whole height on its tab, the chat its bar until you type, and ^A - opens the chat under it', async () => {
    const m = await onBoard();
    press(m, TAB, DOWN, ENTER);
    // Nothing typed on a worker's tab with no terminal: no box of Briefy's under it, the bar alone (the owner, 2026-10-13).
    expect(m.frame().some((r) => r.includes('┌ triage'))).toBe(false);
    expect(m.frame().join('\n')).toContain('#3');
    // The first key opens the line with it: the chat's own box — titled with the repo — within the strip's rows at the foot.
    press(m, 'h');
    const rows = m.frame();
    const chat = rows.findLastIndex((r) => r.includes('┌ triage'));
    expect(rows.length - chat).toBeLessThanOrEqual(DOCK_COLLAPSED + 1);
    press(m, PREFIX, '-');
    const open = m.frame();
    expect(open.length - open.findLastIndex((r) => r.includes('┌ triage'))).toBeGreaterThan(DOCK_COLLAPSED + 1);
    m.app.quit();
  });

  // The owner, 2026-09-25: "when i type something in composer are we sending that to a worker?" No — the strip
  // under a worker is Briefy's composer. A worker hears you only by the doors that say so: `tell #n` and `^A a`.
  it('sends a line typed on a worker tab to Briefy, and never a key to the worker', async () => {
    const m = await onBoard();
    press(m, TAB, DOWN, DOWN, ENTER);
    expect(text(m)).toContain('#2');
    press(m, 'h', 'i', ENTER);
    await until(() => askedFor(m, 'turn.run').length > 0);
    expect(askedFor(m, 'turn.run')).toContainEqual(expect.objectContaining({ input: 'hi' }));
    expect([...askedFor(m, 'task.keys'), ...askedFor(m, 'task.tell')]).toEqual([]);
    m.app.quit();
  });

  // The owner's screen, 2026-09-24: a boot whose conversation held an old answer to an old line opened the chat
  // on every worker tab — history read back as if it were an answer arriving now.
  it('boots with the worker tab’s chat folded, whatever the conversation it read back holds', async () => {
    const tail: readonly Stamped[] = [
      asStamped({ type: 'turn.started', turnId: 'old', kind: 'chat', input: 'hi' }, { seq: 1, at: 1, repo: '/r/triage' }),
      asStamped({ type: 'turn.delta', turnId: 'old', text: 'Hi — the board is clear.' }, { seq: 2, at: 1, repo: '/r/triage' }),
      asStamped({ type: 'turn.done', turnId: 'old', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1 }, { seq: 3, at: 1, repo: '/r/triage' }),
    ];
    const m = mount({ tail });
    await until(() => text(m).includes('the board is clear'));
    // `^A c` opens the first worker tab: none opens with the client (2026-10-04).
    press(m, PREFIX, 'c');
    const rows = m.frame();
    expect(rows.length - rows.findLastIndex((r) => r.includes('┌ triage'))).toBeLessThanOrEqual(DOCK_COLLAPSED + 1);
    m.app.quit();
  });

  it('opens the task a pull request came from, with Enter on its row', async () => {
    const m = await onBoard();
    press(m, TAB, DOWN, DOWN, DOWN, ENTER);
    expect(text(m)).toContain('Changes');
    await until(() => text(m).includes('#2 ·'));
    expect(text(m)).toContain('#2 ·');
    m.app.quit();
  });

  it('gives the keys back to the chat on Esc, and what you type then is the chat’s', async () => {
    const m = await onBoard();
    press(m, TAB);
    m.term.feed(ESC);
    await until(() => text(m).includes('tab moves the keys here'));
    expect(press(m, 'hello')).toContain('hello');
    m.app.quit();
  });

  it('types a letter the board has no use for into the chat, and gives the chat the keys with it', async () => {
    const m = await onBoard();
    press(m, TAB);
    const f = press(m, 'why');
    expect(f).toContain('why');
    expect(f).toContain('tab moves the keys here');
    m.app.quit();
  });
});

// Task row 74: a right click on a row of the board opens that row's menu, lit, and an act that cannot be undone asks in
// a box first — `No` on the bar, so a stray Enter or a second stray click keeps everything as it was (the owner,
// 2026-10-06: "someone may have clicked it accidentally").

const BOARD_FROM = 110;
/** The grid draws titles rather than ids. Find the fixture's visible title in the board; a revealed PR
 *  repeats its task's title after that task's row. */
const boardRowAt = (m: Mounted, id: string): { readonly row: number; readonly col: number } => {
  const rows = m.frame();
  const title = `task ${id.startsWith('#') ? PR.workId : id}:`;
  const matches = rows.flatMap((line, row) => {
    const field = line.slice(BOARD_FROM);
    return /^\s*\S\s+(?:#\d+\s+)?task \d+:/u.test(field) && field.includes(title) && !/#\d+\s*│$/u.test(field) ? [{ row, col: line.indexOf(title, BOARD_FROM) }] : [];
  });
  const at = id.startsWith('#') ? matches.at(-1) : matches[0];
  if (at === undefined) throw new Error(`board row ${id} is not on screen:\n${text(m)}`);
  return at;
};
const rightClick = (m: Mounted, at: { readonly row: number; readonly col: number }): void => {
  m.term.feed(`${ESC}[<2;${String(at.col + 1)};${String(at.row + 1)}M`);
  m.term.feed(`${ESC}[<2;${String(at.col + 1)};${String(at.row + 1)}m`);
  m.app.flush();
};

describe('a board row’s menu, and the box before what cannot be undone', () => {
  it('opens on the row you right-clicked, lights it, and offers that row’s own moves', async () => {
    const m = await onBoard();
    rightClick(m, boardRowAt(m, '2'));
    const f = text(m);
    for (const item of ['open it', 'changes', 'tell', 'pause', 'stop']) expect(f).toContain(item);
    expect(f).not.toContain('merge it');
    expect(lit(m)).toBe('#2');
    m.app.quit();
  });

  it('asks before a stop: Enter on the box keeps it running, `y` stops it', async () => {
    const m = await onBoard();
    rightClick(m, boardRowAt(m, '2'));
    clickOn(m, 'stop');
    let f = text(m);
    expect(f).toContain('Stop #2');
    expect(f).toContain('stops mid-step · files stay · /resume goes on');
    expect(f).toContain('❯ 1. No, keep it');
    expect(f).toContain('2. Yes, stop it');
    expect(askedFor(m, 'task.kill')).toEqual([]);
    // A stray Enter: the bar is on `No`, so nothing happens and the box goes.
    m.term.feed(ENTER);
    f = text(m);
    expect(f).not.toContain('Yes, stop it');
    expect(askedFor(m, 'task.kill')).toEqual([]);
    rightClick(m, boardRowAt(m, '2'));
    clickOn(m, 'stop');
    m.term.feed('y');
    m.app.flush();
    await until(() => askedFor(m, 'task.kill').length > 0);
    expect(askedFor(m, 'task.kill')).toEqual([{ taskId: '2' }]);
    m.app.quit();
  });

  it.each(['click', 'Enter', 'm'])('asks inline before merging after %s, cancels on Esc or a click away, and approves once', async (input) => {
    const m = await onBoard();
    const choose = (): void => {
      rightClick(m, boardRowAt(m, '1'));
      if (input === 'click') clickOn(m, 'merge it');
      else press(m, input === 'Enter' ? ENTER : 'm');
    };
    choose();
    expect(text(m)).toContain('Merge into your branch?');
    expect(text(m)).toContain('⏎ yes · esc no');
    expect(text(m)).not.toContain('Merge #1');
    expect(askedFor(m, 'turn.run')).toEqual([]);
    click(m, 2, 2);
    expect(text(m)).not.toContain('Merge into');
    choose();
    press(m, ESC);
    await settle();
    expect(text(m)).not.toContain('Merge into');
    expect(askedFor(m, 'turn.run')).toEqual([]);
    choose();
    press(m, ENTER, ENTER);
    await mergedOne(m);
    expect(askedFor(m, 'turn.run')).toHaveLength(1);
    expect(text(m)).not.toContain('Merge into');
    m.app.quit();
  });

  it('opens the lit row’s menu from the board’s keys with `.`, where the hint says', async () => {
    const m = await onBoard();
    m.term.feed(TAB);
    expect(text(m)).toContain('. menu');
    m.term.feed(DOWN);
    m.term.feed('.');
    const f = text(m);
    expect(f).toContain('merge it');
    expect(f).toContain('copy branch name');
    expect(lit(m)).toBe('#3');
    m.app.quit();
  });

  it('offers a pull request its page, its link and its branch, and copies what it says', async () => {
    const m = await onBoard();
    press(m, TAB, DOWN, DOWN, DOWN);
    rightClick(m, boardRowAt(m, '#7'));
    const f = text(m);
    for (const item of ['open in browser', 'copy link', 'copy branch name']) expect(f).toContain(item);
    clickOn(m, 'copy link');
    const copied = `${ESC}]52;c;${Buffer.from(PR.url).toString('base64')}\u0007`;
    await until(() => m.term.written.includes(copied));
    expect(m.term.written).toContain(copied);
    expect(text(m)).not.toContain('copied the link');
    m.app.quit();
  });
});

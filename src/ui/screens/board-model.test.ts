// The board's rows (the Briefy tab, 2026-09-24): which task lands in which section, in what order, wearing which
// word — read off the same tree, the same `columnOf` and the same chips the rest of the client reads.
import { asciiTwin } from '../paint/twins.js';
import { describe, expect, it, vi, type MockInstance } from 'vitest';
import { asStamped, type Stamped } from '../../core/events.js';
import { waitFor, type Wait } from '../../core/wait.js';
import { KILLED_BY_YOU } from '../../core/words.js';
import { LEFT_BEHIND } from '../../memory/short-jobs.js';
import { frameInput, stamper } from '../../evals/frame-fixture.js';
import { forTask, offerRow } from '../offer.js';
import { emptyTree, reduceTree, restoreTree } from '../tree.js';
import { heldDue } from '../paint/living.js';
import { markOf } from './cockpit-sidebar.js';
import { boardOf, litRow, needsYou, type BoardRow } from './board-model.js';
import { cockpitFrom } from './cockpit-live.js';
import type { PrWire } from '../../core/rpc.js';
import type { FrameInput } from './frame.js';
import type { Question } from '../state.js';
import { foldGroups, liveTasks, type LiveInput } from './live.js';
import { tasksScreen } from './tasks.js';
import { textOf } from '../paint/model.js';
import * as inspector from './board-inspector.js';
import * as liveFacts from './live-fact.js';
import * as offers from '../offer.js';
import { BOARD_FACTS, boardRow } from '../../evals/board-fixture.js';
import { boardPane, boardRoom } from './cockpit-board.js';
import { compose } from '../../engine/grid.js';
import { paintRow } from '../paint/paint.js';
import { row as paintModelRow } from '../paint/model.js';
import { movedCell } from '../paint/moving.js';
import * as paintModel from '../paint/model.js';
import * as columns from '../../core/board.js';
import { boardDay, boardIndex, landedAfter } from './board-index.js';
import { boardTabs } from './board-tabs.js';
import { openedWatched, reduceWatched } from './live-worker.js';
import { boardRowCells } from './board-cells.js';

const AT = 1_000;
const MINUTE = 60_000;
const SECOND = 1_000;
const SCALE_RECT = { x: 0, y: 0, w: 70, h: 50 };
const scaleRows = (count: number, facts: (i: number) => Partial<ReturnType<typeof boardRow>>) =>
  Array.from({ length: count }, (_, i) => ({ ...boardRow(i, 'running'), ...facts(i) }));
const scaleFrame = (wire: readonly ReturnType<typeof boardRow>[]): FrameInput => {
  const base = frameInput();
  return { ...base, ui: { ...base.ui, boardAt: '1' }, live: { ...base.live, tree: restoreTree(wire), now: 30_000, alive: true } };
};
const ev = stamper(AT);
const created = (taskId: string, brief: string, mode?: string): Stamped => ev({ type: 'task.created', taskId, brief, compiled: mode === undefined ? null : { task: brief, constraints: [], doneWhen: [], mode } });
const started = (taskId: string): Stamped => ev({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: 'raw-openai', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false });
const run = (taskId: string, brief: string): readonly Stamped[] => [created(taskId, brief), started(taskId)];

// A row's chips are kept while its own node stands: the fix's moves reach the work's row through the work's node.
it('moves the work’s row between its fix’s report and its merge as only the fix changes, through the kept board', () => {
  const base = frameInput();
  const held = 'not taken — task #3 did not merge — it conflicts with main in README.md · task #10 brings main into it and keeps both sides — /merge 10 lands both once it is checked and reviewed';
  const work = { ...boardRow(2, 'done'), landsOn: 'main', lastAction: held }, fix = { ...boardRow(9, 'running'), landsOn: 'main', origin: { kind: 'land' as const, ref: '3' } };
  const filed = [work, fix].reduce((t, row) => reduceTree(t, ev({ type: 'task.row', taskId: row.id, row })), emptyTree());
  const conflicted = reduceTree(filed, ev({ type: 'merge.conflicted', workId: '3', into: 'main', files: ['README.md'] }));
  const chipsOf = (tree: typeof filed): readonly string[] | undefined => boardOf({ ...base, live: { ...base.live, tree } }, { focused: false }).rows.find((r) => r.key === '3')?.chips.map((chip) => chip.line);
  expect(chipsOf(conflicted)).toEqual(['/report 10', '/review 3']);
  const done = reduceTree(conflicted, ev({ type: 'task.row', taskId: '10', row: { ...fix, state: 'done' } }));
  expect(chipsOf(done)).toEqual(['/merge 10', '/review 3']);
  const reviewing = reduceTree(done, ev({ type: 'review.priced', taskId: '10', reviewTaskId: '11', ms: 1, costUsd: 0, tokens: 0 }));
  expect(chipsOf(reviewing)).toEqual(['/report 10', '/review 3']);
  expect(reviewing.tasks['3']).not.toBe(done.tasks['3']);
});

it('keeps the three execution lists on the task row’s last line across later verdicts', () => {
  const f = frameInput();
  const events = [...run('84', 'fix the cli'), ev({ type: 'task.done', taskId: '84', summary: 'cli fixed', confidence: 1, workerId: 'w84' })];
  const tree = events.reduce(reduceTree, emptyTree());
  const frame = { ...f, live: { ...f.live, tree }, watched: events.reduce(reduceWatched, f.watched) };
  const before = boardOf(frame, { focused: true }).rows.find((row) => row.id === '84');
  expect(before?.body).toBe('cli fixed');
  const verification = ev({ type: 'task.verified', taskId: '84', passed: false, checks: [{
    name: 'test', ok: false, rule: '', evidence: 'setup red',
    execution: { ran: ['a.test.ts'], setupFailed: ['setup.test.ts'], leftOut: ['left.test.ts'] },
  }] });
  const board = boardOf({ ...frame, watched: reduceWatched(frame.watched, verification) }, { focused: true });
  const after = board.rows.find((row) => row.id === '84');
  expect(after?.body.split('\n').at(-1)).toBe('tests run: a.test.ts · setup failed: setup.test.ts · left out: left.test.ts');
  for (const width of [36, 100]) {
    const drawn = inspector.inspectorLines(after, width, { air: false, full: true }, board)
      .map((cells) => textOf(paintModelRow('base', cells))).join('\n');
    expect(drawn).toContain('a.test.ts');
    expect(drawn).toContain('setup.test.ts');
    expect(drawn).toContain('left.test.ts');
  }
});

describe('a running task whose worker has spoken, while a wait is open on it', () => {
  const WORDS = 'I found the retry path.';
  const LOADS = 'qwen3: loading the model first';
  const said = ev({ type: 'worker.text', taskId: '84', workerId: 'w84', text: WORDS });
  const waits = (detail: string, wait?: Wait): Stamped => ev({ type: 'task.alert', taskId: '84', kind: 'no-start', detail, ...(wait === undefined ? {} : { wait }) });
  /** The task's row as the board draws it, and the line its card in the chat says. */
  const drawn = (events: readonly Stamped[], from = emptyTree()): { readonly row: string; readonly card: string | undefined } => {
    const f = frameInput(), tree = events.reduce(reduceTree, from);
    const frame = { ...f, live: { ...f.live, tree }, watched: events.reduce(reduceWatched, f.watched) };
    const board = boardOf(frame, { focused: true });
    const row = inspector.inspectorLines(board.rows.find((r) => r.id === '84'), 160, { air: false, full: true }, board).map((cells) => textOf(paintModelRow('base', cells))).join('\n');
    return { row, card: liveFacts.liveRowsOf({ tree, watched: frame.watched, now: AT })('84')?.verb };
  };
  const working = [...run('84', 'fix the cli'), said];
  const says = (events: readonly Stamped[], line: string, not: string, from = emptyTree()): void => {
    const { row, card } = drawn(events, from);
    expect(row).toContain(line);
    expect(row).not.toContain(not);
    expect(card).toBe(`worker · ${line}`);
  };

  it.each([
    ['a model that loads', `${LOADS} · 10 s so far`, waitFor.vendor('qwen3')],
    ['a vendor that does not answer', 'vendor: waiting for m', waitFor.vendor('m')],
    ['a slot', 'waits for a slot', waitFor.capacity()],
    ['a check', 'waits for its check', waitFor.evidence('queue/84')],
  ])('draws what it waits on, not the last words: %s', (_, line, wait) => {
    says([...working, waits(line, wait)], line, WORDS);
  });

  it('draws the last words again once the worker goes on, and never lost them to an alert that opens no wait', () => {
    const open = [...working, waits(LOADS, waitFor.vendor('qwen3'))];
    says([...open, ev({ type: 'worker.thinking', taskId: '84', workerId: 'w84', subject: '', ended: false, tokens: 0 })], WORDS, LOADS);
    says([...working, waits(LOADS)], WORDS, LOADS);
  });

  it('moves the time with the row, and ends the wait where the row says something else', () => {
    const open = [...working, waits(`${LOADS} · 10 s so far`, waitFor.vendor('qwen3'))];
    const row = (lastAction: string): Stamped => ev({ type: 'task.row', taskId: '84', row: { ...boardRow(83, 'running'), id: '84', lastAction } });
    says([...open, row(`${LOADS} · 3 min so far`)], `${LOADS} · 3 min so far`, WORDS);
    says([...open, row('Bash')], WORDS, LOADS);
  });

  // A client that opens reads the board first and then the alerts kept from before it.
  it('opens no wait from an alert older than what the row says now, and keeps the one the row still says', () => {
    const at = (lastAction: string) => restoreTree([{ ...boardRow(83, 'running'), id: '84', lastAction, updatedAt: AT + MINUTE }]);
    const kept = [said, waits(`${LOADS} · 10 s so far`, waitFor.vendor('qwen3'))];
    says(kept, WORDS, LOADS, at('Bash'));
    says(kept, `${LOADS} · 10 s so far`, WORDS, at(`${LOADS} · 3 min so far`));
  });
});

/** One repo's crew, every kind the board draws and every kind it leaves off. */
const CREW: readonly Stamped[] = [
  ...run('84', 'Add valtio as the state management layer'),
  ...run('81', 'build a next.js app and drive it in the browser'),
  ...run('83', 'build a react app with vite'),
  ev({ type: 'task.done', taskId: '83', summary: 'the app runs; checks green', confidence: 1, workerId: 'w83' }),
  ...run('77', 'a vite app that says hello'),
  ev({ type: 'task.failed', taskId: '77', message: 'the page never said hello' }),
  ...run('60', 'rename the store'),
  ev({ type: 'task.paused', taskId: '60', why: 'by you', lift: '/resume 60' }),
  created('50', 'write the readme'),
  // Merged work stays in Done today; stopped work, removed rows and a finished review stay off.
  ...run('40', 'merged work'),
  ev({ type: 'task.done', taskId: '40', summary: 'ok', confidence: 1, workerId: 'w40' }),
  ev({ type: 'task.merged', taskId: '40', branch: 'b40', files: [] }),
  ...run('41', 'stopped work'),
  ev({ type: 'task.failed', taskId: '41', message: `${KILLED_BY_YOU}: stopped` }),
  ...run('42', 'removed work'),
  ev({ type: 'task.failed', taskId: '42', message: 'broke' }),
  ev({ type: 'task.dismissed', taskId: '42' }),
  created('43', 'review #83', 'review'),
  started('43'),
  ev({ type: 'task.done', taskId: '43', summary: 'nothing blocking', confidence: 1, workerId: 'w43' }),
];

const QUESTION = 'Open http://localhost:3000 in your Chrome and drive the flow?';

const pr = (o: Partial<PrWire> & Pick<PrWire, 'number' | 'state'>): PrWire => ({ workId: '84', url: `https://github.com/o/r/pull/${String(o.number)}`, base: 'main', branch: `feat/${String(o.number)}`, fixing: '', ...o });

const frameOf = (o: { readonly prs?: readonly PrWire[] } = {}): FrameInput => {
  const f = frameInput();
  const tree = CREW.reduce(reduceTree, emptyTree());
  return {
    ...f,
    live: { ...f.live, tree, waiting: new Set(['81']), now: AT + 13 * MINUTE },
    question: { questionId: 'q1', taskId: '81', text: QUESTION, options: ['my Chrome', 'no'] },
    extra: { ...f.extra, prs: o.prs ?? [] },
  };
};

const keys = (f: FrameInput): readonly string[] => boardOf(f, { focused: false }).rows.map((r) => `${r.section}:${r.key}`);

const expectResolvedFacts = (row: BoardRow | undefined): void => {
  const presented = row?.read?.({ width: 65, id: 5, word: 8, selected: true });
  expect(presented?.change?.added).toBe(250);
  expect(presented?.review?.blocking).toBe(1);
  expect(presented?.plan?.done).toBe(3);
};

const expectDeferredDetails = (readers: readonly MockInstance[]): void => {
  for (const reader of readers) expect(reader.mock.calls.length).toBe(0);
};

const alternateCachedRows = (f: FrameInput, tree: FrameInput['live']['tree'], board: ReturnType<typeof boardOf>, probes: {
  readonly built: MockInstance<typeof inspector.inspectorHead>;
  readonly ranked: MockInstance<typeof columns.columnOf>;
  readonly offscreen: MockInstance;
  readonly body: MockInstance<typeof liveFacts.stageOf>;
  readonly offered: MockInstance<typeof offers.offerRow>;
}): void => {
  const { built, ranked, offscreen, body, offered } = probes, rect = SCALE_RECT;
  let currentTree = tree, currentBoard = board;
  const warmed = boardPane(currentBoard, rect);
  const shown = (warmed.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []);
  for (let revision = 0; revision < 64; revision += 1) {
    const pos = revision % 2, taskId = String(pos + 1), name = `alternate ${String(revision)}`;
    const before = currentBoard.rows[pos], untouched = currentBoard.rows[1 - pos];
    const oldTitle = before?.title;
    const nextTree = reduceTree(currentTree, ev({ type: 'task.renamed', taskId, name }));
    expect(nextTree.tasks[String(2 - pos)]).toBe(currentTree.tasks[String(2 - pos)]);
    expect(nextTree.order).toBe(currentTree.order);
    const sourceTree = Proxy.revocable(nextTree, {}), sourceWatched = Proxy.revocable(f.watched, {});
    const source = Proxy.revocable({ ...f, live: { ...f.live, tree: sourceTree.proxy }, watched: sourceWatched.proxy }, {});
    built.mockClear();
    ranked.mockClear();
    body.mockClear();
    offered.mockClear();
    currentBoard = boardOf(source.proxy, { focused: true });
    source.revoke(); sourceTree.revoke(); sourceWatched.revoke();
    expect(built).not.toHaveBeenCalled();
    expectDeferredDetails([body, offered]);
    expect(ranked).toHaveBeenCalledTimes(1);
    expect(currentBoard.rows[1 - pos]).toBe(untouched);
    const pane = boardPane(currentBoard, rect);
    expect(built).toHaveBeenCalledTimes(1);
    expect(body).toHaveBeenCalledTimes(1);
    expect(offered).toHaveBeenCalledTimes(1);
    for (const call of [body.mock.calls[0], offered.mock.calls[0]]) {
      const snapshot = call?.[0].tasks[taskId];
      expect(snapshot).not.toBe(nextTree.tasks[taskId]);
      expect(snapshot).not.toHaveProperty('report');
      expect(snapshot).not.toHaveProperty('workers');
    }
    expect((pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : [])).toEqual(shown);
    expect(pane.lines.slice(0, pane.lines.length).map((cells) => cells.map((cell) => cell.text).join('')).join('\n')).toContain(name);
    expect(offscreen).not.toHaveBeenCalled();
    expect(before?.read?.({ width: 65, id: 5, word: 8, selected: true }).title).toBe(oldTitle);
    expect(currentBoard.rows[1]?.facts).toContainEqual({ label: 'Changes', value: '+250 −43 in 7 files' });
    currentTree = nextTree;
  }
};

// `○` is what has not started: a row that works never wears it, and one with a step done says how far it is.
it.each([[0, 4, '●'], [1, 4, '◔'], [2, 4, '◑'], [3, 4, '◕'], [0, 0, '●']] as const)('draws a working row with plan progress %i/%i as %s, in the working ink', (done, total, glyph) => {
  const base = frameInput();
  const wire = { ...boardRow(0, 'running'), plan: { done, total } };
  const f = { ...base, live: { ...base.live, tree: restoreTree([wire]), alive: false } };
  expect(boardOf(f, { focused: true }).rows[0]?.mark).toEqual({ ink: markOf('working').ink, text: glyph, paint: { bold: true } });
  // Plain text has one mark for all of them, never the one of what has not started nor a `?`.
  expect(asciiTwin(glyph)).toBe(asciiTwin(markOf('working').text));
});

it.each([2_000, 20_000])('keeps compact inputs and builds only the viewport, two selections and one changed task at %i rows', (count) => {
  const wire = scaleRows(count, (i) => i === 1 ? BOARD_FACTS : {});
  const f = scaleFrame(wire), rect = SCALE_RECT;
  const built = vi.spyOn(inspector, 'inspectorHead');
  const widths = vi.spyOn(paintModel, 'widthOf');
  const ranked = vi.spyOn(columns, 'columnOf');
  const body = vi.spyOn(liveFacts, 'stageOf');
  const offered = vi.spyOn(offers, 'offerRow');
  try {
    const initial = { ...boardOf(f, { focused: true }), tab: 'board' as const };
    expectDeferredDetails([body, offered]);
    const first = boardPane(initial, rect);
    const shown = (first.hits ?? []).flatMap((h) => h?.kind === 'board' ? [h.key] : []);
    expect(shown).toContain('2');
    expect(built).toHaveBeenCalledTimes(shown.length);
    expect(new Set(body.mock.calls.map(([, taskId]) => taskId))).toEqual(new Set(shown));
    expect(new Set(offered.mock.calls.map(([, taskId]) => taskId))).toEqual(new Set(shown));
    expect(widths.mock.calls.some(([text]) => text.startsWith('task '))).toBe(true);
    expect(boardOf(f, { focused: true }).rows[1]).toMatchObject(BOARD_FACTS);
    expect(boardTabs(boardOf(f, { focused: true }), rect.w).cells.map((cell) => cell.text).join('')).toBe('Board   Changes   Review   Checks');
    const far = boardOf(f, { focused: true }).rows.at(-1);
    if (far === undefined) throw new Error('missing offscreen row');
    const offscreen = vi.fn();
    for (const field of ['measure', 'kind', 'section', 'loud'] as const) {
      const value = far[field];
      Object.defineProperty(far, field, { get: () => { offscreen(field); return value; } });
    }
    built.mockClear();
    for (const tab of ['changes', 'review', 'checks'] as const) boardPane({ ...initial, tab }, rect);
    expect(boardPane(initial, rect)).toBe(first);
    expect(built).not.toHaveBeenCalled();
    // The wheel moves the one list; only the rows it brings into view are built.
    const wheeled = boardPane({ ...initial, top: 20 }, rect);
    const wheelShown = (wheeled.hits ?? []).flatMap((h) => h?.kind === 'board' ? [h.key] : []);
    expect(wheelShown[0]).not.toBe(shown[0]);
    expect(built).toHaveBeenCalledTimes(wheelShown.filter((key) => !shown.includes(key)).length);
    built.mockClear();
    const down = { ...f, ui: { ...f.ui, boardAt: '2' } };
    const selected = boardPane(boardOf(down, { focused: true }), rect);
    expect(boardTabs(boardOf(down, { focused: true }), rect.w).cells.map((cell) => cell.text).join('')).toBe('Board   Changes +212 −40   Review 3   Checks');
    expect(built).toHaveBeenCalledTimes(2);
    // Observe all rendered row and detail text, including clocks, ids, heads, body and chips, not only titles.
    const rowText = new Set(selected.lines.slice(0, selected.lines.length).flatMap((cells, i) =>
      selected.hits?.[i]?.kind === 'board' || cells.some((c) => c.surface === 'inspect')
        ? cells.map((c) => c.text.trim()).filter((text) => text.length > 1)
        : []));
    expect(widths.mock.calls.filter(([text]) => rowText.has(text.trim())).length).toBeGreaterThan(0);
    built.mockClear();
    widths.mockClear();
    boardPane(boardOf({ ...down, look: { ...down.look }, live: { ...down.live, now: 30_100 } }, { focused: true }), rect);
    expect(built).not.toHaveBeenCalled();
    expect(widths.mock.calls.filter(([text]) => text.startsWith('task '))).toEqual([]);
    expect(widths.mock.calls.filter(([text]) => rowText.has(text.trim()))).toEqual([]);
    const row = wire[1];
    if (row === undefined) throw new Error('missing task 2');
    const tree = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: row.id, row: { ...row, name: 'changed name', lastAction: 'reading src/new.ts', change: { added: 250, removed: 43, files: 7 }, plan: { done: 3, total: 4 } } }));
    expect(tree.tasks['1']).toBe(f.live.tree.tasks['1']);
    expect(tree.workers).toBe(f.live.tree.workers);
    ranked.mockClear();
    const changedBoard = boardOf({ ...down, live: { ...down.live, tree } }, { focused: true });
    const changed = boardPane(changedBoard, rect);
    expect(changedBoard.rows[1]).toMatchObject({
      change: { added: 250, removed: 43, files: 7 },
      plan: { done: 3, total: 4 },
    });
    expect(boardTabs(changedBoard, rect.w).cells.map((cell) => cell.text).join('')).toBe('Board   Changes +250 −43   Review 3   Checks');
    expect(ranked).toHaveBeenCalledTimes(1);
    expect(built).toHaveBeenCalledTimes(1);
    expect(offscreen).not.toHaveBeenCalled();
    const painted = changed.lines.slice(0, changed.lines.length).map((l) => l.map((c) => c.text).join('')).join('\n');
    expect(painted).toContain('changed name');
    expect(painted).toContain('writing src/index.ts');
    ranked.mockClear();
    const batch = [
      ev({ type: 'task.renamed', taskId: '1', name: 'batch first' }),
      ev({ type: 'task.renamed', taskId: '2', name: 'batch second' }),
      ev({ type: 'task.renamed', taskId: '1', name: 'batch latest' }),
    ].reduce(reduceTree, tree);
    const batched = boardOf({ ...down, live: { ...down.live, tree: batch } }, { focused: true });
    expect(ranked).toHaveBeenCalledTimes(2);
    expect(batched.rows[0]?.title).toContain('batch latest');
    expect(batched.rows[1]?.title).toContain('batch second');
    expectResolvedFacts(changedBoard.rows[1]);
    alternateCachedRows(down, batch, batched, { built, ranked, offscreen, body, offered });
  } finally { built.mockRestore(); widths.mockRestore(); ranked.mockRestore(); body.mockRestore(); offered.mockRestore(); }
});

it('breathes a cached landing glyph, holds the working mark and minute clocks still, and rejects unusable widths', () => {
  const base = frameOf();
  const landing = base.live.tree.tasks['83'];
  if (landing === undefined) throw new Error('missing done task');
  const tree = { ...base.live.tree, tasks: { ...base.live.tree.tasks, '83': { ...landing, inQueue: AT } } };
  const f: FrameInput = { ...base, ui: { ...base.ui, boardAt: '84' }, live: { ...base.live, tree, now: AT + SECOND, alive: true } };
  const b = boardOf(f, { focused: true });
  expect(b.rows.find((r) => r.key === '83')?.section).toBe('landing');
  const pane = boardPane(b, { x: 0, y: 0, w: 70, h: 50 });
  const plan = pane.lines.slice(0, pane.lines.length).map((cells) => ({ line: paintRow(paintModelRow('base', cells), f.look), hit: null }));
  const grid = compose(plan, { cols: 70, rows: 50, ground: '' });
  const marks = grid.cells.filter((cell) => cell.live?.moving.kind === 'breath');
  const clocks = grid.cells.filter((cell) => cell.live?.moving.kind === 'clock');
  expect(marks.map((cell) => cell.ch)).toEqual(['↑']);
  const working = pane.lines.slice(0, pane.lines.length).flat().filter((cell) => cell.text === '●' && cell.ink === 'busy');
  expect(working.length).toBeGreaterThan(0);
  expect(working.filter((cell) => cell.live !== undefined)).toEqual([]);
  expect(clocks).toEqual([]);
  expect(marks.some((cell) => movedCell(cell, f.live.now + 700).dim !== cell.dim)).toBe(true);
  // A cached glyph must move from every clock phase, including the middle of its dim and bright rests.
  for (let phase = 0; phase < 2_000; phase += 50) {
    const from = f.live.now + phase;
    expect(marks.every((cell) => [100, 300, 500, 700, 900].some((step) =>
      movedCell(cell, from + step).dim !== movedCell(cell, from).dim)), `glyphs stalled at phase ${String(phase)}`).toBe(true);
  }
  expect(b.rows.find((r) => r.key === '83')?.time?.text).toBe('0m');
  expect(b.rows.find((r) => r.key === '84')?.time?.text).toBe('0m');
  const view = b.rows.find((r) => r.key === '84');
  expect(() => view?.read?.({ width: -1, id: 2, word: 5, selected: true })).toThrow('board row widths');
});

it.each([2_000, 20_000])('keeps marks and filtered navigation inside presentation caches at %i rows', (count) => {
  const wire = scaleRows(count, (i) => ({ name: i === 0 || i === count - 1 ? 'needle' : 'ordinary' }));
  const f = scaleFrame(wire), rect = SCALE_RECT;
  const built = vi.spyOn(inspector, 'inspectorHead');
  try {
    const initial = boardOf(f, { focused: true });
    const pane = boardPane(initial, rect);
    expect(built).toHaveBeenCalledTimes(pane.hits?.filter((hit) => hit?.kind === 'board').length ?? 0);
    built.mockClear();
    const marked = { ...f, ui: { ...f.ui, cockpit: { ...f.ui.cockpit, boardView: { marked: ['1'] } } } };
    const markedBoard = boardOf(marked, { focused: true });
    expect(markedBoard.rows).toBe(initial.rows);
    const markedPane = boardPane(markedBoard, rect);
    expect(markedPane.lines.slice(0, markedPane.lines.length).flat().some((cell) => cell.text === '■')).toBe(true);
    const before = new Set((pane.hits ?? []).flatMap((hit) => hit?.kind === 'board' ? [hit.key] : []));
    const added = (markedPane.hits ?? []).filter((hit) => hit?.kind === 'board' && !before.has(hit.key));
    expect(built).toHaveBeenCalledTimes(added.length);
    built.mockClear();
    const narrowed = { ...f, ui: { ...f.ui, cockpit: { ...f.ui.cockpit, boardView: { query: 'needle' } } } };
    const filtered = boardOf(narrowed, { focused: true });
    expect(filtered.rows.map((r) => r.key)).toEqual(['1', String(count)]);
    expect(built).not.toHaveBeenCalled();
    expect(boardOf(narrowed, { focused: true }).rows).toBe(filtered.rows);
    boardPane(filtered, rect);
    expect(built.mock.calls.length).toBeLessThanOrEqual(2);
    built.mockClear();
    const down = { ...narrowed, ui: { ...narrowed.ui, boardAt: String(count) } };
    boardPane(boardOf(down, { focused: true }), rect);
    expect(built).toHaveBeenCalledTimes(2);
    built.mockClear();
    boardPane(boardOf({ ...down, live: { ...down.live, now: 30_100 } }, { focused: true }), rect);
    expect(built).not.toHaveBeenCalled();
    const last = wire.at(-1);
    if (last === undefined) throw new Error('missing final task');
    const tree = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: last.id, row: { ...last, name: 'ordinary now' } }));
    const changed = boardOf({ ...down, live: { ...down.live, tree } }, { focused: true });
    expect(changed.rows.map((r) => r.key)).toEqual(['1']);
    boardPane(changed, rect);
    expect(built.mock.calls.length).toBeLessThanOrEqual(1);
  } finally { built.mockRestore(); }
});

it('refreshes cached clock widths, quiet words, streamed speech and motion settings', () => {
  const base = frameOf();
  const task = base.live.tree.tasks['83'];
  if (task === undefined) throw new Error('missing landing task');
  const tree = { ...base.live.tree, tasks: { ...base.live.tree.tasks, '83': { ...task, inQueue: AT } } };
  const f: FrameInput = { ...base, live: { ...base.live, tree, now: AT + 10 * MINUTE - SECOND, alive: true } };
  const view = { width: 70, id: 2, word: 8, selected: true };
  const read = (input: FrameInput, key: string) => {
    const row = boardOf(input, { focused: true }).rows.find((r) => r.key === key);
    if (row?.read === undefined) throw new Error(`missing cached task ${key}`);
    return row.read(view);
  };
  const landing = read(f, '83');
  expect(landing.time?.text).toBe('9m');
  expect(read({ ...f, live: { ...f.live, now: f.live.now + 100 } }, '83')).toBe(landing);
  const wider = read({ ...f, live: { ...f.live, now: f.live.now + SECOND } }, '83');
  expect(wider.time?.text).toBe('10m');
  expect(wider.head.map((c) => c.text).join('')).toContain('10m');
  const hour = read({ ...f, live: { ...f.live, now: AT + 64 * MINUTE + SECOND } }, '83');
  expect(hour.time?.text).toBe('1h 4m');
  expect(hour.head.map((c) => c.text).join('')).toContain('1h 4m');
  const talking = { ...f, live: { ...f.live, now: AT + MINUTE } };
  expect(read(talking, '84').time?.text).toBe('1m');
  const quiet = { ...talking, live: { ...talking.live, now: AT + MINUTE + SECOND } };
  expect(read(quiet, '84').word.text).toBe('writing');
  const speech: FrameInput = { ...quiet, watched: { ...quiet.watched, calls: { ...quiet.watched.calls, '84': [{ at: quiet.live.now, verb: '', subject: 'reading renewed output', fact: { kind: 'none' }, ink: 't4' }] } } };
  const renewed = read(speech, '84');
  expect(renewed.time?.text).toBe('1m');
  expect(renewed.body).toBe('reading renewed output');
  const still: FrameInput = { ...speech, live: { ...speech.live, alive: false } };
  const stopped = read(still, '84');
  expect(stopped.mark).toEqual({ ...markOf('working'), paint: { bold: true } });
  expect(stopped.time?.live).toBeUndefined();
  expect(stopped.head.every((c) => c.live === undefined)).toBe(true);
  expect(read({ ...still, ui: { ...still.ui, marks: 'symbols' } }, '84').mark).toEqual(stopped.mark);
});

it('keeps check news on cheap row entries and refreshes the selected row’s tabs when it changes', () => {
  const base = frameOf({ prs: [pr({ number: 12, state: 'open' })] });
  const title = (f: FrameInput, at = '84') => boardTabs(boardOf({ ...f, ui: { ...f.ui, boardAt: at } }, { focused: true }), 70).cells.map((cell) => cell.text).join('');
  const advance = (f: FrameInput, e: Stamped): FrameInput => ({
    ...f, watched: reduceWatched(f.watched, e), live: { ...f.live, tree: reduceTree(f.live.tree, e) },
  });
  expect(title(base)).toBe('Board   Changes   Review   Checks');
  const checking = advance(base, ev({ type: 'task.verifying', taskId: '84', checks: ['test'] }));
  expect(title(checking)).toBe('Board   Changes   Review   Checks ●');
  const green = advance(checking, ev({ type: 'task.progress', taskId: '84', check: 'test', ok: true, ms: 10, runs: 1 }));
  expect(green.watched.checked?.['84']).toBeUndefined();
  const verified = advance(green, ev({ type: 'task.verified', taskId: '84', passed: true, checks: [{ name: 'test', ok: true, rule: '', evidence: 'passed' }] }));
  const done = advance(verified, ev({ type: 'task.done', taskId: '84', summary: 'checks green', confidence: 1, workerId: 'w84' }));
  expect(done.watched.verification?.['84']?.verdict?.passed).toBe(true);
  expect(title(done)).toBe('Board   Changes   Review   Checks ✓');
  expect(title(done, '#12')).toBe('Board   Changes   Review   Checks ✓');
  const none = advance(checking, ev({ type: 'task.verified', taskId: '84', passed: true, ungated: true, checks: [{ name: 'checks', ok: true, rule: '', evidence: 'ungated — no checks ran' }] }));
  const landed = advance(none, ev({ type: 'task.done', taskId: '84', summary: 'no checks here', confidence: 1, workerId: 'w84' }));
  expect(title(landed)).toBe('Board   Changes   Review   Checks ○');

  // Attach history can supply the verdict after the task row is already cached.
  const awaiting = { ...done, watched: base.watched };
  expect(title(awaiting)).toBe('Board   Changes   Review   Checks');
  expect(title(awaiting, '#12')).toBe('Board   Changes   Review   Checks');
  expect(boardOf(awaiting, { focused: true }).rows.find((row) => row.key === '84')?.read?.({ width: 65, id: 5, word: 8, selected: true }).check).toBeUndefined();
  const replayed = advance(awaiting, ev({ type: 'task.verified', taskId: '84', passed: true, checks: [{ name: 'test', ok: true, rule: '', evidence: 'passed' }] }));
  expect(replayed.live.tree).toBe(awaiting.live.tree);
  expect(title(replayed)).toBe('Board   Changes   Review   Checks ✓');
  expect(title(replayed, '#12')).toBe('Board   Changes   Review   Checks ✓');
  expect(boardOf(replayed, { focused: true }).rows.find((row) => row.key === '84')?.read?.({ width: 65, id: 5, word: 8, selected: true }).check).toBe('passed');

  const red = advance(done, ev({ type: 'task.progress', taskId: '84', check: 'test', ok: false, ms: 10, runs: 2 }));
  expect(title(red)).toBe('Board   Changes   Review   Checks ✗');
  // A finished task runs its checks again only after a start.
  const retry = advance(advance(red, started('84')), ev({ type: 'task.verifying', taskId: '84', checks: ['test'] }));
  expect(title(retry)).toBe('Board   Changes   Review   Checks ●');
  const refused = advance(retry, ev({ type: 'task.verified', taskId: '84', passed: false, checks: [{ name: 'test', ok: false, rule: '', evidence: 'broken' }] }));
  expect(title(refused)).toBe('Board   Changes   Review   Checks ✗');
  // Red once and green again on the quick checks, then returned by the verdict: the older green is not the last word.
  const again = advance(red, ev({ type: 'task.progress', taskId: '84', check: 'test', ok: true, ms: 10, runs: 3 }));
  expect(title(again)).toBe('Board   Changes   Review   Checks ✓');
  const once = advance(again, ev({ type: 'task.verified', taskId: '84', passed: false, checks: [{ name: 'committed', ok: false, rule: '', evidence: 'uncommitted: ?? c.txt', once: true }] }));
  expect([title(once), title(advance(once, started('84')))]).toEqual(['Board   Changes   Review   Checks ✗', 'Board   Changes   Review   Checks ✗']);
  const renewed = advance(advance(refused, started('84')), ev({ type: 'task.progress', taskId: '84', check: 'test', ok: true, ms: 10, runs: 3 }));
  expect(title(renewed)).toBe('Board   Changes   Review   Checks ✓');
});

// A merge runs the checks again on the merged tree, so its result is newer than the one the branch passed on.
it('shows the merge a check held back over the branch’s own pass, until a later run or a landing', () => {
  const base = frameOf();
  const advance = (f: FrameInput, e: Stamped): FrameInput => ({ ...f, watched: reduceWatched(f.watched, e), live: { ...f.live, tree: reduceTree(f.live.tree, e) } });
  const passed = (): Stamped => ev({ type: 'task.verified', taskId: '84', passed: true, checks: [{ name: 'test', ok: true, rule: '', evidence: 'ℹ pass 2\nℹ fail 0' }] });
  const held = (): Stamped => ev({ type: 'merge.red', taskId: '84', into: 'main', checks: ['test'] });
  const boardAt = (f: FrameInput) => boardOf({ ...f, ui: { ...f.ui, boardAt: '84' } }, { focused: true });
  const rowOf = (f: FrameInput): BoardRow => {
    const found = boardAt(f).rows.find((r) => r.key === '84');
    if (found === undefined) throw new Error('no row 84');
    return found;
  };
  const drawn = (f: FrameInput, w: number, tab: 'board' | 'checks' = 'board'): string => {
    const { lines } = boardPane({ ...boardAt(f), subject: rowOf(f), tab, task: '84', verification: f.watched.verification?.['84'] }, { x: 0, y: 0, w, h: 40 });
    return lines.slice(0, lines.length).map((line) => line.map((cell) => cell.text).join('')).join(' ').replace(/\s+/gu, ' ');
  };
  const done = [passed(), ev({ type: 'task.done', taskId: '84', summary: 'it works', confidence: 1, workerId: 'w84' })].reduce(advance, base);
  expect([rowOf(done).word.text, rowOf(done).mark.text, rowOf(done).check, rowOf(done).body]).toEqual(['ready', '✓', 'passed', 'it works\nchecks  ✓ test 2 passed']);
  const red = [held(), held(), held()].reduce(advance, done);
  expect([rowOf(red).word.text, rowOf(red).mark.text, rowOf(red).check, rowOf(red).body]).toEqual(['merge red', '✗', 'failed', 'it works\nchecks  ✗ test red on the merge into main\non its branch  ✓ test 2 passed']);
  for (const w of [70, 42, 30]) {
    expect(drawn(red, w)).toContain('checks ✗ test red on the merge into main on its branch ✓ test 2 passed');
    expect(drawn(red, w)).toContain('m merge again');
    expect(drawn(done, w)).not.toContain('merge again');
    expect(drawn(red, w, 'checks')).toContain('test red on the merge into main · passed on its branch');
  }
  // A row in review, or in the merge queue again, says what it is doing now.
  const task = red.live.tree.tasks['84'];
  if (task === undefined) throw new Error('no task 84');
  const now = (patch: Partial<typeof task>): FrameInput => ({ ...red, live: { ...red.live, tree: { ...red.live.tree, tasks: { ...red.live.tree.tasks, '84': { ...task, ...patch } } } } });
  const [reviewing, queued] = [now({ stage: 'review' }), now({ inQueue: AT })];
  expect([rowOf(reviewing).kind, rowOf(queued).kind]).toEqual(['working', 'landing']);
  for (const busy of [reviewing, queued]) {
    expect(rowOf(busy).word.text).not.toBe('merge red');
    expect(rowOf(busy).mark.text).not.toBe('✗');
  }
  for (const over of [passed(), ev({ type: 'task.merged', taskId: '84', branch: 'fix/x', files: [], auto: false })]) {
    expect(rowOf(advance(red, over)).body).toBe('it works\nchecks  ✓ test 2 passed');
  }
});

// F-e15 ledger — E15/R11/S4, f0d48d7c0 (2026-09-13), original "render-100".
// "E15 render-100 keeps every fixture id, bounded rows and task hit ownership"
// keeps all 100 original ids, all five events per task and the 120-column /
// 300-row bounds. E15's median-of-five <=1 ms/event gate remains executable
// in E15 until an attributable E171 phase has equivalent host evidence.
// No timing assertion or operation-count substitute is introduced here.
it('E15 render-100 keeps every fixture id, bounded rows and task hit ownership', () => {
  const events: Stamped[] = Array.from({ length: 100 }, (_, i) => {
    const taskId = String(i + 1), workerId = `scripted-${taskId}`;
    const actions = [
      { type: 'task.created' as const, taskId, brief: `task ${taskId}: add a test for module ${taskId}`, compiled: null },
      { type: 'task.started' as const, taskId, workerId, adapter: 'scripted', cwd: '/w', rulesHash: 'abcdef0', cardHash: '1234567', reason: '', light: false },
      { type: 'worker.tool' as const, taskId, workerId, id: '', name: 'Read', input: {}, parent: null },
      { type: 'worker.text' as const, taskId, workerId, text: `reading module ${taskId}` },
      { type: 'worker.usage' as const, taskId, workerId, usage: { input: 900, output: 100, cacheRead: 0, cacheWrite: 0 }, contextTokens: 1000 * (i + 1), costUsd: 0.01, model: null },
    ];
    return actions.map((action) => ({ ...action, seq: 0, at: i, repo: '' }));
  }).flat();
  const tree = events.reduce(reduceTree, emptyTree());
  const live = liveTasks({ tree, waiting: new Set(), stopping: new Set(), now: 100, selected: null, repo: 'p-map', adapters: ['raw-openai', 'raw-ollama'] });
  const rows = tasksScreen(foldGroups({ ...live, width: 120 }, Number.POSITIVE_INFINITY)).rows;
  const owned = rows.flatMap((row) => row.hit?.kind === 'task' ? [row.hit.id] : []);
  expect(new Set(owned)).toEqual(new Set(Array.from({ length: 100 }, (_, i) => String(i + 1))));
  for (let id = 1; id <= 100; id += 1) {
    const drawn = rows.filter((row) => row.hit?.kind === 'task' && row.hit.id === String(id)).map(textOf).join('\n');
    expect(drawn).toMatch(new RegExp(`#${String(id)}(?:\\s|$)`, 'u'));
    expect(drawn).toMatch(new RegExp(`reading module ${String(id)}(?:\\s|$)`, 'u'));
  }
  expect(rows.length).toBeLessThanOrEqual(300);
  expect(rows.every((row) => textOf(row).length <= 120)).toBe(true);
});

// The board never says "nothing running" while a goal is planned, nor "nothing needs you" while its plan card waits.
it('stands a goal being planned under running, and a card no task carries under needs you — both open in the chat', () => {
  const f = frameOf();
  const plan: Question = { questionId: 'qp', text: 'plan for "build a url shortener"\n1. lay down the skeleton', options: ['Yes', 'No'], kind: 'plan' };
  const ofTask: Question = { questionId: 'q81', taskId: '81', text: QUESTION, options: ['my Chrome', 'no'] };
  const goals = { g7: { goalId: 'g7', line: 'build a url shortener', since: AT, step: 'writing the plan', at: AT } };
  const g: FrameInput = { ...f, watched: { ...f.watched, goals }, conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions: [plan, ofTask] } } };
  const b = boardOf(g, { focused: false });
  const extra = b.rows.filter((r) => r.kind === 'card' || r.kind === 'planning');
    expect(extra.map((r) => `${r.section}:${r.key}:${r.id}:${r.word.text}`)).toEqual(['needs you:qp:plan:asks you', 'running:g7:g7:drafting']);
  expect(extra.map((r) => r.opens)).toEqual(['', '']);
  expect(extra.find((r) => r.kind === 'planning')?.body).toBe('writing the plan');
  // The task's own card rides the task's row, never a second one.
  expect(needsYou(b)).toBe(needsYou(boardOf(f, { focused: false })) + 1);
  // A plan's open card owns its choices; the board keeps them only while that card is put away.
  const shown = { ...g, question: plan };
  expect(boardOf(shown, { focused: false }).rows.find((r) => r.key === plan.questionId)?.answers).toEqual([]);
  const hidden = { ...shown, ui: { ...shown.ui, cardHidden: plan.questionId } };
  expect(boardOf(hidden, { focused: false }).rows.find((r) => r.key === plan.questionId)?.answers).toEqual(plan.options);
  expect(boardOf(shown, { focused: false }).rows.find((r) => r.key === plan.questionId)?.answers).toEqual([]);
});

it('counts every open card no row carries under needs you: a command of the chat’s, and a task’s the board does not hold', () => {
  const f = frameOf();
  const site: Question = { questionId: 'qs', callId: 'c1', text: 'A command the chat runs wants to reach example.org:443. Allow it?\nThe command: “cat”', options: ['y', 'n'] };
  const unheld: Question = { questionId: 'q900', taskId: '900', text: 'Keep the draft?', options: ['y', 'n'] };
  const g: FrameInput = { ...f, question: site, conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions: [site, unheld] } } };
  const cards = (at: FrameInput) => boardOf(at, { focused: false }).rows.filter((r) => r.kind === 'card').map((r) => [r.section, r.id, r.title, r.word.text, r.answers]);
  expect(cards(g)).toEqual([
    ['needs you', 'chat', 'A command the chat runs wants to reach example.org:443. Allow it?', 'asks you', []],
    ['needs you', '#900', 'Keep the draft?', 'asks you', []],
  ]);
  expect(needsYou(boardOf(g, { focused: false }))).toBe(needsYou(boardOf(f, { focused: false })) + 2);
  // Its row shows its first line alone, so no answer is taken there, put away or not.
  expect(cards({ ...g, ui: { ...g.ui, cardHidden: site.questionId } })[0]?.at(-1)).toEqual([]);
  // Where the board is folded, the count rides its rail.
  const folded = (at: FrameInput, columns: number): number | undefined => cockpitFrom({ ...at, size: { ...at.size, columns }, ui: { ...at.ui, diffPin: 'auto', cockpit: { ...at.ui.cockpit, front: true } } }).boardNeedsYou;
  for (const columns of [120, 80, 50]) expect([columns, folded(g, columns)]).toEqual([columns, (folded(f, columns) ?? NaN) + 2]);
});

// The sixth walk, 2026-11-29: the chat said "add a search command and an export command" and the board's rows for that
// goal "add a search command (find links by…", read off the raw ask. Both say the one title.
it('says a goal’s planning row and its plan card by the title the chat says, the card keeping its shape', () => {
  const ask = 'add a search command (find links by text in the title or url) and an export command (write all links as JSON or CSV)';
  const base = frameInput();
  const card: Question = { questionId: 'q-g1', goalId: 'g1', kind: 'plan', text: `plan for "${ask}" — 2 tasks, 1 can start now`, options: ['Yes', 'No'] };
  const screen = { ...base.conversation.screen, names: { g1: ask }, questions: [card] };
  const f: FrameInput = { ...base, watched: reduceWatched(base.watched, ev({ type: 'goal.planning', goalId: 'g1', line: ask, step: '' })), conversation: { ...base.conversation, screen } };
  const titles = boardOf(f, { focused: false }).rows.filter((r) => r.kind === 'card' || r.kind === 'planning').map((r) => [r.kind, r.title]);
  expect(titles).toEqual([['card', 'add a search command and an export command… — 2 tasks, 1 can start now'], ['planning', 'add a search command and an export command…']]);
});

it('keeps a checking goal’s own words after approval and when its checking event is replayed alone', () => {
  const f = frameInput();
  const planning = ev({ type: 'goal.planning', goalId: 'g7', line: 'Build the retry board', step: 'writing the plan' });
  const approved = ev({ type: 'goal.approved', goalId: 'g7', taskIds: ['1'] });
  const checking = ev({ type: 'goal.checking', goalId: 'g7', line: 'Build the retry board', branch: 'goal/retry-board' });
  const watched = [planning, approved].reduce(reduceWatched, f.watched);
  expect(watched.goals?.['g7']).toBeUndefined();
  for (const previous of [watched, f.watched]) {
    const input = { ...f, ui: { ...f.ui, boardAt: 'g7' }, watched: reduceWatched(previous, checking) };
    const b = boardOf(input, { focused: true });
    expect(b.rows.find((r) => r.key === 'g7')?.title).toBe('Build the retry board');
    const pane = boardPane(b, SCALE_RECT);
    expect(pane.lines.slice(0, pane.lines.length).map((cells) => cells.map((cell) => cell.text).join('')).join('\n')).toContain('Build the retry board');
    expect(litRow(b)?.body).toBe('checking its own branch');
  }
  const legacy = ev({ type: 'goal.checking', goalId: 'g8', branch: 'goal/legacy' });
  const prior = reduceWatched(f.watched, ev({ type: 'goal.planning', goalId: 'g8', line: 'Keep the legacy goal words', step: '' }));
  expect(boardOf({ ...f, watched: reduceWatched(prior, legacy) }, { focused: true }).rows[0]?.title).toBe('Keep the legacy goal words');
  expect(() => ev({ type: 'goal.checking', goalId: 'g7', line: 42, branch: 'goal/retry-board' })).toThrow();
});

// The first-time walk, 2026-11-28: "Needs you 0" while a goal was done and the one thing left was `/merge g1`.
describe('a goal done and waiting on your merge', () => {
  const doneOf = (goalId: string, failed = 0): Stamped => ev({ type: 'goal.done', goalId, summary: '#5 done: a', done: 2, failed, notes: 0, state: failed === 0 ? 'done' : 'failed' });
  const goalRow = (b: ReturnType<typeof boardOf>): BoardRow | undefined => b.rows.find((r) => r.key === 'g1');

  it('stands under needs you with its own words and the merge and diff moves, ticks no clock and is no work', () => {
    const base = frameInput();
    // Its words as the chat keeps them off its planning (`forms.ts rememberName`).
    const f = { ...base, conversation: { ...base.conversation, screen: { ...base.conversation.screen, names: { g1: 'add search and export' } } } };
    const watched = [ev({ type: 'goal.planning', goalId: 'g1', line: 'add search and export', step: '' }), doneOf('g1')].reduce(reduceWatched, f.watched);
    const b = boardOf({ ...f, watched }, { focused: false });
    expect(goalRow(b)).toMatchObject({ section: 'needs you', kind: 'ready', title: 'add search and export', word: { text: 'ready' }, loud: true });
    expect(goalRow(b)?.chips.map((chip) => chip.line)).toEqual(['/merge g1', '/review g1']);
    expect([goalRow(b)?.time, goalRow(b)?.wordDue]).toEqual([undefined, undefined]);
    expect(needsYou(b)).toBe(1);
    // Merged, dropped or done with failures, nothing of it waits on you.
    for (const gone of [ev({ type: 'goal.merged', goalId: 'g1', branch: 'feat/search' }), ev({ type: 'goal.dropped', goalId: 'g1', reason: 'stopped by you' })]) expect(goalRow(boardOf({ ...f, watched: reduceWatched(watched, gone) }, { focused: false }))).toBeUndefined();
    expect(goalRow(boardOf({ ...f, watched: reduceWatched(f.watched, doneOf('g1', 1)) }, { focused: false }))).toBeUndefined();
  });

  // A merge the user undid puts the goal back on their merge, as a reopen lists it (`readyGoals` reads every done goal).
  it('stands under needs you again once its merge is undone', () => {
    const f = frameInput();
    const merged = [doneOf('g1'), ev({ type: 'goal.merged', goalId: 'g1', branch: 'feat/search' })].reduce(reduceWatched, f.watched);
    expect(goalRow(boardOf({ ...f, watched: merged }, { focused: false }))).toBeUndefined();
    const undone = reduceWatched(merged, ev({ type: 'goal.reverted', goalId: 'g1', branch: 'feat/search', summary: '#5 done: a', tasks: ['5'] }));
    expect(goalRow(boardOf({ ...f, watched: undone }, { focused: false }))).toMatchObject({ section: 'needs you', kind: 'ready' });
    expect(goalRow(boardOf({ ...f, watched: undone }, { focused: false }))?.chips.map((chip) => chip.line)).toEqual(['/merge g1', '/review g1']);
  });

  it('comes back on a reopen from what `status` says, its news long out of the tail', () => {
    const f = frameInput();
    const b = boardOf({ ...f, watched: openedWatched([{ goalId: 'g1', line: 'add search and export' }]) }, { focused: false });
    expect(goalRow(b)).toMatchObject({ section: 'needs you', kind: 'ready', title: 'add search and export' });
    expect(needsYou(b)).toBe(1);
  });
});

// One fact, every surface (the conflict-settled-once goal): what was kept on a goal shows on that goal's row only.
it('shows the newest word kept on a goal on its own row, and on no other goal’s', () => {
  const f = frameInput();
  const settled = 'Build the retry board\nYou reported a conflict: the tests need bare ids\nThe owner settled it: this holds — the rows drop them';
  const watched = [
    ev({ type: 'goal.planning', goalId: 'g7', line: 'Build the retry board', step: 'writing the plan' }),
    ev({ type: 'goal.planning', goalId: 'g8', line: 'Keep the other goal', step: 'reading the repo' }),
    ev({ type: 'goal.owner', goalId: 'g7', owner: settled }),
    ev({ type: 'goal.owner', goalId: 'g8', owner: 'Keep the other goal' }),
  ].reduce(reduceWatched, f.watched);
  const b = boardOf({ ...f, watched }, { focused: true });
  expect(b.rows.find((r) => r.key === 'g7')?.body).toBe('writing the plan · you said: The owner settled it: this holds — the rows drop them');
  expect(b.rows.find((r) => r.key === 'g8')?.body).toBe('reading the repo');
  // A plan card names its goal, so its row under needs you says that goal's kept word, and another goal's card none.
  const card: Question = { questionId: 'q-g7', goalId: 'g7', kind: 'plan', text: 'plan for "Build the retry board"', options: ['Yes', 'No'] };
  // Walk 3, 2026-11-28: a card's shape after its words left their closing quote: `…CSV)" — 2 tasks, 1 can start now`.
  const other: Question = { questionId: 'q-g9', goalId: 'g9', kind: 'plan', text: 'plan for "A third goal" — 2 tasks, 1 can start now', options: ['Yes', 'No'] };
  const carded = boardOf({ ...f, watched, conversation: { ...f.conversation, screen: { ...f.conversation.screen, questions: [card, other] } } }, { focused: true });
  expect(carded.rows.find((r) => r.key === 'q-g7')?.body).toBe('Build the retry board · you said: The owner settled it: this holds — the rows drop them');
  expect(carded.rows.find((r) => r.key === 'q-g9')?.body).toBe('A third goal — 2 tasks, 1 can start now');
});

it('fills a queued row’s title from the board read after an alert arrived before its creation', () => {
  const f = frameInput();
  const early = reduceTree(emptyTree(), ev({ type: 'task.alert', taskId: '1', kind: 'model-mismatch', detail: 'the requested model is unavailable; waiting for a worker slot' }));
  const wire = { ...boardRow(0, 'running'), state: 'queued', workerId: null, brief: 'Wire retry backoff' };
  const tree = reduceTree(early, ev({ type: 'task.row', taskId: '1', row: wire }));
  const input = { ...f, ui: { ...f.ui, boardAt: '1' }, live: { ...f.live, tree } };
  const b = boardOf(input, { focused: true });
  expect(b.rows.map((r) => [r.section, r.kind, r.title, r.word.text])).toEqual([['running', 'queued', 'Wire retry backoff', 'queued']]);
  const pane = boardPane(b, SCALE_RECT);
  const drawn = pane.lines.slice(0, pane.lines.length);
  const line = pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key === '1') ?? -1;
  expect(drawn[line]?.map((cell) => cell.text).join('')).toContain('Wire retry backoff');
  expect(drawn.filter((cells) => cells.some((cell) => cell.surface === 'inspect')).map((cells) => cells.map((cell) => cell.text).join('')).join('\n')).toContain('Wire retry backoff');
  expect(litRow(b)?.body).toBe('the requested model is unavailable; waiting for a worker slot');
});

describe('the board’s rows', () => {
  it('fills an approved queued task’s title from its live row without losing a known full brief', () => {
    const base = frameInput();
    const approved = reduceTree(base.live.tree, ev({ type: 'goal.approved', goalId: 'g7', taskIds: ['1'] }));
    const f = { ...base, live: { ...base.live, tree: approved, now: AT + SECOND, alive: true } };
    const rect = { x: 0, y: 0, w: 80, h: 24 };
    boardPane(boardOf(f, { focused: true }), rect);
    const wire = { ...boardRow(0, 'running'), state: 'queued', workerId: null, brief: 'Keep the retry limit', goalId: 'g7', at: AT };
    const row = ev({ type: 'task.row', taskId: '1', row: wire });
    const tree = reduceTree(approved, row);
    const board = boardOf({ ...f, live: { ...f.live, tree } }, { focused: true });
    const pane = boardPane(board, rect);
    const drawn = pane.lines.slice(0, pane.lines.length).map((cells) => cells.map((cell) => cell.text).join('')).join('\n');
    expect(drawn).toContain('Keep the retry limit');
    expect(board.rows.find((r) => r.key === '1')).toMatchObject({
      section: 'running', title: '1 Keep the retry limit', word: { text: 'queued' }, time: { text: '0m' },
    });
    expect(tree.tasks['1']?.brief).toBe('Keep the retry limit');
    const known = reduceTree(tree, created('1', 'Keep the retry limit\nDone when: retries stop at the limit'));
    expect(reduceTree(known, row).tasks['1']?.brief).toBe('Keep the retry limit\nDone when: retries stop at the limit');
  });

  it('draws a goal’s task by its plan’s title from its live row, and by its number where the plan gave none', () => {
    const base = frameInput();
    const wire = { ...boardRow(0, 'running'), state: 'queued', workerId: null, brief: 'Port the next module: the lexer', goalId: 'g7', at: AT };
    const rows = [{ ...wire, origin: { kind: 'goal', ref: 'g7', facts: { title: 'Port the lexer' } } }, { ...wire, id: '2', brief: 'Port the next module: the parser', origin: { kind: 'goal', ref: 'g7' } }];
    const approved = reduceTree(base.live.tree, ev({ type: 'goal.approved', goalId: 'g7', taskIds: ['1', '2'] }));
    const tree = rows.reduce((t, row, i) => reduceTree(t, ev({ type: 'task.row', taskId: String(i + 1), row })), approved);
    const board = boardOf({ ...base, live: { ...base.live, tree, now: AT + SECOND, alive: true } }, { focused: true });
    expect(['1', '2'].map((key) => board.rows.find((r) => r.key === key)?.title)).toEqual(['Port the lexer', '2 Port the next module: the parser']);
  });

  it('stands every row in its lane, ranked by what it costs you, retaining work landed today', () => {
    expect(keys(frameOf())).toEqual(['needs you:81', 'needs you:83', 'needs you:77', 'needs you:60', 'running:84', 'running:50', 'done today:40']);
  });

  it('shows a finished task as reviewing, not as waiting on you, until its verdict; one nobody could read says so', () => {
    const base = frameOf(), board = (events: readonly Stamped[]) => boardOf({ ...base, live: { ...base.live, tree: events.reduce(reduceTree, base.live.tree) } }, { focused: false });
    const row = (b: ReturnType<typeof board>) => b.rows.find((r) => r.key === '83');
    const before = needsYou(board([]));
    const priced = ev({ type: 'review.priced', taskId: '83', reviewTaskId: '90', ms: 0, costUsd: 0, tokens: 0 });
    const out = board([priced]);
    expect([row(out)?.section, row(out)?.word.text, needsYou(out)]).toEqual(['running', 'reviewing', before - 1]);
    const back = board([priced, ev({ type: 'task.reviewed', taskId: '83', reviewTaskId: '90', adapter: 'x', blockers: 0, blocking: 0, fixTaskId: '', findings: [], unread: 'book.xlsx' })]);
    expect([row(back)?.section, needsYou(back)]).toEqual(['needs you', before]);
    expect(row(back)?.body).toContain('not reviewed: the reviewer could not read book.xlsx');
  });

  it.each([24, 40, 70])('draws a finished task Briefy still has in hand under Working, %i columns wide, live and restored alike', (width) => {
    const base = frameOf(), wire = { ...boardRow(82, 'done'), brief: 'build a react app with vite', summary: 'the app runs', inHand: true };
    const said = (by: { readonly inHand: boolean }): Stamped => ev({ type: 'task.row', taskId: '83', row: { ...wire, ...by } });
    const drawn = (tree: FrameInput['live']['tree']) => {
      const board = boardOf({ ...base, question: null, live: { ...base.live, waiting: new Set(), tree } }, { focused: false });
      return { board, text: boardPane(board, { x: 0, y: 0, w: width, h: 14 }).lines.slice(0, 14).map((cells) => cells.map((cell) => cell.text).join('').trimEnd()) };
    };
    const finished = run('83', 'build a react app with vite').reduce(reduceTree, emptyTree());
    for (const tree of [reduceTree(finished, said({ inHand: true })), restoreTree([wire])]) {
      const { board, text } = drawn(tree), row = board.rows.find((r) => r.key === '83');
      expect([row?.section, row?.word.text, row?.body, needsYou(board)]).toEqual(['running', 'finishing', 'the app runs', 0]);
      expect(text.findIndex((l) => /Working\s+1/u.test(l))).toBeGreaterThan(text.findIndex((l) => /Needs you\s+0/u.test(l)));
    }
    const back = drawn(reduceTree(reduceTree(finished, said({ inHand: true })), said({ inHand: false })));
    expect([back.board.rows.find((r) => r.key === '83')?.section, needsYou(back.board)]).toEqual(['needs you', 1]);
  });

  // A fix of work that has merged is no longer under needs you, and neither is a repair of a merged goal's pull
  // request, whose work (`reviewOf: 'g3'`) is no task the board holds: a walk to a merged task alone would never let it
  // go.
  it('keeps an ended fix, review or repair off needs you: the work it serves is the row that waits', () => {
    const row = (i: number, o: Partial<ReturnType<typeof boardRow>>): ReturnType<typeof boardRow> => ({ ...boardRow(i, 'done'), ...o });
    const MERGED = 100;
    const wire = [
      row(0, { state: 'merged', mergedAt: MERGED, at: 10 }),
      // Fixes of landed work: a finished fix, a review, a failed fix of the review, a paused fix of the first fix, and one
      // filed after the merge.
      row(1, { reviewOf: '1', at: 50 }),
      row(2, { mode: 'review', reviewOf: '1', at: 40 }),
      row(3, { state: 'failed', reviewOf: '3', at: 60 }),
      row(4, { state: 'paused', reviewOf: '2', at: 70 }),
      row(5, { reviewOf: '1', at: MERGED + 1 }),
      // Work that has not landed, and its finished fix; a fix whose work this client does not hold; a failed repair of a
      // goal's pull request; a fix still at work.
      row(6, { at: 5 }),
      row(7, { reviewOf: '7', at: 20 }),
      row(8, { reviewOf: '999', at: 30 }),
      row(9, { state: 'failed', reviewOf: 'g3', at: 80 }),
      { ...boardRow(10, 'running'), reviewOf: '7' },
    ];
    const base = frameInput();
    const f = { ...base, live: { ...base.live, tree: restoreTree(wire), now: 1_000 } };
    expect([...keys(f)].sort()).toEqual(['done today:1', 'needs you:7', 'running:11']);
    expect(needsYou(boardOf(f, { focused: false }))).toBe(1);
    // A card on a fix asks you now: that row stands, as any card's does.
    expect(keys({ ...f, live: { ...f.live, waiting: new Set(['10']) } })).toContain('needs you:10');
    // The work lands, and nothing of it is left waiting.
    const landed = reduceTree(f.live.tree, ev({ type: 'task.merged', taskId: '7', branch: 'b7', files: [] }));
    expect(keys({ ...f, live: { ...f.live, tree: landed, now: AT + MINUTE } }).filter((k) => k.startsWith('needs you'))).toEqual([]);
  });

  // The first-time walk, 2026-11-28: "Needs you 8" for one goal waiting on its merge — two plans, three reviews, a merge
  // resolve, a docs pass and the final check, each filed with no compiled line, so its events named no mode or goal.
  it('keeps a finished review, plan and goal step off needs you once their rows name what they are', () => {
    const base = frameInput();
    const finish = (taskId: string): Stamped => ev({ type: 'task.done', taskId, summary: 'did it', confidence: 1, workerId: `w${taskId}`, kept: { facts: 0, decisions: 0 }, branch: `b${taskId}`, firstDone: false, reviewOf: null });
    const filed = ['1', '2', '3'].flatMap((id) => [created(id, `task ${id}`), started(id), finish(id)]).reduce(reduceTree, emptyTree());
    const rows = [
      { ...boardRow(0, 'done'), mode: 'implement', goalId: null },
      { ...boardRow(1, 'done'), mode: 'review', reviewOf: '1', goalId: null },
      { ...boardRow(2, 'done'), mode: 'investigate', goalId: 'g1' },
    ];
    const tree = rows.reduce((t, row) => reduceTree(t, ev({ type: 'task.row', taskId: row.id, row })), filed);
    const f = { ...base, live: { ...base.live, tree } };
    expect(keys(f)).toEqual(['needs you:1']);
    expect(needsYou(boardOf(f, { focused: false }))).toBe(1);
    // An investigation of its own that wrote files waits on the merge that lands them, and says so on its row.
    const wrote = [...rows.slice(0, 2), { ...boardRow(2, 'done'), mode: 'investigate', change: { added: 9, removed: 0, files: 1 } }].reduce((t, row) => reduceTree(t, ev({ type: 'task.row', taskId: row.id, row })), filed);
    const shown = boardOf({ ...f, live: { ...f.live, tree: wrote } }, { focused: false });
    expect([needsYou(shown), shown.rows.find((r) => r.key === '3')?.chips.map((chip) => chip.line)]).toEqual([2, ['/merge 3', '/review 3']]);
    // Its goal's merge marks the plan merged with it: landed work it is not, so "Done today" does not count it.
    const merged = reduceTree(tree, ev({ type: 'task.row', taskId: '3', row: { ...rows[2], state: 'merged', mergedAt: AT } }));
    expect(keys({ ...f, live: { ...f.live, tree: merged, now: AT + SECOND } })).toEqual(['needs you:1']);
  });

  it('speaks a word only where the row needs you, in its state’s own colour', () => {
    const rows = boardOf(frameOf(), { focused: false }).rows;
    const word = (key: string) => rows.find((r) => r.key === key)?.word;
    expect(word('81')).toEqual({ ink: 'warn', text: 'asks you' });
    expect(word('83')).toEqual({ ink: 'ok', text: 'ready' });
    expect(word('77')).toEqual({ ink: 'fail', text: 'failed' });
    expect(word('60')).toEqual({ ink: 't3', text: 'resume' });
    // A running row whose worker has gone quiet says how long, in words and the quiet step, as the sidebar does;
    // one waiting on a slot says so.
    expect(word('84')).toEqual({ ink: 't3', text: 'writing' });
    expect(word('50')).toEqual({ ink: 't3', text: 'queued' });
    // Still talking, it says its span.
    const live = frameOf();
    const built = heldDue(() => boardOf({ ...live, live: { ...live.live, now: AT + SECOND } }, { focused: false }));
    const moving = built.value.rows.find((r) => r.key === '84');
    expect(moving?.time?.text).toBe('0m');
    // The span's next second is the row's to ask while it is in view (`cockpit-board.ts windowed`), never the
    // board's: building it would ask for a plan every second for a row the list cut off.
    expect(moving?.wordDue).toBeGreaterThan(AT + SECOND);
    expect(built.asked).toBe(Infinity);
  });

  it('draws board glyphs while retaining each logical kind and the sidebar’s own marks', () => {
    const rows = boardOf(frameOf(), { focused: false }).rows;
    expect(rows.find((r) => r.key === '81')?.mark).toEqual({ ink: 'warn', text: '◆', paint: { bold: true } });
    expect(rows.find((r) => r.key === '84')?.mark).toEqual({ ...markOf('working'), paint: { bold: true } });
    expect(rows.find((r) => r.key === '50')?.mark).toEqual(markOf('idle'));
  });

  it('offers the reply’s own chips on a row — one table of next moves', () => {
    const f = frameOf();
    for (const r of boardOf(f, { focused: false }).rows) expect(r.chips).toEqual(forTask(r.key, offerRow(f.live.tree, r.key)));
    // A goal's finished task waits on nobody, and offers no merge of its own: its goal lands it (2026-10-29, `board-waits.ts`).
    const tree = reduceTree(f.live.tree, ev({ type: 'goal.approved', goalId: 'g7', taskIds: ['83'] }));
    const grouped = { ...f, live: { ...f.live, tree } };
    expect(boardOf(grouped, { focused: false }).rows.find((r) => r.key === '83')).toBeUndefined();
  });

  it('says the card’s question on the row the card is for, and why a row stopped on the others', () => {
    const rows = boardOf(frameOf(), { focused: false }).rows;
    expect(rows.find((r) => r.key === '81')?.body).toBe(QUESTION);
    expect(rows.find((r) => r.key === '77')?.body).toBe('the page never said hello');
    expect(rows.find((r) => r.key === '50')?.body).toBe('write the readme');
  });

  // S137 (review of #638): the verdict put its standing must-fix on a done row's lastAction, and the detail read
  // only the summary, so the board said nothing of it.
  it('says a must-fix no fix task took on a done row’s detail, above its summary', () => {
    const verdict = (fixTaskId: string): Stamped => ev({ type: 'task.reviewed', taskId: '83', reviewTaskId: '43', adapter: 'a', blockers: 1, blocking: 1, fixTaskId, findings: [] });
    const body = (e: Stamped): string | undefined => {
      const f = frameOf();
      return boardOf({ ...f, live: { ...f.live, tree: reduceTree(f.live.tree, e) } }, { focused: false }).rows.find((r) => r.key === '83')?.body;
    };
    expect(body(verdict(''))).toBe('1 must-fix standing, no fix task — /review 83 reads them · the app runs; checks green');
    expect(body(verdict('90'))).toBe('the app runs; checks green');
  });

  it('lights the row it was left on, and the first where that row is gone', () => {
    const f = frameOf();
    expect(litRow(boardOf({ ...f, ui: { ...f.ui, boardAt: '77' } }, { focused: false }))?.key).toBe('77');
    expect(litRow(boardOf({ ...f, ui: { ...f.ui, boardAt: '41' } }, { focused: false }))?.key).toBe('81');
    expect(litRow(boardOf(frameInput(), { focused: false }))).toBeUndefined();
  });

  it('keeps linked PR facts on their existing row subject and leaves missing subjects unavailable', () => {
    const base = scaleFrame([{ ...boardRow(0, 'running'), ...BOARD_FACTS }]);
    const f = {
      ...base, watched: { ...base.watched, checked: { '1': false } },
      extra: { ...base.extra, prs: [pr({ number: 12, state: 'open', workId: '1' }), pr({ number: 13, state: 'open', workId: 'missing' })] },
    };
    const rows = boardOf(f, { focused: true }).rows;
    expect(rows.find((row) => row.key === '#12')).toMatchObject({ ...BOARD_FACTS, check: 'failed', opens: '1' });
    const missing = rows.find((row) => row.key === '#13');
    expect(missing?.title).toBe('feat/13');
    expect(missing?.change).toBeUndefined();
    expect(missing?.review).toBeUndefined();
    expect(missing?.check).toBeUndefined();
    expect(boardOf(base, { focused: true }).rows[0]?.check).toBeUndefined();
    const checked = { ...base, watched: { ...base.watched, checked: { '1': true } } };
    expect(boardOf(checked, { focused: true }).rows[0]?.check).toBe('passed');
    const renewed = { ...f, watched: { ...f.watched, checked: { '1': true } } };
    expect(boardOf(renewed, { focused: true }).rows.find((row) => row.key === '#12')?.check).toBe('passed');
    const wire = { ...boardRow(0, 'running'), ...BOARD_FACTS, change: { added: 9, removed: 0, files: 1 } };
    const updated = { ...renewed, live: { ...renewed.live, tree: reduceTree(renewed.live.tree, ev({ type: 'task.row', taskId: '1', row: wire })) } };
    expect(boardOf(updated, { focused: true }).rows.find((row) => row.key === '#12')?.change).toEqual({ added: 9, removed: 0, files: 1 });
  });
});

it('counts actual local-day merges, keeps dismissed landings, and expires them at midnight', () => {
  const base = frameInput();
  const start = new Date(2026, 9, 24).getTime();
  const now = start + 13 * 60 * MINUTE;
  const wire = (id: number, mergedAt?: number) => ({ ...boardRow(id, 'done'), state: 'merged', updatedAt: now, ...(mergedAt === undefined ? {} : { mergedAt }) });
  const tree = restoreTree([wire(0, start - 1), wire(1, start), { ...wire(2, now - MINUTE), dismissedAt: now }, wire(3), { ...boardRow(4, 'done'), state: 'done' }]);
  const f = { ...base, live: { ...base.live, tree, now } };
  const board = boardOf(f, { focused: true });
  expect(board.rows.map((row) => `${row.section}:${row.key}`)).toEqual(['needs you:5', 'done today:3', 'done today:2']);
  expect(board.rows.find((row) => row.key === '3')).toMatchObject({ kind: 'landing', loud: false, mark: { ink: 'ok', text: '✓' }, word: { text: 'landed' }, chips: [{ key: 'd', line: '/report 3' }] });
  expect(landedAfter(board.rows, start)).toBe(1);
  expect(landedAfter(board.rows, undefined)).toBe(0);
  expect(board.until).toBe(boardDay(now).end);
  const later = boardOf({ ...f, live: { ...f.live, now: boardDay(now).end } }, { focused: true });
  expect(later.rows.map((row) => row.key)).toEqual(['5']);
});

it('counts a merged investigation that wrote files as landed, never one without, and marks neither’s checks as passed', () => {
  const base = frameInput(), now = new Date(2026, 9, 24, 13).getTime();
  const wire = (id: number, files: number) => ({ ...boardRow(id, 'done'), state: 'merged', mode: 'investigate', mergedAt: now - MINUTE, change: { added: files, removed: 0, files } });
  const verdict = (taskId: string): Stamped => ev({ type: 'task.verified', taskId, passed: true, checks: [] });
  const watched = ['1', '2'].map(verdict).reduce(reduceWatched, base.watched);
  const { rows } = boardOf({ ...base, watched, live: { ...base.live, tree: restoreTree([wire(0, 1), wire(1, 0)]), now } }, { focused: true });
  expect(rows.map((row) => [row.key, row.section, row.check])).toEqual([['1', 'done today', 'not run']]);
});

describe('work landed on its goal’s branch', () => {
  const now = new Date(2026, 9, 24, 13).getTime();
  const part = (id: number, o: Partial<ReturnType<typeof boardRow>> = {}) => ({ ...boardRow(id, 'done'), goalId: 'g1', goalLandedAt: now - (id + 4) * MINUTE, ...o });
  const wire = [...Array.from({ length: 9 }, (_, i) => part(i)), { ...boardRow(9, 'running'), goalId: 'g1' }];
  const framed = (rows: readonly ReturnType<typeof boardRow>[]): FrameInput => {
    const base = frameInput();
    return { ...base, live: { ...base.live, tree: restoreTree(rows), now } };
  };
  const drawn = (f: FrameInput, w: number): readonly string[] => {
    const pane = boardPane(boardOf(f, { focused: false }), { x: 0, y: 0, w, h: 40 });
    return pane.lines.slice(0, pane.lines.length).map((cells) => textOf(paintModelRow('base', cells)).trim()).filter((line) => line !== '');
  };
  const calm = (f: FrameInput, w: number): string => { const lines = drawn(f, w); return lines.slice(lines.indexOf('✓ Nothing needs you') + 1, -1).join(' '); };

  it.each([44, 70])('is counted as that, never as nothing landed, at %i columns', (w) => {
    const f = framed(wire);
    expect(drawn(f, w)).toContain('▶ Done today  9');
    expect(calm(f, w)).toBe('1 working · 9 landed today on their goal’s branch, the last one 4 min ago');
    expect(needsYou(boardOf(f, { focused: false }))).toBe(0);
  });

  it('is told apart from work that reached the target branch, and joins it when the goal merges', () => {
    const mine = { ...boardRow(20, 'done'), state: 'merged', mergedAt: now - MINUTE };
    const mixed = framed([part(0), mine, ...wire.slice(9)]);
    expect(calm(mixed, 70)).toBe('1 working · 1 landed today · 1 on its goal’s branch, the last one 1 min ago');
    const words = boardOf(mixed, { focused: false }).rows.map((r) => `${r.key} ${r.section} ${r.word.text}`);
    expect(words.slice(1)).toEqual(['21 done today landed', '1 done today on goal']);
    const open = { ...mixed, ui: { ...mixed.ui, cockpit: { ...mixed.ui.cockpit, boardView: { folded: { 'done today': false } } } } };
    expect(drawn(open, 70).filter((line) => /^✓ (?:1 )?task /u.test(line))).toEqual([expect.stringMatching(/^✓ task 21: .* landed /u), expect.stringMatching(/^✓ 1 task 1: .* on goal /u)]);
    const merged = part(0, { state: 'merged', mergedAt: now, goalLandedAt: undefined });
    const tree = reduceTree(mixed.live.tree, ev({ type: 'task.row', taskId: '1', row: merged }));
    expect(calm({ ...mixed, live: { ...mixed.live, tree } }, 70)).toBe('1 working · 2 landed today, the last one 0 min ago');
  });

  it('takes its place when the row says so, and is not counted the next day or while it did not land', () => {
    const conflicted = part(0, { goalLandedAt: undefined });
    const f = framed([conflicted, ...wire.slice(9)]);
    expect(calm(f, 70)).toBe('1 working · 0 landed today');
    const tree = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: '1', row: part(0) }));
    const landed = { ...f, live: { ...f.live, tree } };
    expect(keys(landed)).toEqual(['running:10', 'done today:1']);
    expect(keys({ ...landed, live: { ...landed.live, now: boardDay(now).end } })).toEqual(['running:10']);
  });
});

it.each([[false, 'attach'], [false, 'task.row'], [true, 'attach'], [true, 'task.row']] as const)('reconsiders a merge between frame ticks (motion %s, %s)', (alive, via) => {
  const base = frameInput();
  const now = 300_000;
  const mergedAt = 300_500;
  const merged = { ...boardRow(0, 'done'), state: 'merged', mergedAt };
  let tree = restoreTree([via === 'attach' ? merged : { ...boardRow(0, 'done'), state: 'merged' }]);
  if (via === 'task.row') {
    expect(keys({ ...base, live: { ...base.live, tree, now, alive } })).toEqual([]);
    tree = reduceTree(tree, ev({ type: 'task.row', taskId: '1', row: merged }));
  }
  const f = { ...base, live: { ...base.live, tree, now, alive } };
  const waiting = boardOf(f, { focused: true });
  expect(waiting.rows).toEqual([]);
  const rect = { x: 0, y: 0, w: 70, h: 50 };
  const scheduled = heldDue(() => boardPane(waiting, rect));
  const before = boardOf({ ...f, live: { ...f.live, now: mergedAt - 1 } }, { focused: true });
  expect(before.rows).toBe(waiting.rows);
  const eligibleAt = alive ? mergedAt : 301_000;
  const eligible = boardOf({ ...f, live: { ...f.live, now: eligibleAt } }, { focused: true });
  expect(eligible.rows.map((row) => `${row.section}:${row.key}`)).toEqual(['done today:1']);
  expect(scheduled.asked).toBe(mergedAt);
  const pane = boardPane(eligible, rect);
  expect(pane.lines.slice(0, pane.lines.length).map((cells) => textOf(paintModelRow('base', cells))).join('\n')).toContain('Done today  1');
  expect(boardOf({ ...f, live: { ...f.live, now: eligibleAt + SECOND } }, { focused: true }).rows).toBe(eligible.rows);
});

it('moves a cached landing behind active work when its merge arrives', () => {
  const base = frameInput();
  const now = new Date(2026, 9, 24, 13).getTime();
  const pending = boardRow(0, 'done');
  const queued = reduceTree(restoreTree([pending, boardRow(1, 'running')]), stamper(now - MINUTE)({ type: 'task.alert', taskId: '1', kind: 'queued', detail: 'waiting on the merge gate' }));
  const f = { ...base, live: { ...base.live, tree: queued, now } };
  expect(keys(f)).toEqual(['running:2', 'landing:1']);
  const tree = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: '1', row: { ...pending, state: 'merged', mergedAt: now } }));
  const after = { ...f, live: { ...f.live, tree } };
  expect(keys(after)).toEqual(['running:2', 'done today:1']);
  expect(boardIndex(boardOf(after, { focused: true }).rows).sections.landing).toEqual([]);
  expect(boardIndex(boardOf(after, { focused: true }).rows).sections['done today']).toEqual([1]);
});

describe('the pull requests on it', () => {
  const prs = [pr({ number: 2, state: 'open', fixing: '85' }), pr({ number: 1, state: 'waiting' }), pr({ number: 3, state: 'stopped' }), pr({ number: 4, state: 'open' }), pr({ number: 5, state: 'merged' }), pr({ number: 6, state: 'closed' })];
  const facts = {
    checks: [{ name: 'test', state: 'pass', url: 'test-url' }, { name: 'lint', state: 'fail', url: 'lint-url' }, { name: 'build', state: 'pending', url: 'build-url' }],
    reviewDecision: 'CHANGES_REQUESTED', mergeability: 'CONFLICTING', mergeStateStatus: 'DIRTY',
    unresolvedComments: [{ thread: 'T1', body: 'Keep the timeout budget', author: 'ana', path: 'retry.ts', url: 'comment-url' }],
    checksTruncated: false, commentsTruncated: false,
  } as const;

  it('lists the open ones in the watch’s words, and not the ones that are over', () => {
    const rows = boardOf(frameOf({ prs }), { focused: false }).rows.filter((r) => r.section === 'pull requests');
    expect(rows.map((r) => [r.id, r.word.text])).toEqual([['#2', 'fixing'], ['#1', 'approval'], ['#3', 'stopped'], ['#4', 'open']]);
    // The one Briefy gave up on is yours: its word is loud and the Briefy tab's chip counts it.
    expect(rows.filter((r) => r.loud).map((r) => r.id)).toEqual(['#3']);
    expect(rows.find((r) => r.id === '#2')?.body).toContain('#85');
    expect(rows.every((r) => r.opens === '84')).toBe(true);
  });

  it('draws an unknown recorded PR state as needing attention, even with an old fix link', () => {
    const f = frameOf({ prs: [pr({ number: 12, state: 'future-state', fixing: '85' })] });
    const b = { ...boardOf(f, { focused: true }), at: '#12' };
    const item = b.rows.find((r) => r.key === '#12');
    expect(item).toMatchObject({ word: { text: 'unknown (future-state)' }, loud: true });
    const pane = boardPane(b, { x: 0, y: 0, w: 100, h: 40 });
    const drawn = pane.lines.slice(0, pane.lines.length).map((cells) => textOf(paintModelRow('base', cells))).join('\n');
    expect(drawn).toContain('unknown (future-state)');
    expect(drawn).not.toContain('· fixing ·');
  });

  it('counts what waits on you — the four tasks and the PR Briefy stopped watching', () => {
    expect(needsYou(boardOf(frameOf({ prs }), { focused: false }))).toBe(5);
    expect(needsYou(boardOf(frameInput(), { focused: false }))).toBe(0);
  });

  it('keeps PR identity and supplies the same facts to its one-line row and existing details model', () => {
    const item = pr({ number: 12, state: 'open', facts });
    const f = frameOf({ prs: [item] });
    const row = boardOf(f, { focused: true }).rows.find((r) => r.key === '#12');
    if (row === undefined) throw new Error('PR lost its row');
    expect(row).toMatchObject({ key: '#12', id: '#12', kind: 'pr', opens: '84', body: item.url, pr: item });
    expect(row.numbers?.map((cell) => cell.text)).toEqual([
      'Checks: 1 passed, 1 failed, 1 running', 'Review: changes requested', '1 unresolved comment', 'conflicts (dirty)',
      'test: passed', 'lint: failed', 'build: running', 'ana on retry.ts: Keep the timeout budget',
    ]);
    for (const width of [20, 24, 38, 52, 90]) {
      const b = { ...boardOf(f, { focused: true }), at: '#12' };
      const pane = boardPane(b, { x: 0, y: 0, w: width, h: 40 });
      const at = pane.hits?.findIndex((hit) => hit?.kind === 'board' && hit.key === '#12') ?? -1;
      expect(at).toBeGreaterThanOrEqual(0);
      expect(pane.hits?.filter((hit) => hit?.kind === 'board' && hit.key === '#12')).toHaveLength(1);
      const cells = pane.lines.slice(at, at + 1)[0] ?? [];
      expect(cells.reduce((used, cell) => used + paintModel.widthOf(cell.text), 0)).toBeLessThanOrEqual(width);
      const line = textOf(paintModelRow('base', cells));
      // A shape of its own, the number, the title; then one status flush right, and the next ones only where there is room.
      expect(line).toMatch(/^ × #12 +Add\b/u);
      expect(line).not.toMatch(/[✓✕●]\d/u);
      if (width >= 38) expect(line).toMatch(width < 90 ? /… +conflicts$/u : / {2,}conflicts · 1 failed · changes asked/u);
    }
    expect(row.title).toBe('#12 · Add valtio as the state management layer');
  });

  it('keeps long review comments from hiding PR detail facts and retains the complete comments', () => {
    const body = 'Keep the timeout budget. '.repeat(64);
    const unresolvedComments = Array.from({ length: 20 }, (_, i) => ({ ...facts.unresolvedComments[0], thread: `T${String(i)}`, body }));
    const item = pr({ number: 12, state: 'open', facts: { ...facts, unresolvedComments } });
    const b = { ...boardOf(frameOf({ prs: [item] }), { focused: true }), at: '#12' };
    const row = b.rows.find((r) => r.key === '#12');
    expect(row?.pr?.facts?.unresolvedComments).toHaveLength(20);
    expect(row?.pr?.facts?.unresolvedComments[0]?.body).toBe(body);
    const pane = boardPane(b, { x: 0, y: 0, w: 52, h: 40 });
    const shown = pane.lines.slice(0, pane.lines.length).map((cells) => textOf(paintModelRow('base', cells))).join('\n');
    for (const fact of ['Checks: 1 passed, 1 failed, 1 running', 'Review: changes requested', '20 unresolved comments', 'conflicts (dirty)', 'test: passed', 'lint: failed', 'build: running', 'ana on retry.ts: Keep the timeout budget.']) {
      expect(shown).toContain(fact);
    }
  });

  it('says what blocks a pull request first, never a string of counts', () => {
    const clear = { ...facts, checks: [{ name: 'test', state: 'pass', url: 'u' }], reviewDecision: '', mergeability: 'MERGEABLE', mergeStateStatus: 'CLEAN', unresolvedComments: [] } as const;
    const said = (o: Partial<PrWire>) => {
      const row = boardOf(frameOf({ prs: [pr({ number: 12, state: 'open', facts: clear, ...o })] }), { focused: true }).rows.find((r) => r.id === '#12');
      if (row === undefined) throw new Error('PR lost its row');
      // The details keep the watch's own word; the row alone says what blocks it.
      expect(row.word.text).toBe(o.readError === undefined ? o.fixing === undefined ? o.state === undefined ? 'open' : o.state === 'waiting' ? 'approval' : o.state : 'fixing' : 'unavailable');
      return [row.mark.text, textOf(paintModelRow('base', boardRowCells(row, 60, { selected: false }))).trim().split(/ {2,}/u).at(-1)];
    };
    expect(said({})).toEqual(['✓', 'mergeable']);
    expect(said({ facts: { ...clear, checks: facts.checks } })).toEqual(['×', '1 failed · 1 running']);
    expect(said({ facts: { ...clear, checks: [{ name: 'b', state: 'pending', url: 'u' }] } })).toEqual(['◐', '1 running']);
    expect(said({ facts: { ...clear, reviewDecision: 'REVIEW_REQUIRED' } })).toEqual(['○', 'needs review']);
    expect(said({ facts: { ...clear, unresolvedComments: facts.unresolvedComments } })).toEqual(['○', '1 comment']);
    expect(said({ facts: { ...clear, mergeability: 'UNKNOWN' } })).toEqual(['○', 'merge unknown']);
    for (const [status, mark, word] of [['DRAFT', '○', 'draft'], ['BLOCKED', '○', 'blocked'], ['BEHIND', '○', 'behind base'], ['UNKNOWN', '○', 'merge unknown'], ['DIRTY', '×', 'conflicts']] as const) expect(said({ facts: { ...clear, mergeStateStatus: status } })).toEqual([mark, word]);
    expect(said({ facts: { ...clear, checksTruncated: true } })).toEqual(['○', 'more to read']);
    expect(said({ facts: { ...clear, commentsTruncated: true, unresolvedComments: facts.unresolvedComments } })).toEqual(['○', '1+ comments']);
    expect(said({ state: 'waiting' })).toEqual(['○', 'approval']);
    expect(said({ state: 'waiting', facts: { ...clear, reviewDecision: 'CHANGES_REQUESTED' } })).toEqual(['×', 'changes asked']);
    expect(said({ state: 'waiting', readError: 'offline' })).toEqual(['○', 'unavailable']);
    expect(said({ fixing: '85', facts })).toEqual(['◐', 'fixing']);
    expect(said({ state: 'stopped' })).toEqual(['×', 'stopped']);
    expect(said({ readError: 'offline' })).toEqual(['○', 'unavailable']);
  });

  it('distinguishes unread status, no checks or comments, and a retained unavailable PR', () => {
    const item = pr({ number: 12, state: 'open', readError: 'offline' });
    const unread = boardOf(frameOf({ prs: [item] }), { focused: true }).rows.find((r) => r.id === '#12');
    if (unread === undefined) throw new Error('Unavailable PR lost its row');
    expect(unread.numbers?.map((cell) => cell.text)).toEqual(['GitHub unavailable: offline']);
    expect(unread.word.text).toBe('unavailable');
    expect(unread.title).toContain('#12 unavailable');
    expect(unread.body).toContain('GitHub unavailable: offline');
    const facts = { checks: [], reviewDecision: '', mergeability: 'UNKNOWN', mergeStateStatus: '', unresolvedComments: [], checksTruncated: false, commentsTruncated: false } as const;
    const empty = boardOf(frameOf({ prs: [{ ...item, readError: '', facts }] }), { focused: true }).rows.find((r) => r.id === '#12');
    expect(empty?.title).toBe('#12 · Add valtio as the state management layer');
    if (empty === undefined) throw new Error('Empty PR status lost its row');
    const line = textOf(paintModelRow('base', boardRowCells(empty, 90, { selected: true })));
    expect(line).toMatch(/^ ○ #12 +Add valtio as the state management layer +merge unknown$/u);
    expect(unread.mark.text).toBe('○');
    expect(empty.numbers?.[0]?.text).toBe('Checks: 0 passed, 0 failed, 0 running');
  });
});

// Task row 66: your name for a worker leads its board row's title, so a title cut short still says which one it is.
describe('a worker you named, on the board', () => {
  it('leads the title with the name, then what was asked', () => {
    const f = frameOf();
    const named = reduceTree(f.live.tree, ev({ type: 'task.renamed', taskId: '84', name: 'valtio' }));
    const title = (frame: FrameInput): string | undefined => boardOf(frame, { focused: false }).rows.find((r) => r.key === '84')?.title;
    expect(title({ ...f, live: { ...f.live, tree: named } })).toBe('valtio · Add valtio as the state management layer');
    expect(title(f)).toBe('Add valtio as the state management layer');
  });

  // Unnamed, Briefy's own work says what it does to whose (`ui/work-title.ts`), never the prompt it was given: the
  // retained row input (goal g193) dropped this title when it met main's.
  it('titles unnamed work by what it does, not by its prompt', () => {
    const f = frameOf();
    const filed = ev({ type: 'task.created', taskId: '91', brief: 'Fix what the review of task #84 found. Blockers:\n- one', compiled: null, origin: { kind: 'review', ref: '84' }, mode: 'implement' });
    const tree = [filed, started('91')].reduce(reduceTree, f.live.tree);
    expect(boardOf({ ...f, live: { ...f.live, tree } }, { focused: false }).rows.find((r) => r.key === '91')?.title).toBe('Fix review notes · Add valtio as the state management layer');
  });
});

// Task row 80: an agent's task stays `running` while its CLI is open, so the board said `working` over one asking you
// or at rest on its prompt — while the sidebar said so. It reads the sidebar's own reading now, the longest wait first.
describe('your own agents, on the board', () => {
  const opened = (taskId: string): readonly Stamped[] => [created(taskId, `agent ${taskId}`), ev({ type: 'task.started', taskId, workerId: `w${taskId}`, adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, room: true })];
  const said = (taskId: string, detail: string, at: number): Stamped => stamper(at)({ type: 'task.alert', taskId, kind: 'room', detail });
  const frame = (): FrameInput => {
    const crew = [
      ...opened('90'), said('90', 'working · editing the form', AT),
      ...opened('91'), said('91', 'idle · the form posts now', AT + 3 * SECOND),
      ...opened('92'), said('92', 'needs you · Allow an edit of src/form.ts?', AT + 2 * SECOND),
      ...opened('93'), said('93', 'idle · tests pass', AT + SECOND),
      ...opened('94'), said('94', 'not signed in · run /login', AT + 4 * SECOND),
      ...opened('95'), said('95', 'closed · its CLI was closed', AT + 5 * SECOND),
    ];
    const f = frameInput();
    return { ...f, live: { ...f.live, tree: crew.reduce(reduceTree, emptyTree()), now: AT + MINUTE } };
  };

  it('stands one asking you and one at its prompt under needs you, the longest waiting first in each', () => {
    expect(keys(frame())).toEqual(['needs you:92', 'needs you:94', 'needs you:93', 'needs you:91', 'running:90', 'running:95']);
    expect(needsYou(boardOf(frame(), { focused: false }))).toBe(4);
  });

  const rows = new Map(boardOf(frame(), { focused: false }).rows.map((r) => [r.key, r]));

  it('says what each needs, in its state’s own colour', () => {
    expect(rows.get('92')?.word).toEqual({ ink: 'warn', text: 'asks you' });
    expect(rows.get('94')?.word.text).toBe('asks you');
    expect(rows.get('93')?.word).toEqual({ ink: 't3', text: 'your turn' });
    expect(rows.get('92')?.body).toBe('needs you · Allow an edit of src/form.ts?');
  });

  it('keeps logical kinds and menus when the board uses its own glyphs', () => {
    expect(['92', '93', '90', '95'].map((k) => rows.get(k)?.mark.text)).toEqual(['◆', '◆', '●', markOf('closed').text]);
    expect(['92', '93', '90', '95'].map((k) => rows.get(k)?.kind)).toEqual(['asks', 'turn', 'working', 'closed']);
    // One whose CLI ended waits on nobody, and works no more: it says so, quietly, where it was `working`.
    expect(rows.get('95')?.word).toEqual({ ink: 't3', text: 'closed' });
  });

  it('moves one back to the end of its kind when it waits again', () => {
    const again = reduceTree(frame().live.tree, said('93', 'working · fixing a test', AT + 5 * SECOND));
    const back = reduceTree(again, said('93', 'idle · fixed', AT + 6 * SECOND));
    const f = frame();
    expect(keys({ ...f, live: { ...f.live, tree: back } })).toEqual(['needs you:92', 'needs you:94', 'needs you:91', 'needs you:93', 'running:90', 'running:95']);
  });
});

// The inspector names the sidebar's agent; model reports update usage without replacing that identity.
describe('the inspector metadata', () => {
  const headOf = (f: FrameInput, taskId: string): string => boardOf(f, { focused: false }).rows.find((r) => r.key === taskId)?.head.map((c) => c.text).join('') ?? '';
  const withEvents = (events: readonly Stamped[]): FrameInput => {
    const f = frameOf();
    return { ...f, live: { ...f.live, tree: events.reduce(reduceTree, f.live.tree) } };
  };
  const on = (model: string | null): Stamped => ev({ type: 'task.started', taskId: '90', workerId: 'w90', adapter: 'codex', cwd: '/w', rulesHash: '', cardHash: '', reason: '', light: false, model });

  it('names the agent before and after its worker reports a model', () => {
    const f = withEvents([created('90', 'add a settings page'), on('x-opus-5-5')]);
    expect(headOf(f, '90')).toBe('#90 · codex x-opus-5-5 · 13m');
    const reported = withEvents([created('90', 'add a settings page'), on('x-opus-5-5'), ev({ type: 'worker.usage', taskId: '90', workerId: 'w90', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 2, costUsd: 0, model: 'x-sonnet-5' })]);
    expect(headOf(reported, '90')).toBe('#90 · codex x-sonnet-5 · 13m');
    const named = { ...reported, fronts: { chosen: true, fronts: [], roles: [], workers: [{ id: 'codex', name: 'Code agent', mark: '', paid: '' }] } };
    expect(headOf(named, '90')).toBe('#90 · code a x-sonnet-5 · 13m');
    const row = boardOf(named, { focused: false }).rows.find((r) => r.key === '90');
    if (row === undefined) throw new Error('missing named worker row');
    expect(boardRowCells(row, 65, { selected: false }).map((cell) => cell.text)).toContain('code a');
  });

  const served = (model: string | null): Stamped => ev({ type: 'worker.usage', taskId: '90', workerId: 'w90', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 2, costUsd: 0, model });
  const retarget = (model: string, effort = ''): Stamped => ev({ type: 'worker.retargeted', taskId: '90', workerId: 'w90', model, effort });

  it('says a model no answer named as the one asked for', () => {
    expect(headOf(withEvents([created('90', 'add a settings page'), on('x-opus-5-5'), served(null)]), '90')).toBe('#90 · codex x-opus-5-5 (asked for) · 13m');
  });

  it('names the served model again once a live switch has served a turn', () => {
    expect(headOf(withEvents([created('90', 'add a settings page'), on('x-opus-5-5'), retarget('gpt-6-astra'), served('gpt-6-astra'), served('x-sonnet-5')]), '90')).toBe('#90 · codex x-sonnet-5 · 13m');
  });

  // An effort-only retarget names the model the task is assigned (`task-switch.ts` emits `lease.model`): it starts no
  // switch, keeps one still pending, and leaves a served model that differs from the assignment on the head.
  it('lets an effort-only retarget neither start a switch nor drop a pending one', () => {
    const start = [created('90', 'add a settings page'), on('x-opus-5-5')];
    expect(headOf(withEvents([...start, retarget('x-opus-5-5', 'high'), served('x-sonnet-5')]), '90')).toBe('#90 · codex x-sonnet-5 · 13m');
    expect(headOf(withEvents([...start, served('x-sonnet-5'), retarget('x-opus-5-5', 'high'), served('x-sonnet-5')]), '90')).toBe('#90 · codex x-sonnet-5 · 13m');
    expect(headOf(withEvents([...start, retarget('gpt-6-astra'), retarget('gpt-6-astra', 'high'), served('x-opus-5-5')]), '90')).toBe('#90 · codex gpt-6-astra · 13m');
  });

  it('keeps agent identity without a model, and omits the agent when no worker exists', () => {
    expect(headOf(withEvents([created('90', 'add a settings page'), on(null)]), '90')).toBe('#90 · codex · 13m');
    expect(headOf(frameOf(), '84')).toBe('#84 · raw-op · 13m');
    expect(headOf(frameOf(), '50')).toBe('#50 · 13m');
  });

  it('sizes answers without building rows and refreshes options and plan identities independently', () => {
    const f = frameOf();
    const build = vi.spyOn(inspector, 'inspectorHead');
    const selected = (input: FrameInput) => boardOf(input, { focused: true }).rows.find((r) => r.key === '81');
    try {
      const before = selected(f);
      expect(before?.answers).toEqual(['my Chrome', 'no']);
      boardRoom(boardOf(f, { focused: true }), { x: 0, y: 0, w: 36, h: 40 });
      expect(build).not.toHaveBeenCalled();
      const changed = { ...f, question: { questionId: 'q1', taskId: '81', text: QUESTION, options: ['use the fixture', 'cancel'] } };
      expect(selected(changed)?.answers).toEqual(['use the fixture', 'cancel']);
      const plans = { '81': { by: 'w81', items: [{ text: 'test', state: 'doing' as const }] } };
      const planned = { ...changed, watched: { ...changed.watched, plans } };
      expect(selected(planned)?.read?.({ width: 34, id: 2, word: 0, selected: true }).steps).toEqual([{ text: 'test', state: 'doing' }]);
      const revised = { ...planned, watched: { ...planned.watched, plans: { '81': { ...plans['81'], items: [{ text: 'test', state: 'done' as const }] } } } };
      expect(selected(revised)?.read?.({ width: 34, id: 2, word: 0, selected: true }).steps).toEqual([{ text: 'test', state: 'done' }]);
    } finally { build.mockRestore(); }
  });

  it('keeps finished-task context and task spend in numbers, and the count alone where the window is not known', () => {
    const used = ev({ type: 'worker.usage', taskId: '90', workerId: 'w90', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 82_000, costUsd: 1.24, model: null });
    const windowed = ev({ ...used, costUsd: 0, window: 200_000 });
    const done = (...events: readonly Stamped[]): FrameInput => withEvents([created('90', 'add a settings page'), on(null), used, ...events, ev({ type: 'task.done', taskId: '90', summary: 'settings work', confidence: 1, workerId: 'w90' })]);
    const numbers = (input: FrameInput) => boardOf(input, { focused: false }).rows.find((r) => r.key === '90')?.numbers?.map((c) => c.text).join('');
    expect(headOf(done(windowed), '90')).toBe('#90 · codex · 0m');
    expect(numbers(done(windowed))).toBe('context 41%  $1.24');
    expect(numbers(done())).toBe('context 82k  $1.24');
  });

  // Dependable, part 15: the row reads the tokens its watch counted over every run — the
  // watch's own total kept on the row, so a resume's spend is on it too. Before a leg spends, nothing is said, never 0.
  it("shows a row's lifetime tokens, live as its watch keeps it", () => {
    const wire = { ...boardRow(0, 'running'), tokensSpent: 1_234_567 };
    const f = scaleFrame([wire]);
    const budget = (input: FrameInput) => boardOf(input, { focused: false }).rows.find((r) => r.key === '1')?.facts?.find((fact) => fact.label === 'Tokens')?.value;
    expect(budget(f)).toBe('1.2M');
    const later = reduceTree(f.live.tree, ev({ type: 'task.row', taskId: '1', row: { ...wire, tokensSpent: 2_600_000 } }));
    expect(budget({ ...f, live: { ...f.live, tree: later } })).toBe('2.6M');
    // …by its label in the details, never a bare number on the short line beside the context (walk 3, 2026-11-28).
    expect(boardOf(f, { focused: false }).rows.find((r) => r.key === '1')?.numbers?.map((c) => c.text).join('') ?? '').not.toContain('1.2M');
    expect(boardOf(scaleFrame([boardRow(0, 'running')]), { focused: false }).rows[0]?.facts?.map((fact) => fact.label)).toEqual([]);
  });
});

// F-e33 case ledger: E33, src/evals/e33/run.ts.
// Original identity: e33/tasks/screen; borrowed sets/e3.jsonl, defaultLimit 1. No corpus row drives these checks.
// Destination: src/ui/screens/board-model.test.ts, under the describe below. Each kept case name is the exact
// original predicate label; its expectations record that predicate. The five controls live in keymap-board.test.ts.
// Removal reason for all eight: the same event reduction, live model, folding and real screen now run in Vitest.
// Shared original fixture: 12 tasks, eight failed/killed, waiting 10, selected 9, fold 3, widths 0/80;
// alternating codex/raw-openai, subagent tools, headroom 80%, context 20k steps, cost $0.1 steps, window 200k.
// The completed-crew twin appends all 12 original done events and clears waiting. Nothing else is retired.
// A stop of yours (`killed by you`) is no failure and leaves the red group (`live.ts factsOf`, its case in
// `ui/tree.test.ts`), so the eight end on a red check, and the last predicate is named for what it still holds: a failure.
describe('E33 screen (R11, pain 15, §4a S4)', () => {
  const events = Array.from({ length: 12 }, (_, i): Stamped[] => {
    const taskId = String(i + 1), workerId = `codex-${taskId}`;
    const stamp = (e: Record<string, unknown>, at = i): Stamped => asStamped(e, { seq: 0, at, repo: '' });
    return [
      stamp({ type: 'task.created', taskId, brief: `task ${taskId}`, compiled: null }),
      stamp({ type: 'task.started', taskId, workerId, adapter: i % 2 === 0 ? 'codex' : 'raw-openai', cwd: '/w', rulesHash: 'a', cardHash: 'b', reason: 'headroom 80%', light: false }),
      stamp({ type: 'worker.tool', id: '', taskId, workerId, name: 'searching the codebase', input: {}, parent: `sub-${taskId}` }),
      stamp({ type: 'worker.usage', taskId, workerId, usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, contextTokens: 20_000 * (i + 1), costUsd: 0.1 * (i + 1), model: null }),
      ...(i < 8 ? [stamp({ type: 'task.failed', taskId, message: 'verifier: test failed' }, i + 1)] : []),
    ];
  }).flat();
  const live: LiveInput = { tree: events.reduce(reduceTree, emptyTree()), waiting: new Set(['10']), stopping: new Set(), now: 12, selected: '9', repo: 'p-map', adapters: ['raw-openai', 'raw-ollama'] };
  const model = liveTasks(live);
  const screen = (width: number) => tasksScreen(foldGroups({ ...model, width }, 3)).rows;

  it('groups in order', () => {
    expect(model.groups.map((g) => g.group)).toEqual(['needs you', 'working', 'failed']);
  });
  it('needs-you row first', () => {
    expect(model.groups[0]?.tasks.map((t) => t.id)).toEqual(['10']);
    expect(model.groups.flatMap((g) => g.tasks.filter((t) => t.focused).map((t) => t.id))).toEqual(['9']);
    expect(screen(0).filter((r) => r.surface === 'focus').map((r) => r.hit)).toEqual([{ kind: 'task', id: '9' }]);
  });
  it('terminal folded', () => {
    const failed = foldGroups(model, 3).groups.find((g) => g.group === 'failed');
    expect(failed?.tasks.map((t) => t.id)).toEqual(['1', '2', '3']);
    expect(failed?.note.map((cell) => cell.text).join('')).toContain('5 more');
  });
  it('a failed task is never drawn as done', () => {
    expect(model.groups.filter((g) => g.group === 'done' || g.group === 'ready')).toEqual([]);
    expect(model.groups.find((g) => g.group === 'failed')?.tasks.map((t) => t.id)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  });
  it('and a finished crew is one folded group', () => {
    const done = Array.from({ length: 12 }, (_, i): Stamped => ({ type: 'task.done', taskId: String(i + 1), summary: 'did it', confidence: 1, workerId: `codex-${String(i + 1)}`, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 0, at: i + 1, repo: '' }));
    const quiet = liveTasks({ ...live, tree: [...events, ...done].reduce(reduceTree, emptyTree()), waiting: new Set() });
    expect(foldGroups(quiet, 3).groups.map((g) => [g.group, g.tasks.length])).toEqual([['ready', 3]]);
  });
  it('the model on the row, the context under it, the spend at the right', () => {
    const drawn = screen(0).filter((r) => r.hit?.kind === 'task' && r.hit.id === '9').map(textOf);
    expect(drawn[0]).toMatch(/codex.*\$/u);
    expect(drawn[1]).toContain('context');
  });
  it('the reason shown while idle', () => {
    expect(screen(0).map(textOf).join('\n')).toContain('headroom 80%');
  });
  it('every row fits a narrow terminal', () => {
    const rows = screen(80);
    expect(rows.filter((r) => r.hit?.kind === 'task').length).toBeGreaterThan(0);
    for (const row of rows) expect(textOf(row).length).toBeLessThanOrEqual(80);
  });
});

// Investigations, a goal's tasks and jobs Briefy asked again itself after a restart are not under needs you: none of
// them is anything of the user's to do.
it('keeps out of needs you what waits on nobody: an investigation, a goal’s task, a job Briefy asked again itself', () => {
  const finished = (taskId: string): Stamped => ev({ type: 'task.done', taskId, summary: 'ok', confidence: 1, workerId: `w${taskId}` });
  const crew: readonly Stamped[] = [
    ...run('90', 'land this on main'), finished('90'),
    created('91', 'find why the cache misses', 'investigate'), started('91'), finished('91'),
    ...run('92', 'add the middleware'), ev({ type: 'goal.approved', goalId: 'g1', taskIds: ['92'] }), finished('92'),
    ...run('93', 'review the change'), ev({ type: 'task.failed', taskId: '93', message: LEFT_BEHIND }),
    ...run('94', 'the page never loads'), ev({ type: 'task.failed', taskId: '94', message: 'it broke' }),
  ];
  const f = frameInput();
  const board = boardOf({ ...f, live: { ...f.live, tree: crew.reduce(reduceTree, emptyTree()) } }, { focused: false });
  expect(board.rows.filter((r) => r.section === 'needs you').map((r) => r.key).sort()).toEqual(['90', '94']);
  // An empty branch has nothing in it to merge; a count of no files alone may be a lock file's change.
  const waiting = (unchanged: { readonly unchanged?: true }): readonly string[] => {
    const row = ev({ type: 'task.row', taskId: '90', row: { ...boardRow(90, 'done'), change: { added: 0, removed: 0, files: 0 }, ...unchanged } });
    return boardOf({ ...f, live: { ...f.live, tree: [...crew, row].reduce(reduceTree, emptyTree()) } }, { focused: false }).rows.filter((r) => r.section === 'needs you').map((r) => r.key).sort();
  };
  expect([waiting({ unchanged: true }), waiting({})]).toEqual([['94'], ['90', '94']]);
});

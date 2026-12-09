// A pane cursor and its lazy file reader must agree about which finding is selected.
import { expect, it } from 'vitest';
import { fakeClient } from '../evals/frame-fixture.js';
import { hunksParams } from '../core/rpc.js';
import { boardLocalTo, DIFF_PANE, dropTab, focusPane, newTab, selectBoardTab, selectedIn, tabOf, workerOfTab } from '../ui/cockpit-tree.js';
import { NO_KEYS, routeKey } from '../ui/keymap.js';
import { openDiff } from '../ui/derive.js';
import { cockpitFrom } from '../ui/screens/cockpit-live.js';
import { besidePane } from '../ui/screens/cockpit.js';
import { layout } from '../ui/screens/layout.js';
import { boardEffect } from './board-fetch.js';
import { stand, taskStarted } from './loop-fixture.js';
import { asStamped } from '../core/events.js';
import { leftPlace } from './attach.js';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const findings = [
  { path: 'nit.ts', line: 1, severity: 'nit', claim: 'Nit finding.' },
  { path: 'old.ts', line: 1, severity: 'blocker', claim: 'Old finding.', superseded: 'fixed' },
  { path: 'blocking.ts', line: 1, severity: 'must-fix', claim: 'Blocking finding.' },
];

/** The side pane's words, as a 160x44 screen draws them. */
const paneWords = (s: ReturnType<typeof stand>['s']): string => {
  const view = cockpitFrom(s.frame());
  const pane = besidePane(view, layout(160, 44, view.geometry).diff);
  return pane === null ? '' : pane.lines.slice(0, pane.lines.length).flat().map((c) => c.text).join(' ').replace(/\s+/gu, ' ');
};

const readingTask = (tab: 'changes' | 'review', answer: (file: string | undefined) => unknown, refuse?: (file: string | undefined) => string | null) => {
  const fake = fakeClient(
    (_method, params) => answer(hunksParams.parse(params).file),
    (_method, params) => refuse?.(hunksParams.parse(params).file) ?? null,
  );
  const { s } = stand({ size: { cols: 160, rows: 44 }, props: { client: fake.client } });
  for (const event of taskStarted({ taskId: '60', workerId: 'w60', repo: '/demo', brief: 'Review the change' })) s.event(event);
  s.patch({ selected: '60', cockpit: focusPane(selectBoardTab(selectedIn(s.state().ui.cockpit, '60'), tab), DIFF_PANE) });
  const run = boardEffect(s, { client: fake.client, changed: () => undefined });
  const words = (): string => paneWords(s);
  return { s, run, words, fake };
};

const pendingReads = ['whole', 'file'] as const;
const delayedTask = async (pending: typeof pendingReads[number]) => {
  let finish: ((value: unknown) => void) | undefined;
  const h = readingTask('changes', (file) => (pending === 'whole' ? file === undefined : file !== undefined)
    ? new Promise((resolve) => { finish = resolve; })
    : { hunks: [], files: [{ file: 'late.ts', added: 1, removed: 0 }] });
  h.run();
  await tick();
  h.run();
  return { ...h, id: tabOf(h.s.state().ui.cockpit).id, finish: (value: unknown): void => {
    if (finish === undefined) throw new Error('no pending diff read');
    finish(value);
  } };
};

const startOtherTask = (s: ReturnType<typeof readingTask>['s']): void => {
  for (const event of taskStarted({ taskId: '61', workerId: 'w61', repo: '/demo', brief: 'Other tab' })) s.event(event);
};

it('keeps a failed lazy read local to its file across completed task pane switches', async () => {
  const { s, run, words, fake } = readingTask('changes', (file) => file === undefined
    ? { hunks: [], files: ['broken.ts', 'available.ts'].map((file) => ({ file, added: 1, removed: 0 })), findings: ['broken.ts', 'available.ts'].map((path) => ({ path, line: 1, severity: 'must-fix', claim: `Finding in ${path}.` })) }
    : { hunks: [{ index: 0, file, added: 1, removed: 0, at: 1, lines: ['+const available = true;'] }] },
  (file) => file === 'broken.ts' ? 'file disappeared' : null);
  const expectAvailable = (): void => {
    expect(words()).toContain('const available = true;');
    expect(words()).not.toContain('file disappeared');
  };
  s.event(asStamped({ type: 'task.done', taskId: '60', workerId: 'w60', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: 'work', firstDone: true, reviewOf: null }, { seq: 10, at: 10, repo: '/demo' }));
  run();
  await tick();
  run();
  await tick();
  expect(words()).toContain('file disappeared');
  s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { selected: 'available.ts' }) });
  run();
  await tick();
  expectAvailable();
  s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'review') });
  run();
  expect(words()).toContain('Finding in broken.ts.');
  expect(words()).toContain('file disappeared');
  const move = routeKey(s.keyContext('', { ...NO_KEYS, downArrow: true })).find((c) => c.type === 'patch');
  if (move?.type !== 'patch') throw new Error('review did not move past the unread file');
  s.patch(move.patch);
  run();
  expect(words()).toContain('Finding in available.ts.');
  expectAvailable();
  s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'changes') });
  s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { selected: 'broken.ts' }) });
  run();
  expect(words()).toContain('file disappeared');
  for (const whole of [true, false]) {
    const expand = routeKey(s.keyContext('', { ...NO_KEYS, return: true })).find((c) => c.type === 'patch');
    if (expand?.type !== 'patch') throw new Error('Changes did not toggle its whole diff');
    s.patch(expand.patch);
    run();
    expect(s.state().ui.cockpit.tabs[0]?.boardLocal?.changes?.whole).toBe(whole);
    expect(words()).toContain('file disappeared');
  }
  expect(fake.asked.map((a) => a.params)).toEqual([{ taskId: '60' }, { taskId: '60', file: 'broken.ts' }, { taskId: '60', file: 'available.ts' }]);
});

it('reads Changes and the blocking-first finding together, then moves through their held code', async () => {
  let current = findings;
  const { s, run, words, fake } = readingTask('review', (file) => file === undefined
    ? { hunks: [], files: current.map((f) => ({ file: f.path, added: 1, removed: 0 })), findings: current }
    : { hunks: [{ index: 0, file, added: 1, removed: 0, at: 1, lines: [`+code in ${file}`] }] });
  run();
  await tick();
  run();
  await tick();
  expect(fake.asked.map((a) => a.params)).toEqual([{ taskId: '60' }, { taskId: '60', file: 'nit.ts' }, { taskId: '60', file: 'blocking.ts' }]);
  expect(words()).toContain('code in blocking.ts');
  const move = routeKey(s.keyContext('', { ...NO_KEYS, downArrow: true })).find((c) => c.type === 'patch');
  if (move?.type !== 'patch') throw new Error('the finding cursor did not move');
  s.patch(move.patch);
  run();
  await tick();
  expect(fake.asked).toHaveLength(3);
  expect(words()).toContain('code in nit.ts');
  expect(words()).not.toContain('Old finding.');
  // A revision can remove findings while the tab is hidden. Its clamped cursor must also drive lazy reads.
  current = [{ path: 'remaining.ts', line: 1, severity: 'nit', claim: 'Remaining finding.' }];
  const tree = s.state().tree;
  const task = tree.tasks['60'];
  if (task === undefined) throw new Error('missing review task');
  s.set({ tree: { ...tree, tasks: { ...tree.tasks, '60': { ...task, state: 'done' } } } });
  s.patch({ cockpit: boardLocalTo(s.state().ui.cockpit, { selected: '9' }) });
  run();
  await tick();
  run();
  await tick();
  expect(words()).toContain('code in remaining.ts');
  expect(fake.asked.filter((a) => hunksParams.parse(a.params).file === 'remaining.ts')).toHaveLength(1);
});

it.each([null, 'missing'])('resets hidden project cursors when the implicit subject changes with boardAt %s', (boardAt) => {
  const { s } = stand({ size: { cols: 160, rows: 44 } });
  for (const event of taskStarted({ taskId: '60', workerId: 'w60', repo: '/demo', brief: 'First task' })) s.event(event);
  s.patch({ boardAt, diffPin: 'on' });
  s.patch({ cockpit: boardLocalTo(selectBoardTab(s.state().ui.cockpit, 'changes'), { selected: 'old.ts', top: 8 }) });
  s.patch({ cockpit: selectBoardTab(s.state().ui.cockpit, 'board') });
  expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('60');
  for (const event of taskStarted({ taskId: '61', workerId: 'w61', repo: '/demo', brief: 'New task' })) s.event(event);
  s.patch({ cockpit: { ...s.state().ui.cockpit, boardView: { query: 'New task' } } });
  expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('61');
  expect(s.state().ui.cockpit.briefy.boardLocal).toEqual({});
});

it('drops a delayed board answer after attaching again, including to the same project', async () => {
  let answer: ((value: unknown) => void) | undefined;
  const fake = fakeClient(() => new Promise((resolve) => { answer = resolve; }));
  const { s } = stand({ size: { cols: 160, rows: 44 }, props: { client: fake.client } });
  for (const event of taskStarted({ taskId: '60', workerId: 'w60', repo: '/demo', brief: 'Old attachment' })) s.event(event);
  s.patch({ selected: '60' });
  const run = boardEffect(s, { client: fake.client, changed: () => undefined });
  run();
  expect(fake.asked.map((a) => a.params)).toEqual([{ taskId: '60' }]);
  s.reattach({ ...s.props, board: [] });
  answer?.({ hunks: [{ index: 0, file: 'stale.ts', added: 1, removed: 0, at: 1, lines: ['+stale code'] }] });
  await tick();
  expect(s.state().extra.diff).toBeNull();
  expect(s.state().extra.boardReads).toEqual({});
});

it('releases obsolete readers across N subjects and revisions while preserving valid hidden readers', async () => {
  const pending: ((value: unknown) => void)[] = [];
  let delay = false;
  const { s, run, fake, words } = readingTask('changes', () => delay ? new Promise((resolve) => { pending.push(resolve); }) : { hunks: [] });
  const tasks = Array.from({ length: 24 }, (_, i) => String(i + 60));
  for (const taskId of tasks.slice(1)) {
    for (const event of taskStarted({ taskId, workerId: `w${taskId}`, repo: '/demo', brief: `Change ${taskId}` })) s.event(event);
  }
  for (let revision = 0; revision < 4; revision += 1) {
    for (const taskId of tasks) {
      s.patch({ selected: taskId });
      run();
      await tick();
      expect(s.state().extra.diff).toMatchObject({ taskId, hunks: [] });
    }
    expect(run.readers()).toBe(tasks.length);
    expect(run.counts()).toEqual({ entries: tasks.length, answers: tasks.length, drawn: 0 });
    expect(words()).toContain('no changes');
    const calls = fake.asked.length;
    s.patch({ selected: '60' });
    run();
    expect(s.state().extra.diff).toMatchObject({ taskId: '60', hunks: [] });
    expect(fake.asked).toHaveLength(calls);
    s.set({ size: { cols: 161 + revision, rows: 44 } });
    run();
    expect(run.readers()).toBe(1);
    await tick();
  }
  const tree = s.state().tree;
  const expectReleased = (): void => {
    expect({ readers: run.readers(), ...run.counts(), diff: s.state().extra.diff, boardReads: s.state().extra.boardReads })
      .toEqual({ readers: 0, entries: 0, answers: 0, drawn: 0, diff: null, boardReads: {} });
  };
  const invalidate = (): void => {
    s.set({ tree: { ...tree, tasks: {}, order: [] } });
    run();
    expectReleased();
  };
  s.patch({ selected: null });
  invalidate();
  s.set({ tree });
  delay = true;
  for (const taskId of tasks) {
    s.patch({ selected: taskId });
    run();
  }
  expect(pending).toHaveLength(tasks.length);
  expect(run.readers()).toBe(tasks.length);
  invalidate();
  for (const finish of pending) finish({ hunks: [] });
  await tick();
  expectReleased();
});

it.each(['closed', 'retargeted'] as const)('prunes N %s-tab payloads from current and cached state while restoring the remaining tab without calls', async (change) => {
  const { s, run, fake } = readingTask('changes', () => ({ hunks: [] }));
  run();
  await tick();
  const first = s.state().extra.diff;
  const firstId = tabOf(s.state().ui.cockpit).id;
  const closed: string[] = [];
  for (let i = 0; i < 24; i += 1) {
    const taskId = String(61 + i);
    for (const event of taskStarted({ taskId, workerId: `w${taskId}`, repo: '/demo', brief: `Tab ${taskId}` })) s.event(event);
    s.patch({ selected: taskId, cockpit: selectBoardTab(selectedIn(newTab(s.state().ui.cockpit), taskId), 'changes') });
    closed.push(tabOf(s.state().ui.cockpit).id);
    run();
    await tick();
  }
  expect(Object.keys(s.state().extra.boardReads ?? {})).toHaveLength(closed.length + 1);
  s.set({ places: { '/demo': leftPlace(s.state(), s.frame()) } });
  const calls = fake.asked.length;
  const changeTab = (id: string, i: number): void => {
    const cockpit = s.state().ui.cockpit;
    const at = cockpit.tabs.findIndex((tab) => tab.id === id);
    const taskId = String(85 + i);
    if (change === 'retargeted') {
      for (const event of taskStarted({ taskId, workerId: `w${taskId}`, repo: '/demo', brief: `Replacement ${taskId}` })) s.event(event);
    }
    const next = change === 'closed' ? dropTab(cockpit, at) : selectBoardTab(selectedIn({ ...cockpit, front: false, at }, taskId), 'board');
    s.patch({ cockpit: next, selected: workerOfTab(next) });
  };
  for (const [i, id] of closed.entries()) {
    changeTab(id, i);
    run();
    expect(s.state().extra.boardReads?.[id]).toBeUndefined();
    expect(s.state().places['/demo']?.cache.boardReads?.[id]).toBeUndefined();
  }
  s.patch({ cockpit: { ...s.state().ui.cockpit, front: false, at: 0 }, selected: '60' });
  run();
  expect(s.state().extra.boardReads).toEqual({ [firstId]: first });
  expect(s.state().places['/demo']?.cache.boardReads).toEqual({ [firstId]: first });
  expect(s.state().places['/demo']?.cache.diff).toBeNull();
  expect(s.state().extra.diff).toBe(first);
  expect(fake.asked).toHaveLength(calls);
});

it.each(pendingReads)('routes a late %s reply to the open tab without recreating its closed source tab', async (pending) => {
  const answer = { hunks: [{ index: 0, file: 'late.ts', added: 1, removed: 0, at: 1, lines: ['+late change'] }] };
  const { s, run, fake, words, finish } = await delayedTask(pending);
  const closedId = tabOf(s.state().ui.cockpit).id;
  const opened = selectBoardTab(selectedIn(newTab(s.state().ui.cockpit), '60'), 'changes');
  s.patch({ cockpit: dropTab(opened, 0), selected: '60' });
  const calls = fake.asked.length;
  run();
  expect(fake.asked).toHaveLength(calls);
  finish(answer);
  await tick();
  expect(s.state().extra.boardReads?.[closedId]).toBeUndefined();
  expect(s.state().extra.boardReads?.[tabOf(s.state().ui.cockpit).id]?.hunks).toEqual(answer.hunks);
  expect(words()).toContain('late change');
  run();
  expect(fake.asked).toHaveLength(calls);
});

it.each(pendingReads.flatMap((pending) => [false, true].flatMap((closed) => [false, true].map((hidden) => ({ pending, closed, hidden })))))
('routes a late $pending project reply only while its source tab stays open (closed=$closed, hidden=$hidden)', async ({ pending, closed, hidden }) => {
  const { s, run, finish, id } = await delayedTask(pending);
  const other = { taskId: '61', hunks: [] };
  if (hidden) {
    startOtherTask(s);
    const cockpit = selectedIn(newTab(s.state().ui.cockpit), '61');
    s.patch({ cockpit, selected: '61' });
    s.setExtra((x) => ({ ...x, diff: other, boardReads: { ...x.boardReads, [tabOf(cockpit).id]: other } }));
  }
  if (closed) {
    const cockpit = dropTab(s.state().ui.cockpit, 0);
    s.patch({ cockpit, selected: workerOfTab(cockpit) });
  }
  s.reattach({ ...s.props, repo: '/other', board: [] });
  run();
  const hunks = [{ index: 0, file: 'late.ts', added: 1, removed: 0, at: 1, lines: ['+late project change'] }];
  finish({ hunks });
  await tick();
  expect(s.state().extra.diff).toBeNull();
  const cache = s.state().places['/demo']?.cache;
  if (cache === undefined) throw new Error('missing project cache');
  if (closed) {
    expect(cache.diff).toEqual(hidden ? other : null);
    expect(cache.boardReads?.[id]).toBeUndefined();
  } else {
    expect(cache.diff).toMatchObject({ hunks });
    expect(cache.boardReads?.[id]).toMatchObject({ hunks });
  }
  expect(run.readers()).toBe(0);
  expect(run.counts()).toEqual({ entries: 0, answers: 0, drawn: 0 });
});

it.each(pendingReads.flatMap((pending) => [false, true].map((held) => ({ pending, held }))))
('refuses a late $pending project reply after its open tab changes subject (held=$held)', async ({ pending, held }) => {
  const { s, run, finish, id } = await delayedTask(pending);
  startOtherTask(s);
  s.patch({ selected: '61' });
  const diff = held ? { taskId: '61', hunks: [] } : null;
  s.setExtra((x) => ({ ...x, diff, boardReads: diff === null ? {} : { [id]: diff } }));
  s.reattach({ ...s.props, repo: '/other', board: [] });
  run();
  const before = s.state().places['/demo']?.cache;
  finish({ hunks: [{ index: 0, file: 'late.ts', added: 1, removed: 0, at: 1, lines: ['+old subject'] }] });
  await tick();
  expect(s.state().places['/demo']?.cache).toEqual(before);
  expect(s.state().places['/demo']?.cache.boardReads?.[id]).toEqual(diff ?? undefined);
});

it('resets project cursors when a pull request keeps its row key but changes task', () => {
  const { s } = stand({ size: { cols: 160, rows: 44 } });
  for (const taskId of ['60', '61']) {
    for (const event of taskStarted({ taskId, workerId: `w${taskId}`, repo: '/demo', brief: `Task ${taskId}` })) s.event(event);
  }
  const pr = { workId: '60', number: 12, url: 'https://example.test/pull/12', base: 'main', branch: 'retry-fix', state: 'open' as const, fixing: '' };
  s.setExtra((x) => ({ ...x, prs: [pr] }));
  s.patch({ boardAt: '#12', diffPin: 'on' });
  s.patch({ cockpit: boardLocalTo(selectBoardTab(s.state().ui.cockpit, 'changes'), { selected: 'old.ts', top: 8 }) });
  expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('60');
  s.setExtra((x) => ({ ...x, prs: [{ ...pr, workId: '61' }] }));
  expect(s.state().ui.cockpit.briefy.boardLocal).toEqual({});
  expect(cockpitFrom(s.frame()).board?.subject?.opens).toBe('61');
});

// The first-run walk, 2026-11-28: a goal's done news names `/diff g1`, and its pane said `no changes yet · watching`
// over a branch of seven commits — a goal has no task row, and the pane read a change only for an id that has one.
/** `/diff g1` typed on a goal of one task, the pane read to rest: what it says, on a client answered as `fake` answers. */
const goalPane = async (fake: ReturnType<typeof fakeClient>, o: { readonly finished: boolean; /** The goal itself is done and waits on your merge: its own row is on the board. */ readonly ready?: true }): Promise<string> => {
  const { s } = stand({ size: { cols: 160, rows: 44 }, props: { client: fake.client } });
  for (const event of taskStarted({ taskId: '5', workerId: 'w5', repo: '/demo', brief: 'Add search' })) s.event(event);
  s.event(asStamped({ type: 'goal.approved', goalId: 'g1', taskIds: ['5'], planReceipt: 'goal-parts:x' }, { seq: 5, at: 5, repo: '/demo' }));
  if (o.finished) s.event(asStamped({ type: 'task.done', taskId: '5', workerId: 'w5', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: 'work', firstDone: true, reviewOf: null }, { seq: 10, at: 10, repo: '/demo' }));
  if (o.ready === true) s.event(asStamped({ type: 'goal.done', goalId: 'g1', summary: 'search added', done: 1, failed: 0, notes: 0, state: 'done' }, { seq: 11, at: 11, repo: '/demo' }));
  s.patch(openDiff(s.state().ui, 'g1'));
  const run = boardEffect(s, { client: fake.client, changed: () => undefined });
  const pass = async (): Promise<void> => { run(); await tick(); };
  await pass();
  await pass();
  return paneWords(s);
};

it('reads a goal’s change for `/diff <goal>`, though a goal has no task row', async () => {
  const asked: string[] = [];
  const words = await goalPane(fakeClient((_method, params) => {
    asked.push(hunksParams.parse(params).taskId);
    return { files: [{ file: 'src/search.js', added: 1, removed: 0 }], hunks: [{ index: 0, file: 'src/search.js', added: 1, removed: 0, at: 1, lines: ['+export const search = () => [];'] }] };
  }), { finished: false });
  expect(asked).toContain('g1');
  expect(words).toContain('search.js');
  expect(words).not.toContain('no changes yet');
});

// The repeat walk, 2026-11-28: with the goal done, its own row is on the board under needs you — a row that opens no
// worker — and `/diff g1` said `reading the diff…` for good: the read came back and was drawn for no subject.
it('draws a done goal’s change, with the goal’s own row waiting on the board', async () => {
  const SEARCH = { file: 'src/search.js', added: 1, removed: 0 };
  const words = await goalPane(fakeClient(() => ({ files: [SEARCH], hunks: [{ ...SEARCH, index: 0, at: 1, lines: ['+export const search = () => [];'] }] })), { finished: true, ready: true });
  expect([words.includes('search.js'), words.includes('reading the diff')]).toEqual([true, false]);
});

it('says why a finished goal’s change could not be read, rather than `watching` it', async () => {
  const words = await goalPane(fakeClient(() => null, () => 'goal g1 has no work yet'), { finished: true });
  expect(words).toContain('no diff — goal g1 has no work yet');
  expect(words).not.toContain('watching');
});

// 2026-09-25 (the owner's #83): a task on screen is read back from the store once per attachment, and what the
// socket brings while the read is out is neither lost nor drawn twice — whichever side of the answer the frame's
// batch folds it on.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { boardResult } from '../core/rpc.js';
import { boardRow } from '../evals/board-fixture.js';
import { emptyCockpit, tabOf, type Cockpit } from '../ui/cockpit-tree.js';
import { emptyWatched, pageShown, reduceWatched, type Watched } from '../ui/screens/live-worker.js';
import { streamPane } from '../ui/screens/stream-pane.js';
import { emptyTree, reduceTree, restoreTree, type Tree } from '../ui/tree.js';
import { taskChanges } from '../ui/tree-board.js';
import { timelineEffect } from './timeline-fetch.js';

const TASK = '83';
const tool = (seq: number, taskId = TASK): Stamped => ({ type: 'worker.tool', id: `c${String(seq)}`, taskId, workerId: 'w', name: 'Read', input: { file_path: `f${String(seq)}.ts` }, parent: null, seq, at: seq, repo: '/r' });

type St = ReturnType<Parameters<typeof timelineEffect>[0]['state']>;

/** The tab's one pane, and the rows it shows: a call a row, as the rooms below count them. */
const PANE = Object.keys(tabOf(emptyCockpit).panes)[0] ?? '';
const SHOWN = 10;
const paneOn = (c: Cockpit, subject: string | null, back: number): Cockpit => ({ ...c, tabs: c.tabs.map((t) => ({ ...t, panes: { ...t.panes, [PANE]: { subject, back } } })) });

/** A daemon that answers when told to, and a socket the test speaks into. */
const stand = (o: { readonly paned?: boolean } = {}) => {
  const listeners = new Set<(e: Stamped) => void>();
  const asked: string[] = [];
  const params: unknown[] = [];
  const said: string[] = [];
  const answers: { readonly method: string; readonly resolve: (r: Result<unknown, string>) => void }[] = [];
  const client = {
    call: (method: string, input?: unknown): Promise<Result<unknown, string>> => {
      asked.push(method);
      params.push(input);
      return new Promise((resolve) => answers.push({ method, resolve }));
    },
    onEvent: (l: (e: Stamped) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  let st: St = { tree: emptyTree(), attached: {}, attached_seq: 1, ui: { cockpit: o.paned === true ? paneOn(emptyCockpit, TASK, 0) : emptyCockpit, selected: TASK }, watched: emptyWatched };
  const answer = (r: Result<unknown, string>, method?: string): void => {
    const index = method === undefined ? 0 : answers.findIndex((a) => a.method === method);
    if (index >= 0) answers.splice(index, 1)[0]?.resolve(r);
  };
  const { run, ahead, held } = timelineEffect({
    client,
    state: () => st,
    setTree: (tree: Tree) => { st = { ...st, tree }; },
    setWatched: (watched: Watched) => { st = { ...st, watched }; },
    say: (text: string) => said.push(text),
    changed: () => undefined,
    rooms: (w: Watched) => ({ [PANE]: { total: (pageShown(w, TASK).calls[TASK] ?? []).length, shown: SHOWN } }),
    patch: (p: { readonly cockpit: Cockpit }) => { st = { ...st, ui: { ...st.ui, cockpit: p.cockpit } }; },
  });
  return {
    run,
    ahead,
    held,
    asked,
    params,
    said,
    answer: (value: unknown, method?: string) => { answer(ok(value), method); },
    fail: (error: string) => { answer(err(error), 'board.report'); },
    arrive: (e: Stamped) => { for (const l of listeners) l(e); },
    fold: (e: Stamped) => { st = { ...st, tree: reduceTree(st.tree, e), watched: reduceWatched(st.watched, e) }; },
    state: () => st,
    move: (patch: Partial<St>) => { st = { ...st, ...patch }; },
    leave: () => {
      st = { ...st, attached_seq: st.attached_seq + 1, watched: emptyWatched, ui: { cockpit: emptyCockpit, selected: null } };
      run();
    },
    select: (selected: string | null) => { st = { ...st, ui: { ...st.ui, selected } }; run(); },
  };
};

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const drawn = (w: Watched): readonly string[] => (w.calls[TASK] ?? []).map((s) => s.subject);
const released = { windows: 0, raw: 0, reads: 0, buffered: 0 };
// Every fold open (`ctrl+o`): a finished task's pane is its answer over its work folded to a line (2026-10-22), and these
// cases read the prose in that work.
const pane = (st: St): readonly string[] => streamPane({ tree: st.tree, watched: st.watched, taskId: TASK, now: 100, windowTokens: 200_000, waiting: null, still: true, to: 80, details: true }).rows.map((row) => row.map((cell) => cell.text).join(''));
const saved = (summary: string): string => JSON.stringify({ kind: 'report', summary });
// Current board fixtures deliberately omit bodies; legacy bodies must not prevent a canonical read either.
const restored = (report?: string, count = 1): Tree => restoreTree(boardResult.parse([
  ...Array.from({ length: count - 1 }, (_, i) => boardRow(i + 83, 'running')),
  { ...boardRow(82, 'done'), report, checkpoint: undefined, reported: true },
]));
const done: Stamped = { type: 'task.done', taskId: TASK, workerId: 'w82', summary: 'done', confidence: 1, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, seq: 3, at: 30, repo: '/r' };
const resume: Stamped = { type: 'task.resumed', taskId: TASK, seq: 4, at: 40, repo: '/r' };

const ignoredReport = async (s: ReturnType<typeof stand>, summary: string): Promise<void> => {
  s.answer(saved(summary), 'board.report');
  await settled();
  expect(s.state().tree.tasks[TASK]?.report).toBeNull();
};

describe('a pane read back from the store', () => {
  // 2026-10-24 (the owner: "Load ahead"): a worker opened from the board read its page at ⏎, 93-129 ms the first time.
  // A lit row's page is read before the ⏎, and the pane opens on it: no second call, and nothing that arrived between
  // lost.
  it.each(['worker', 'peek'] as const)('opens the %s on the page read ahead, with what arrived since, and asks the store once', async (view) => {
    const s = stand();
    s.select(null);
    s.ahead(TASK);
    s.answer([tool(1), tool(2)], 'task.timeline');
    await settled();
    s.arrive(tool(3));
    expect(s.state().watched.calls[TASK]).toBeUndefined();
    if (view === 'worker') s.select(TASK);
    else {
      s.move({ ui: { ...s.state().ui, cockpit: { ...s.state().ui.cockpit, boardView: { peek: TASK } } } });
      s.run();
    }
    await settled();
    expect(s.asked).toEqual(['task.timeline']);
    expect(drawn(s.state().watched)).toEqual(['f1.ts', 'f2.ts', 'f3.ts']);
    s.select(TASK);
    await settled();
    expect(s.asked).toEqual(['task.timeline']);
  });

  it.each([{ legacy: undefined, count: 2_000 }, { legacy: saved('Stale board body'), count: 20_000 }])('reads fresh canonical reports without scanning $count tasks (legacy body: $legacy)', async ({ legacy, count }) => {
    const s = stand();
    const base = restored(legacy, count);
    let scans = 0;
    const tree = { ...base, tasks: new Proxy(base.tasks, {
      ownKeys: (tasks) => { scans += 1; return Reflect.ownKeys(tasks); },
    }) };
    s.move({ tree });
    const before = s.state().tree.tasks[TASK];
    s.run();
    s.run();
    expect(s.asked).toEqual(['task.timeline', 'board.report']);
    expect(s.params).toEqual([{ taskId: TASK }, { id: TASK }]);
    // Canonical content may arrive before history containing an older report and genuine prose.
    s.answer(saved('Fresh canonical report'), 'board.report');
    await settled();
    expect(scans).toBe(0);
    expect(taskChanges(tree.tasks, s.state().tree.tasks)).toEqual([TASK]);
    expect(s.state().tree.tasks['84']).toBe(tree.tasks['84']);
    s.answer([tool(1), { type: 'worker.text', taskId: TASK, workerId: 'w82', text: saved('Old streamed report'), seq: 2, at: 2, repo: '/r' }, { type: 'worker.text', taskId: TASK, workerId: 'w82', text: 'Why Fresh canonical report matters.', seq: 3, at: 3, repo: '/r' }]);
    await settled();
    expect(s.state().tree.tasks[TASK]).toEqual({ ...before, report: saved('Fresh canonical report') });
    const first = pane(s.state()).join('\n');
    // One answer — the done card's (2026-10-22), the canonical report's words under it.
    expect(first.match(/Done in/gu)).toHaveLength(1);
    expect(first).toContain('Fresh canonical report');
    expect(first).toContain('Why Fresh canonical report matters.');
    expect(first).not.toContain('Old streamed report');
    // Reopening asks again even though this run already holds a saved body.
    s.select(null);
    s.select(TASK);
    s.answer(saved('Revised canonical report'), 'board.report');
    await settled();
    expect(pane(s.state()).join('\n')).toContain('Revised canonical report');
    expect(pane(s.state()).join('\n')).not.toContain('Fresh canonical report\n');
    s.run();
    expect(s.asked).toEqual(['task.timeline', 'board.report', 'task.timeline', 'board.report']);
  });

  it('drops report replies after resume, reattachment, metadata refresh or a newer request', async () => {
    const s = stand();
    s.move({ tree: restored() });
    s.run();
    expect(s.asked).toContain('board.report');
    s.answer([], 'task.timeline');
    s.fold(resume);
    await ignoredReport(s, 'Before resume');
    s.fold(done);
    s.run();
    s.move({ attached_seq: 2 });
    await ignoredReport(s, 'Departed attachment');
    s.run();
    s.move({ attached: {} });
    await ignoredReport(s, 'Before metadata refresh');
    s.run();
    s.select(null);
    s.select(TASK);
    await ignoredReport(s, 'Older request');
    s.answer(saved('Latest request'), 'board.report');
    await settled();
    expect(pane(s.state()).join('\n')).toContain('Latest request');
    s.fold({ type: 'task.started', taskId: TASK, workerId: 'w82', adapter: 'raw-openai', cwd: '/r', rulesHash: '', cardHash: '', reason: '', light: false, seq: 7, at: 70, repo: '/r' });
    expect(s.state().tree.tasks[TASK]?.report).toBeNull();
    expect(pane(s.state()).join('\n')).not.toContain('Latest request');
    s.run();
    s.fold({ ...done, seq: 8, at: 80 });
    s.run();
    s.answer(saved('Same worker, new run'), 'board.report');
    await settled();
    expect(pane(s.state()).join('\n')).toContain('Same worker, new run');
    expect(s.asked.filter((m) => m === 'board.report')).toHaveLength(6);
    expect(s.said).toEqual([]);
  });

  it.each([null, '', [], '{bad json', saved('')].map((body) => ({ body })))('keeps an empty pane readable and refuses unusable report replies (%j)', async ({ body }) => {
    const s = stand();
    s.move({ tree: restored() });
    s.run();
    s.answer([], 'task.timeline');
    s.answer(body, 'board.report');
    await settled();
    expect(pane(s.state())).toEqual(['nothing yet']);
    expect(s.said).toEqual(body === null || body === '' ? [] : [`#${TASK}'s report could not be read: invalid report response`]);
  });

  it('exposes report read failures without discarding the board row', async () => {
    const s = stand();
    s.move({ tree: restored() });
    const before = s.state().tree;
    s.run();
    s.fail('report storage unavailable');
    await settled();
    expect(s.said).toEqual([`#${TASK}'s report could not be read: report storage unavailable`]);
    expect(s.state().tree).toEqual(before);
  });

  it('refuses an empty report id before calling the canonical endpoint', () => {
    const s = stand();
    const tree = restoreTree([{ ...boardRow(0, 'done'), id: '' }]);
    s.move({ tree, ui: { ...s.state().ui, selected: '' } });
    s.run();
    expect(s.asked).toEqual(['task.timeline']);
    expect(s.said).toEqual(['Report could not be read: board.report needs {id}']);
  });

  it('reads each task on screen once per attachment', async () => {
    const s = stand();
    s.run();
    s.run();
    expect(s.asked).toEqual(['task.timeline']);
    s.answer([tool(1), tool(2)]);
    await settled();
    expect(drawn(s.state().watched)).toEqual(['f1.ts', 'f2.ts']);
    // A reconnect or a switch back is a new attachment with an empty timeline: it reads again.
    s.move({ attached_seq: 2, watched: emptyWatched });
    s.run();
    expect(s.asked).toEqual(['task.timeline', 'task.timeline']);
  });

  it('loses nothing that arrived while the read was out, and draws nothing twice', async () => {
    const s = stand();
    s.run();
    // The store was read at seq 11. Then 11 (written to the socket late) and 12 arrive; the batch folds 12 before
    // the answer lands and 11 after it.
    s.arrive(tool(11));
    s.arrive(tool(12));
    s.fold(tool(12));
    s.answer([tool(10), tool(11)]);
    await settled();
    s.fold(tool(11));
    s.fold(tool(13));
    expect(drawn(s.state().watched)).toEqual(['f10.ts', 'f11.ts', 'f12.ts', 'f13.ts']);
  });

  it('takes an answer that is not a list for no answer, not for an empty store', async () => {
    const s = stand();
    s.fold(tool(5));
    s.run();
    s.arrive(tool(6));
    s.fold(tool(6));
    s.answer(null);
    await settled();
    expect(drawn(s.state().watched)).toEqual(['f5.ts', 'f6.ts']);
  });

  it('drops an answer for an attachment the session has left', async () => {
    const s = stand();
    s.run();
    s.move({ attached_seq: 2 });
    s.answer([tool(1)]);
    await settled();
    expect(s.state().watched.calls[TASK]).toBeUndefined();
    expect(s.held()).toEqual(released);
  });

  it('releases every old attachment window and buffer, including untaken read-ahead', async () => {
    const s = stand();
    const ids = Array.from({ length: 24 }, (_, i) => String(i + 100));
    const cockpit: Cockpit = {
      ...emptyCockpit, front: true,
      tabs: ids.map((id) => ({ ...tabOf(emptyCockpit), id, panes: { [PANE]: { subject: id, back: 0 } } })),
    };
    s.move({ ui: { cockpit, selected: null } });
    for (const id of ids) {
      s.select(id);
      s.arrive(tool(21, id));
      s.answer(Array.from({ length: 20 }, (_, i) => tool(i + 1, id)));
      await settled();
    }
    expect(s.held()).toEqual({ windows: 24, raw: 504, reads: 0, buffered: 0 });
    s.ahead('ahead');
    s.arrive(tool(1, 'ahead'));
    s.select('pending');
    s.arrive(tool(1, 'pending'));
    expect(s.held()).toEqual({ windows: 24, raw: 504, reads: 2, buffered: 2 });
    s.leave();
    expect(s.held()).toEqual(released);
    for (const id of ids) s.arrive(tool(22, id));
    s.answer([tool(2, 'ahead')]);
    s.answer([tool(2, 'pending')]);
    await settled();
    expect(s.held()).toEqual(released);
    expect(s.state().watched).toBe(emptyWatched);
  });

  it('releases replaced selections and pending reads without losing live task facts', async () => {
    const s = stand();
    s.fold(tool(1));
    s.fold({ type: 'task.verified', taskId: TASK, passed: false, checks: [], seq: 2, at: 2, repo: '/r' });
    const live = s.state().watched;
    const ids = Array.from({ length: 32 }, (_, i) => String(i + 100));
    for (const id of ids) {
      s.select(id);
      s.arrive(tool(1, id));
      s.select(null);
    }
    expect(s.held()).toEqual(released);
    for (const id of ids) s.answer([tool(2, id)]);
    await settled();
    expect(s.state().watched.calls).toEqual({});
    expect(s.state().watched.verification).toBe(live.verification);
    expect(s.state().watched.tripped).toBe(live.tripped);
    for (const id of ids) {
      s.select(id);
      s.answer(Array.from({ length: 20 }, (_, k) => tool(k + 1, id)));
      await settled();
      s.fold({ type: 'worker.image', taskId: id, workerId: 'w', id: 'c1', png: 'picture', width: 1, height: 1, seq: 21, at: 21, repo: '/r' });
      expect(s.state().watched.calls[id]).toHaveLength(20);
      expect(s.state().watched.images[id]?.['c1']?.png).toBe('picture');
      s.select(null);
    }
    expect(s.held()).toEqual(released);
    expect(s.state().watched.calls).toEqual({});
    expect(Object.keys(s.state().watched.images)).toEqual(ids);
    s.select(TASK);
    s.answer([tool(1)]);
    await settled();
    const history = s.state().watched;
    s.select(null);
    expect(s.held()).toEqual(released);
    expect(s.state().watched.calls[TASK]).toBeUndefined();
    expect(s.state().watched.verification).toBe(history.verification);
    expect(s.state().watched.verification?.[TASK]?.verdict?.passed).toBe(false);
    s.select(TASK);
    expect(s.params.at(-1)).toEqual({ taskId: TASK });
    s.answer([tool(1), tool(3)]);
    await settled();
    expect(drawn(s.state().watched)).toEqual(['f1.ts', 'f3.ts']);
  });

  it('bounds buffered live events and drops completed read-ahead at its existing three-page limit', async () => {
    const s = stand();
    s.select(null);
    for (const id of ['1', '2', '3', '4']) {
      s.ahead(id);
      for (let seq = 1; seq <= 4_100; seq += 1) s.arrive(tool(seq, id));
      s.answer([]);
      await settled();
    }
    expect(s.held()).toEqual({ windows: 0, raw: 0, reads: 3, buffered: 12_000 });
    s.select('4');
    await settled();
    expect(s.asked).toHaveLength(4);
    expect(s.held()).toEqual({ windows: 1, raw: 4_000, reads: 2, buffered: 8_000 });
    expect(s.state().watched.calls['4']?.at(-1)?.subject).toBe('f4100.ts');
    s.leave();
    expect(s.held()).toEqual(released);
  });

  it('drops a resolved read whose history owner retires before its continuation', async () => {
    const s = stand();
    s.run();
    s.answer([tool(1)]);
    await Promise.resolve();
    s.select(null);
    s.select(TASK);
    await settled();
    expect([drawn(s.state().watched), s.held()]).toEqual([[], { ...released, reads: 1 }]);
    s.answer([tool(2)]);
    await settled();
    expect(drawn(s.state().watched)).toEqual(['f2.ts']);
    // The event subscription can see an owner leave before the frame's effects run.
    s.move({ ui: { cockpit: emptyCockpit, selected: null } });
    s.arrive(tool(3));
    expect(s.held()).toEqual(released);
    s.select(TASK);
    expect(s.asked).toHaveLength(3);
    s.answer([tool(4)]);
    await settled();
    expect(drawn(s.state().watched)).toEqual(['f4.ts']);
  });
});

describe('a pane paged back through its whole run (#1439)', () => {
  /** What the pane draws: the stretch it is paged to, else the live timeline. */
  const onPane = (w: Watched): readonly string[] => drawn(pageShown(w, TASK));
  const page = (from: number, to: number): readonly Stamped[] => Array.from({ length: to - from + 1 }, (_, k) => tool(from + k));
  const backOf = (s: ReturnType<typeof stand>): number => tabOf(s.state().ui.cockpit).panes[PANE]?.back ?? 0;
  /** The call at the screen's top row, and at its bottom one. */
  const shown = (s: ReturnType<typeof stand>): readonly (string | undefined)[] => {
    const calls = onPane(s.state().watched);
    return [calls[calls.length - SHOWN - backOf(s)], calls[calls.length - 1 - backOf(s)]];
  };
  /** Scrolled to the top of what the pane holds, or down to its foot, and the frame run. */
  const to = (s: ReturnType<typeof stand>, way: 'top' | 'foot'): void => {
    s.move({ ui: { ...s.state().ui, cockpit: paneOn(s.state().ui.cockpit, TASK, way === 'top' ? onPane(s.state().watched).length - SHOWN : 0) } });
    s.run();
  };
  const timelines = (s: ReturnType<typeof stand>): readonly unknown[] => s.params.filter((_, k) => s.asked[k] === 'task.timeline');
  /** A pane on a task whose store held a full page: a thousand calls, the newest. */
  const readPage = async (): Promise<ReturnType<typeof stand>> => {
    const s = stand({ paned: true });
    s.run();
    s.answer(page(2001, 3000));
    await settled();
    return s;
  };

  it('asks once a page with the oldest seq it holds, none after an empty page, keeps the row you read, and holds the window bounded', async () => {
    const s = await readPage();
    // A thousand calls read, the window holds four hundred rows of them: the newest two hundred.
    expect(onPane(s.state().watched)).toHaveLength(200);
    let asked = timelines(s).length;
    // Up through what was read: no ask, and the row at the top of what it held stays the row at the screen's top.
    for (let step = 0; step < 8; step += 1) {
      const top = onPane(s.state().watched)[0];
      to(s, 'top');
      expect(shown(s)[0]).toBe(top);
    }
    expect(timelines(s)).toHaveLength(asked);
    // At the top of what was read: one ask for the page before its oldest event, and none more while it is out.
    to(s, 'top');
    to(s, 'top');
    expect(timelines(s).slice(asked)).toEqual([{ taskId: TASK, before: 2001 }]);
    asked += 1;
    const top = onPane(s.state().watched)[0];
    s.answer(page(1001, 2000));
    await settled();
    expect(shown(s)[0]).toBe(top);
    expect(onPane(s.state().watched).length).toBeLessThanOrEqual(200);
    for (let step = 0; step < 10; step += 1) to(s, 'top');
    expect(timelines(s).slice(asked)).toEqual([{ taskId: TASK, before: 1001 }]);
    s.answer([]);
    await settled();
    expect(onPane(s.state().watched)[0]).toBe('f1001.ts');
    // The store said there is nothing older: no ask again.
    to(s, 'top');
    to(s, 'top');
    expect(timelines(s)).toHaveLength(asked + 1);
  });

  it('holds a paged window while live calls arrive, and steps back down to them at its live end', async () => {
    const s = await readPage();
    for (let step = 0; step < 3; step += 1) to(s, 'top');
    const held = onPane(s.state().watched);
    s.arrive(tool(3001));
    s.fold(tool(3001));
    // The pane holds the stretch you read; the timeline under it, which the live line reads, follows the worker.
    expect(onPane(s.state().watched)).toEqual(held);
    expect(drawn(s.state().watched).at(-1)).toBe('f3001.ts');
    for (let step = 0; step < 10 && s.state().watched.pages?.[TASK] !== undefined; step += 1) {
      const foot = onPane(s.state().watched).at(-1);
      to(s, 'foot');
      if (s.state().watched.pages?.[TASK] !== undefined) expect(shown(s)[1]).toBe(foot);
    }
    expect(s.state().watched.pages?.[TASK]).toBeUndefined();
    expect(onPane(s.state().watched).at(-1)).toBe('f3001.ts');
    expect(onPane(s.state().watched)).toHaveLength(200);
    expect(timelines(s)).toHaveLength(1);
  });

  it('keeps hidden pane state and restores pictures after closing and reopening', async () => {
    const s = await readPage();
    const pictures = (): readonly string[] => streamPane({
      tree: s.state().tree, watched: s.state().watched, taskId: TASK, now: 4000,
      windowTokens: 200_000, waiting: null, still: true, to: 80, images: 'kitty',
    }).pictures.flatMap((p) => p === null ? [] : [p.png]);
    for (let i = 0; i < 5; i += 1) s.fold({
      type: 'worker.image', taskId: TASK, workerId: 'w', id: `c${String(3000 - i)}`,
      png: `picture-${String(i)}`, width: 1, height: 1, seq: 3001 + i, at: 3001 + i, repo: '/r',
    });
    expect(Object.keys(s.state().watched.images[TASK] ?? {})).toEqual(['c2999', 'c2998', 'c2997', 'c2996']);
    expect(pictures()).toEqual(['picture-4', 'picture-3', 'picture-2', 'picture-1']);
    to(s, 'top');
    const before = s.state();
    const cockpit = before.ui.cockpit;
    s.move({ ui: { cockpit: { ...cockpit, front: true }, selected: null } });
    s.run();
    expect(s.held()).toEqual({ windows: 1, raw: 1_000, reads: 0, buffered: 0 });
    expect(s.state().watched).toBe(before.watched);
    s.move({ ui: { cockpit, selected: TASK } });
    s.run();
    expect(s.state().watched.pages?.[TASK]).toBe(before.watched.pages?.[TASK]);
    expect(backOf(s)).toBe(tabOf(cockpit).panes[PANE]?.back);
    expect(timelines(s)).toHaveLength(1);
    s.move({ ui: { cockpit: { ...cockpit, front: true, tabs: [] }, selected: null } });
    s.run();
    expect(s.held()).toEqual(released);
    const closed = s.state().watched;
    expect([closed.calls, closed.pages]).toEqual([{}, {}]);
    s.move({ ui: { cockpit: paneOn(cockpit, TASK, 0), selected: TASK } });
    s.run();
    expect(timelines(s)).toHaveLength(2);
    s.answer(page(2001, 3000));
    await settled();
    expect(pictures()).toEqual(['picture-4', 'picture-3', 'picture-2', 'picture-1']);
    expect(s.state().watched.images).toBe(before.watched.images);
    // Reattachment restores the project's immutable snapshot before its fresh timeline answers.
    s.move({ ...before, attached_seq: 2 });
    s.run();
    expect(s.state().watched).toBe(before.watched);
    expect(backOf(s)).toBe(tabOf(cockpit).panes[PANE]?.back);
    expect(s.held()).toEqual({ ...released, reads: 1 });
  });

  it.each(['attachment', 'closed', 'hidden', 'replaced'] as const)('drops older paging work after its pane is %s', async (way) => {
    const s = await readPage();
    for (let step = 0; step < 9; step += 1) to(s, 'top');
    expect(timelines(s).at(-1)).toEqual({ taskId: TASK, before: 2001 });
    const cockpit = s.state().ui.cockpit;
    if (way === 'attachment') s.leave();
    else s.move({ ui: { cockpit: { ...cockpit, front: true, tabs: way === 'closed' || way === 'replaced' ? [] : cockpit.tabs }, selected: null } });
    s.run();
    if (way === 'replaced') {
      s.move({ ui: { cockpit, selected: TASK } });
      s.run();
    }
    const before = s.state();
    s.answer(page(1001, 2000));
    await settled();
    expect(s.state()).toBe(before);
    expect(s.held().raw).toBe(way === 'hidden' ? 1_000 : 0);
    if (way === 'replaced') {
      s.answer(page(2001, 3000));
      await settled();
      expect(s.held()).toEqual({ windows: 1, raw: 1_000, reads: 0, buffered: 0 });
    }
  });
});

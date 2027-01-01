import { boardHandlers } from './board-list.js';
import { boardResult } from '../core/rpc.js';
import { z } from 'zod';
import { restRoom } from './rooms-api.js';
import { forRepo } from '../memory/store-repo.js';
// Rooms end to end on the harness (rooms P1b, task row 4): a real pool, a real checkout and its branch, the stand-in CLI
// behind the first CLI's own room flags — opened, left and come back to, resumed after its program dies, and `/done`
// held to the repo's own declared check, ending on the ready card.
import { describe, expect, it, vi } from 'vitest';
import { attempt, err, ok } from '../core/result.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitFiles, gitSync, headSha, screenText, tempDir, tempRepo, until } from '../workers/fixture.js';
import { capabilityNamed } from '../evals/kit.js';
import type { RoomDoor, TakenChat } from '../workers/adapter.js';
import * as roomFixture from '../workers/room-fixture.js';
import { chosenFile, meterFile, standInDoor } from '../workers/room-fixture.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { CLOSED_ROW } from '../core/words.js';
import { BACK, fileRoomTask, roomDone, roomReady, TAKE, type Read } from './room-done.js';
import { bootHarness, filedTask } from './fixture.js';
import { answerEvents, answerLease } from './model-fixture.js';
import * as verification from './verify.js';
import { taskIn } from '../memory/store.js';
import { emptyReport } from '../workers/report.js';
import { shortOfIdentity } from '../providers/models.js';

/** A finished room's row in `repo`. */
const roomRow = (h: ReturnType<typeof bootHarness>, repo: string): NonNullable<ReturnType<typeof taskIn>> => {
  const row = taskIn(h.store, filedTask(h, 'the room request', { state: 'done', repo, branch: 'fix/room' }));
  if (row === undefined) throw new Error('missing room');
  return row;
};

// With the take granted, a room takes a small change by itself only where what blocks it is known to be nothing.
describe('a room’s ready work under the take granted', () => {
  const NOTES = Array.from({ length: 12 }, (_, i) => ({ path: 'README.md', line: i + 1, severity: 'nit', claim: `note ${String(i + 1)}` }));
  /** `granted: false`: no take earned, so every case reaches the card, where its words are under test. */
  const ready = async (read: Read, o: { readonly granted: boolean } = { granted: true }): Promise<{ readonly said: readonly string[]; readonly asked: readonly string[] }> => {
    const repo = await tempRepo(), h = bootHarness(repo), said: string[] = [], asked: string[] = [];
    if (o.granted) grantTake({ store: h.store, repo }, 'test');
    const row = roomRow(h, repo);
    const asker = { ...h.asker, ask: (text: string) => { asked.push(text); return Promise.resolve(BACK); } };
    const checked = { passed: true, checks: [], report: emptyReport({ summary: 'the room claim', confidence: 1 }), changed: [] };
    await roomReady({ ...h, asker, repo, say: (_id, line) => said.push(line) }, row, { checked, read }, () => Promise.resolve());
    h.store.close();
    return { said, asked };
  };

  it.each([
    ['a must-fix past the twelve its event shows', { by: 'reviewer', findings: NOTES, blocking: 1, found: 13 }, '1 blocking'],
    ['a review that did not finish', { none: 'the review did not finish: the reviewer stopped', wanted: true }, 'not known to be clean: the review did not finish'],
    ['a review that could not read part of the change', { by: 'reviewer', findings: [], blocking: 0, unread: 'src/a.ts' }, 'not known to be clean'],
  ] as const)('asks on its card for %s, and takes nothing by itself', async (_, read, line) => {
    const { said, asked } = await ready(read);
    expect(said.some((s) => s.includes('by itself'))).toBe(false);
    expect(said.find((s) => s.startsWith('ready — '))).toContain(line);
    expect(asked).toHaveLength(1);
  });

  it('says the whole count on its card, with the ones it does not name', async () => {
    const { asked } = await ready({ by: 'reviewer', findings: NOTES, blocking: 1, found: 13 });
    expect(asked[0]).toContain('1 blocking');
    expect(asked[0]).toContain('…and 1 more — /review <task> reads them all');
  });

  it('says a full list of an older event as a floor', async () => {
    const { said, asked } = await ready({ by: 'reviewer', findings: NOTES, blocking: 0 }, { granted: false });
    expect(asked[0]?.split('\n').find((line) => line.startsWith('review by '))).toBe(`review by ${shortOfIdentity('reviewer')}: nothing blocks (12 or more noted)`);
    expect(said.some((line) => line.includes('by itself'))).toBe(false);
  });

  it('takes a small change by itself where the user switched the review off, saying that no review read it', async () => {
    const { said, asked } = await ready({ none: 'the review dial is off — /review on turns it on', wanted: false });
    expect(said[0]).toBe('checks passed · review: none — the review dial is off — /review on turns it on · small (0 lines) — taking it by itself, as you granted');
    expect(asked).toEqual([]);
  });
});

it('keeps a room with failed cleanup closed to new work until a retry confirms it', async () => {
  const close = vi.fn<() => Promise<void>>().mockRejectedValue(new Error('room process is still running'));
  const room: { phase: 'open' | 'closing' | 'ended'; lease: { worker: { close: typeof close } } } = { phase: 'open', lease: { worker: { close } } };
  const said = vi.fn();
  const failed = await restRoom(room, '1', said);
  expect(failed.ok ? '' : failed.error).toContain('room process is still running');
  expect(room.phase).toBe('closing');
  expect(said).not.toHaveBeenCalled();
  close.mockResolvedValue(undefined);
  expect((await restRoom(room, '1', said)).ok).toBe(true);
  expect(room.phase).toBe('ended');
  expect(said).toHaveBeenCalledTimes(1);
});

it.each([['no remote', false], ['an origin', true]] as const)('offers a pull request for ready room work only where one can go: %s', async (_, origin) => {
  const repo = await tempRepo(), h = bootHarness(repo);
  if (origin) gitSync(repo, ['remote', 'add', 'origin', repo]);
  const row = roomRow(h, repo);
  const said: string[] = [], offered: string[] = [];
  const asker = { ...h.asker, ask: (_text: string, options: readonly string[]) => { offered.push(...options); return Promise.resolve(BACK); } };
  const checked = { passed: true, checks: [], report: emptyReport({ summary: 'the room claim', confidence: 1 }), changed: [] };
  await roomReady({ ...h, asker, repo, say: (_id, line) => said.push(line) }, row, { checked, read: { none: 'the dial is off', wanted: false } }, () => Promise.resolve());
  expect([said.some((line) => line.includes('/pr ')), offered.includes('open a PR'), offered.includes(TAKE)]).toEqual([origin, origin, true]);
  h.store.close();
});

/** The stand-in's door, with `first` done before each program it starts. */
const opensAfter = (first: (room: Parameters<RoomDoor['open']>[1]) => void): { readonly mockRestore: () => void } => {
  const real = roomFixture.standInDoor;
  return vi.spyOn(roomFixture, 'standInDoor').mockImplementation((dir, capability) => {
    const made = real(dir, capability);
    return { ...made, open: (o, r) => { first(r); return made.open(o, r); } };
  });
};

/** How often a test reads a room's screen while it waits on a line there. */
const SCREEN_POLL_MS = 50;
import { grantTake } from './room-study.js';
import { CUT_OFF } from '../core/cut-off.js';
import { CLI, handingOver, helloed, oneRoom, opened, outOfQuota, roomsOn, typed, typedOn, WAIT_MS, wentOn, type Held } from './rooms-fixture.js';
import type { Rooms } from './rooms.js';
import { homeOf } from '../workers/room-homes.js';
import { roomWord } from '../workers/room-home.js';
import { onHost } from '../workers/jail-fixture.js';

/** `/done` on a room whose checkout now has the file the repo's checks want: the room closes and the file lands. */
const doneLands = async (h: Held, id: string): Promise<void> => {
  writeFileSync(join(h.row(id).worktree ?? '', 'hello.txt'), 'hi\n');
  expect((await h.rooms.done(id)).ok).toBe(true);
  const gone = await until(() => !h.rooms.has(id), WAIT_MS);
  expect(gone ? '' : h.row(id).lastAction).toBe('');
  expect(gitSync(h.repo, ['show', 'HEAD:hello.txt'])).toBe('hi');
};

/** The room's row comes to say `head` first. */
const says = async (h: Held, id: string, head: string): Promise<void> => {
  expect(await until(() => h.row(id).lastAction.startsWith(head), WAIT_MS)).toBe(true);
};

/** A room asked one thing: a session is written at its first prompt, and only a written one is taken up again. */
const askedOnce = async (answer: string): Promise<{ readonly h: Held; readonly id: string }> => {
  const h = await roomsOn(answer);
  return { h, id: await helloed(h) };
};

/** A room at its prompt, then left the way a person leaves its CLI: closed, and its row says so (2026-10-01). */
const leftRoom = async (answer: string): Promise<{ readonly h: Held; readonly id: string }> => {
  const { h, id } = await askedOnce(answer);
  typed(h, id, 'exit\r');
  await says(h, id, 'closed · its CLI was closed');
  return { h, id };
};

/** The room is back once `there` holds, and never said it failed to resume on the way. */
const backWhole = async (h: Held, id: string, there: () => boolean): Promise<void> => {
  expect(await until(there, WAIT_MS)).toBe(true);
  expect(h.row(id).lastAction).not.toContain('failed to resume');
};

/** `^A a` on a room that is not open: it comes back on its session. */
const reopens = async (rooms: Rooms, h: Held, id: string): Promise<void> => {
  expect(rooms.attach(id).ok).toBe(true);
  expect(await until(() => h.row(id).lastAction.includes('resumed'), WAIT_MS)).toBe(true);
};

const completionKept = (h: Held, id: string): void => {
  const events = h.store.events(id, 100, ['task.done']);
  if (!events.ok) throw events.error;
  const event = events.value[0];
  expect(event).toMatchObject({ workerId: h.row(id).workerId, completion: { head: gitSync(h.row(id).worktree ?? '', ['rev-parse', 'HEAD']), disposition: 'passing' } });
  if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('room completion missing');
  expect(h.store.findReceipt(event.completion.receipt)).toMatchObject({ ok: true, value: { name: 'task-completion' } });
};

/** Rooms with a second CLI beside the first, its door the stand-in's with what `also` puts in its place. */
const withDoor = async (also: (door: RoomDoor) => Partial<RoomDoor>): Promise<Held> => {
  const capability = capabilityNamed('raw-ollama', 'plan'), door = standInDoor(await tempDir(), capability);
  return roomsOn('', { also: [{ capability, spawn: () => { throw new Error('a room spawns no worker'); }, room: { ...door, ...also(door) } }] });
};

describe('a room of a CLI whose version decides whether it takes a key', () => {
  it('opens at the first try, before anything else read the version, where that version takes none', async () => {
    let takes = true;
    const h = await withDoor((door) => ({ login: { env: 'KEY', asks: 'a key', shape: /^k/u }, readsKey: () => takes, ready: () => { takes = false; return door.ready(); } }));
    expect((await h.rooms.open('raw-ollama')).ok).toBe(true);
    await h.close();
  });
});

describe('a room opened on a conversation of yours', () => {
  const taking = (copy: TakenChat['copy']): Promise<Held> =>
    withDoor(() => ({ take: ({ id }) => Promise.resolve(id === 'c-1' ? ok({ note: 'a copy of your conversation', copy }) : err('no conversation of yours by that id in this repo')) }));

  it('has the copy in its own home, under its own session, before its CLI starts, and says it is one', async () => {
    const copied: string[][] = [];
    const h = await taking((home, session) => { copied.push([home, session]); return Promise.resolve(ok(undefined)); });
    const heard: string[] = [];
    h.bus.subscribe((e) => { heard.push(JSON.stringify(e)); });
    const id = await h.rooms.open('raw-ollama', { chat: 'c-1' });
    if (!id.ok) throw new Error(id.error);
    expect(copied).toEqual([[homeOf(id.value), h.row(id.value).room]]);
    expect(heard.filter((e) => e.includes('a copy of your conversation')).length).toBeGreaterThan(0);
    await h.close();
  });

  it('files nothing for one that is not there, and starts no CLI where the copy failed', async () => {
    const h = await taking(() => Promise.resolve(err('your conversation could not be copied: disk full')));
    expect([await h.rooms.open('raw-ollama', { chat: 'c-9' }), await h.rooms.open(CLI, { chat: 'c-1' })]).toEqual([err('no conversation of yours by that id in this repo'), err('this CLI cannot open on a conversation of yours yet')]);
    expect(h.store.tasks()).toEqual(ok([]));
    expect(await h.rooms.open('raw-ollama', { chat: 'c-1' })).toEqual(err('your conversation could not be copied: disk full'));
    expect(h.store.tasks()).toMatchObject({ ok: true, value: [{ state: 'failed', worktree: null }] });
    await h.close();
  });
});

describe('a room', () => {
  it('files no room or created event when its repo stamp cannot commit', () => {
    const h = bootHarness('/room-repo');
    const stamped = vi.spyOn(h.store, 'updateTask').mockReturnValue(err(new Error('repo write refused')));
    try {
      expect(fileRoomTask(h, 'the room request')).toEqual(err('repo write refused'));
      expect(h.store.task('1')).toEqual(ok(null));
      expect(h.seen.filter((event) => event.type === 'task.created')).toEqual([]);
    } finally { stamped.mockRestore(); h.store.close(); }
  });

  it('keeps the separate commits asked for on the work it carries on', () => {
    const h = bootHarness('/room-repo');
    try {
      const from = h.store.addTask('add the helpers', 'implement');
      if (!from.ok) throw from.error;
      const event = { type: 'task.created', taskId: from.value, brief: 'add the helpers', compiled: null, commits: 'separate', seq: 9, at: taskIn(h.store, from.value)?.at ?? 0, repo: '' } as const;
      h.store.appendEvent(event);
      expect([fileRoomTask(h, 'the room', { id: from.value }).ok, fileRoomTask(h, 'another room').ok]).toEqual([true, true]);
      expect(h.seen.flatMap((e) => (e.type === 'task.created' ? [e.commits] : []))).toEqual(['separate', undefined]);
      // A request that cannot be read opens the room all the same, its commits kept and that said on it.
      const store = { ...h.store, events: () => err(new Error('disk I/O error')) };
      expect(fileRoomTask({ ...h, store }, 'a third room', { id: from.value }).ok).toBe(true);
      expect(h.seen.flatMap((e) => (e.type === 'task.created' ? [e.commits] : [])).at(-1)).toBe('separate');
      expect(h.seen.flatMap((e) => (e.type === 'task.alert' ? [e.detail] : []))).toEqual([expect.stringContaining('could not be read (disk I/O error)')]);
    } finally { h.store.close(); }
  });

  it('is closed at once, and not started again by itself, where it waits for a login', async () => {
    const said = 'it needs a login · send it again: fix the page', starts: string[] = [], alerts: string[] = [];
    const door = opensAfter((r) => { starts.push(r.session); void r.told({ kind: 'exit', code: null, said, waits: true }); });
    const h = await roomsOn(BACK);
    h.bus.subscribe((e) => { if (e.type === 'task.alert' && e.detail.startsWith(`${CLOSED_ROW} · ${said}`)) alerts.push(e.detail); });
    try {
      expect((await h.rooms.open(CLI)).ok).toBe(true);
      expect([alerts.length, starts.length]).toEqual([1, 1]);
      // Enter on its tab starts it again.
      expect(h.rooms.attach('1').ok).toBe(true);
      await expect.poll(() => starts.length).toBe(2);
    } finally {
      await h.close();
      door.mockRestore();
    }
  });

  // The holder lays out your skills before the CLI starts (`keeper-host.ts`), and says what it left out as the room's news.
  it('says on its row what its home was made ready without, and keeps it there once its CLI speaks', async () => {
    const said = 'your skill deploy comes without .env: the sandbox does not read them where they are kept';
    const door = opensAfter((r) => { void r.told({ kind: 'setup', said }); });
    let h: Held | undefined;
    try {
      h = await roomsOn(BACK);
      const alerts: string[] = [];
      h.bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'room') alerts.push(e.detail); });
      const id = await opened(h);
      expect([alerts.includes(said), h.row(id).lastAction]).toEqual([true, expect.stringMatching(/^idle.* · your skill deploy comes without \.env: /u)]);
    } finally {
      await h?.close();
      door.mockRestore();
    }
  });

  it('says what a tab waits for or lacks with each line of its row, until its news no longer does or it is closed', async () => {
    const programs: Parameters<RoomDoor['open']>[1][] = [];
    const door = opensAfter((r) => { if (programs.push(r) === 1) void r.told({ kind: 'setup', said: 'it starts', tab: 'starting' }); });
    let h: Held | undefined;
    try {
      h = await roomsOn(BACK);
      const tabs: unknown[] = [];
      h.bus.subscribe((e) => { if (e.type === 'task.alert' && e.kind === 'room') tabs.push(e.tab); });
      const id = await opened(h), { rooms, store, row } = h;
      const list = new Map(boardHandlers(store, row(id).repo ?? '', undefined, { pending: () => [], tab: rooms.tab })).get('board.list');
      const listed = async (): Promise<unknown> => z.object({ value: boardResult }).parse(await list?.(undefined)).value.find((r) => r.id === id)?.tab;
      const says = async (tab?: 'hook-off'): Promise<unknown> => { await programs.at(-1)?.told({ kind: 'setup', said: 'its news', tab }); return [tabs.at(-1), await listed()]; };
      expect([tabs[0], tabs.at(-1), await listed()], 'kept as its CLI speaks').toEqual(['starting', 'starting', 'starting']);
      expect([await says(), await says('hook-off')]).toEqual([[undefined, undefined], ['hook-off', 'hook-off']]);
      expect((await rooms.rest(id)).ok).toBe(true);
      expect([tabs.at(-1), await listed()], 'closed').toEqual([undefined, undefined]);
      expect(rooms.attach(id).ok).toBe(true);
      await expect.poll(() => programs.length).toBe(2);
      expect([tabs.at(-1), await listed()], 'opened again').toEqual([undefined, undefined]);
    } finally {
      await h?.close();
      door.mockRestore();
    }
  });

  it.each(['raw', 'scoped'] as const)('commits room completion with its filing repo through a %s store', async (scope) => {
    const repo = await tempRepo(), h = bootHarness(repo), base = headSha(repo);
    const store = scope === 'scoped' ? forRepo(h.store, repo) : h.store;
    const filed = fileRoomTask({ store, bus: h.bus, repo }, 'the room request');
    if (!filed.ok) throw new Error(filed.error);
    await commitFiles(repo, { 'room.txt': 'the room change\n' }, 'Room change');
    expect(store.updateTask(filed.value, { state: 'running', workerId: 'primary', worktree: repo, branch: 'main', base }).ok).toBe(true);
    const row = taskIn(store, filed.value);
    if (row === undefined) throw new Error('missing room');
    expect(row.repo).toBe(repo);
    const lease = answerLease(answerEvents([], () => []));
    const verify = vi.spyOn(verification, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [{ name: 'test', ok: true, evidence: 'room test passed' }] });
    const passed = vi.fn();
    try {
      const result = await roomDone({ ...h, store, say: () => undefined }, { ...lease, worker: { ...lease.worker, id: 'primary' }, worktree: { path: repo, repo, branch: 'main', base } }, row, { claimed: () => 'the room claim', passed });
      expect(result.ok).toBe(true);
      expect(passed).toHaveBeenCalledOnce();
      expect(taskIn(store, filed.value)?.state).toBe('done');
      const events = store.events(filed.value, 1, ['task.done']);
      if (!events.ok) throw events.error;
      const done = events.value[0];
      if (done?.type !== 'task.done' || done.completion === undefined) throw new Error('missing completion');
      expect(done.repo).toBe(repo);
      expect(store.findReceipt(done.completion.receipt)).toMatchObject({ ok: true, value: { name: 'task-completion', repo } });
    } finally { verify.mockRestore(); h.store.close(); }
  });

  it.each(['receipt refused', 'event refused', 'primary changed'] as const)('keeps a checked room open without completion when %s', async (failure) => {
    const repo = await tempRepo();
    const h = bootHarness(repo);
    const base = headSha(repo);
    await commitFiles(repo, { 'room.txt': 'the room change\n' }, 'Room change');
    const id = filedTask(h, 'the room request', { state: 'running', workerId: 'primary', repo, worktree: repo, branch: 'main', base });
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing fixture room');
    const lease = answerLease(answerEvents([], () => []));
    const verify = vi.spyOn(verification, 'verifyWorktree').mockImplementation(() => {
      if (failure === 'primary changed') h.store.updateTask(id, { workerId: 'replacement' });
      return Promise.resolve({ passed: true, checks: [{ name: 'test', ok: true, evidence: 'room test passed' }] });
    });
    const refused = failure === 'receipt refused' ? vi.spyOn(h.store, 'keepReceipt').mockReturnValue(err(new Error('disk full')))
      : failure === 'event refused' ? vi.spyOn(h.store, 'writeRowEvent').mockReturnValue(err(new Error('disk full'))) : null;
    const passed = vi.fn();
    try {
      const result = await roomDone({ ...h, say: () => undefined }, { ...lease, worker: { ...lease.worker, id: 'primary' }, worktree: { path: repo, repo, branch: 'main', base } }, row, { claimed: () => 'the room claim', passed });
      expect(result.ok).toBe(false);
      expect(verify).toHaveBeenCalledOnce();
      expect(taskIn(h.store, id)?.state).toBe('running');
      expect(passed).not.toHaveBeenCalled();
      expect(h.seen.some((e) => e.type === 'task.done')).toBe(false);
    } finally { refused?.mockRestore(); verify.mockRestore(); h.store.close(); }
  });

  onHost('opens on a session of its own, stays when left, and is checked by /done against the repo’s own checks', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    expect(h.row(id)).toMatchObject({ state: 'running', brief: `${CLI} · yours to drive` });
    expect(h.row(id).room).not.toBe('');
    typed(h, id, 'add hello\r');
    expect(await until(() => h.rooms.said(id)?.claimed === 'did: add hello', WAIT_MS)).toBe(true);
    expect(h.row(id).brief).toBe('add hello');
    // What the agent wrote, left uncommitted: `/done` commits it where HEAD is and moves the branch.
    writeFileSync(join(h.row(id).worktree ?? '', 'hello.txt'), 'hi\n');
    const done = await h.rooms.done('');
    expect(done.ok ? done.value : done.error).toContain('checks passed');
    completionKept(h, id);
    expect(await until(() => h.cards.length > 0, WAIT_MS)).toBe(true);
    expect(h.cards[0]?.text).toContain('claimed: did: add hello');
    expect(h.cards[0]?.text).toContain('✓ hello');
    expect(h.cards[0]?.text).toContain('review: none — the review dial is off');
    // One file is one file (walk 2, 2026-11-28: the card said "+1 −0 in 1 files").
    expect(h.cards.map((card) => card.text)[0]).toMatch(/\nsize: \+1 −0 in 1 file$/u);
    expect(gitSync(h.repo, ['log', '-1', '--format=%s', h.row(id).branch ?? ''])).toBe('add hello');
    // Its work, and nothing of Briefy's: the compiled rules over the repo's own AGENTS.md never reach the branch.
    expect(gitSync(h.repo, ['diff', '--name-only', `${h.row(id).base ?? ''}..${h.row(id).branch ?? ''}`])).toBe('hello.txt');
    // Back to the room: it is still there, running.
    expect(await until(() => h.row(id).lastAction.startsWith('ready'), WAIT_MS)).toBe(true);
    expect(h.rooms.has(id)).toBe(true);
    expect(h.rooms.screen(id).ok && h.rooms.screen(id)).toBeTruthy();
    await h.close();
  });

  onHost('ticks only a plain pass on the ready card of a repo that declares no check', async () => {
    const h = await roomsOn(BACK, { checks: [] });
    const id = await opened(h);
    writeFileSync(join(h.row(id).worktree ?? '', 'hello.js'), 'hi\n');
    // A red check of the work's own, in a project that chose none, is a warning once heard: a room's done has heard it.
    writeFileSync(join(h.row(id).worktree ?? '', '.briefy.json'), JSON.stringify({ checks: [{ name: 'mine', run: 'false' }] }));
    expect((await h.rooms.done(id)).ok).toBe(true);
    expect(await until(() => h.cards.length > 0, WAIT_MS)).toBe(true);
    const checked = h.cards[0]?.text.split('\n').find((line) => line.startsWith('checked: '));
    expect(checked).toContain('✓ committed · ');
    expect(checked).toContain('△ the task’s own checks — ');
    expect(checked).toContain('○ checks — ');
    await h.close();
  });

  onHost('raises its card again from the verdict on record where the commit is the one it read', async () => {
    const { h, id, at } = await oneRoom(BACK);
    writeFileSync(join(at, 'hello.txt'), 'hi\n');
    expect((await h.rooms.done(id)).ok).toBe(true);
    await says(h, id, 'ready');
    const upTo = gitSync(h.repo, ['rev-parse', h.row(id).branch ?? '']);
    h.store.updateTask(id, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo } });
    expect((await h.rooms.done(id)).ok).toBe(true);
    expect(await until(() => h.cards.length === 2, WAIT_MS)).toBe(true);
    expect(h.cards[1]?.text).toContain('nothing blocks (0 noted)');
    await h.close();
  });

  // An agent must not be titled by a greeting. A one-word prompt names nothing, so the title waits for the prompt that
  // asks for something.
  onHost('is titled by the first prompt that asks for something, not by a greeting', async () => {
    const { h, id } = await askedOnce(BACK);
    expect(h.row(id).brief).toBe(`${CLI} · yours to drive`);
    typed(h, id, 'check the profile\r');
    expect(await until(() => h.row(id).brief === 'check the profile', WAIT_MS)).toBe(true);
    await h.close();
  });

  // Row 52: the room's checkout keeps the repo's own AGENTS.md, Briefy's rules in a block beside its text. An edit you
  // asked for in that text is your work and lands; the block is Briefy's and never does.
  onHost('lands an edit you asked for in the repo’s own AGENTS.md on /done, and nothing of Briefy’s with it', async () => {
    const { h, id, at } = await oneRoom(BACK);
    const file = join(at, 'AGENTS.md');
    expect(readFileSync(file, 'utf8')).toContain('# the repo’s own agent notes\n');
    writeFileSync(file, readFileSync(file, 'utf8').replace('# the repo’s own agent notes\n', '# the repo’s own agent notes\nkeep the tests green\n'));
    writeFileSync(join(at, 'hello.txt'), 'hi\n');
    const done = await h.rooms.done(id);
    expect(done.ok ? done.value : done.error).toContain('checks passed');
    expect(gitSync(h.repo, ['show', `${h.row(id).branch ?? ''}:AGENTS.md`])).toBe('# the repo’s own agent notes\nkeep the tests green');
    await h.close();
  });

  onHost('says which check failed, and leaves the room to fix it', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    writeFileSync(join(h.row(id).worktree ?? '', 'other.txt'), 'not the file\n');
    const done = await h.rooms.done(id);
    expect(done.ok ? '' : done.error).toContain('✗ hello');
    expect(h.row(id).lastAction).toContain('checks failed: hello');
    expect(h.cards).toHaveLength(0);
    await h.close();
  });

  onHost('comes back on its session when its program dies, says when it could not, and ^A a tries again', async () => {
    const { h, id } = await askedOnce(BACK);
    // A room whose program runs is what a stop would close (`held-work.ts`)…
    expect(h.rooms.holding().map((r) => r.id)).toEqual([id]);
    // Back, its row says so only once it takes your keys: one typed on that very word reaches it (2026-10-13).
    typedOn(h, id, 'resumed', 'crash\r');
    typed(h, id, 'crash\r');
    // Dead again before it was asked anything: closed, with why — a count, not a clock (2026-10-01).
    expect(await until(() => h.row(id).lastAction.startsWith('closed · failed to resume: exit 3'), WAIT_MS)).toBe(true);
    // …and one that failed to resume holds nothing: `briefy stop` refused for one such tab (the first-time walk, 2026-11-28).
    expect(h.rooms.holding()).toEqual([]);
    await reopens(h.rooms, h, id);
    await h.close();
  });

  onHost('closes its CLI on a pause, never as a death, and opens again on its session (2026-10-05)', async () => {
    const { h, id } = await askedOnce(BACK);
    const rested = await h.rooms.rest(id);
    expect(rested.ok ? rested.value : rested.error).toContain('is closed');
    await says(h, id, 'closed · its CLI was closed by you');
    // Its program's end, heard after: the close was yours, so no resume runs on its own.
    await new Promise((r) => setTimeout(r, 300));
    expect(h.row(id).lastAction).toMatch(/^closed · its CLI was closed by you/u);
    const again = await h.rooms.rest(id);
    expect(again.ok ? '' : again.error).toContain('is not open');
    await reopens(h.rooms, h, id);
    await h.close();
  });

  onHost('is closed when you leave its CLI: every line it says starts so, keys go nowhere quietly, and ^A a opens it (2026-10-01)', async () => {
    // Left before it was asked anything: nothing to carry on, and no session written to take up.
    const h = await roomsOn(BACK);
    const id = await opened(h);
    typed(h, id, 'exit\r');
    await says(h, id, 'closed · its CLI was closed');
    // Between programs a key reaches nothing, and is not refused key by key.
    const screen = h.rooms.screen(id);
    expect(screen.ok && screen.value.live()).toBe(true);
    // A line it says while closed keeps the word at its head.
    expect(h.rooms.tell(id, '').ok).toBe(true);
    await says(h, id, 'closed · nothing to tell it');
    // ^A a opens it again — on its session begun anew, since none was ever written.
    expect(h.rooms.attach(id).ok).toBe(true);
    await backWhole(h, id, () => !h.row(id).lastAction.startsWith('closed'));
    await h.close();
  });

  // Phone live proof, 2026-10-01: a room told words before its first turn failed to resume — `--resume` of a session
  // its CLI never wrote ends at once. Never prompted, it begins its session on the words.
  onHost('takes words before its first turn: its session begins on them', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    expect(h.rooms.tell(id, 'write first.txt yes').ok).toBe(true);
    await backWhole(h, id, () => existsSync(join(h.row(id).worktree ?? '', 'first.txt')));
    await h.close();
  });

  onHost('takes your words as its prompt when closed: /tell opens its CLI again on them', async () => {
    const { h, id } = await leftRoom(BACK);
    expect(h.rooms.tell(id, 'write again.txt yes').ok).toBe(true);
    expect(await until(() => existsSync(join(h.row(id).worktree ?? '', 'again.txt')), WAIT_MS)).toBe(true);
    await h.close();
  });

  onHost('stays closed across a restart, and is still a room there: ^A a opens it', async () => {
    const { h, id } = await leftRoom(BACK);
    const after = h.again();
    await after.revive();
    expect(after.has(id)).toBe(true);
    expect(h.row(id).lastAction.startsWith('closed')).toBe(true);
    await reopens(after, h, id);
    after.shut();
    await h.close();
  });

  onHost('checks a closed room\'s work with /done as it stands, without opening its CLI again', async () => {
    const { h, id } = await leftRoom(TAKE);
    await doneLands(h, id);
    await h.close();
  });

  onHost('offers the CLIs whose own checks say a room opens, and opens one on the form’s words and model (2026-10-01)', async () => {
    const h = await roomsOn(BACK);
    expect(await until(() => h.rooms.clis().some((c) => c.id === CLI), WAIT_MS)).toBe(true);
    const id = await h.rooms.open(CLI, { first: 'write picked.txt yes', model: 'm-1' });
    if (!id.ok) throw new Error(id.error);
    expect(await until(() => existsSync(join(h.row(id.value).worktree ?? '', 'picked.txt')), WAIT_MS)).toBe(true);
    // The model on the row, where the review reads which model wrote the work.
    expect(h.row(id.value).model).toBe('m-1');
    await h.close();
  });

  onHost('offers each model with the efforts its provider said it takes, and starts the room on the pair chosen', async () => {
    setCatalog({ at: '2026-10-01', families: {}, facts: { 'm-1': { efforts: ['low', 'high'], fast: false } } });
    const h = await roomsOn(BACK);
    expect(await until(() => h.rooms.clis().some((c) => c.id === CLI), WAIT_MS)).toBe(true);
    expect(h.rooms.clis().find((c) => c.id === CLI)?.models).toEqual([{ model: 'm-1', efforts: ['low', 'high'] }, { model: 'm-2', efforts: [] }]);
    const id = await h.rooms.open(CLI, { model: 'm-1', effort: 'high' });
    if (!id.ok) throw new Error(id.error);
    expect(await until(() => h.row(id.value).lastAction.startsWith('idle'), WAIT_MS)).toBe(true);
    // The CLI's own command line, as the stand-in reads it back on its first line — which the pane wraps anywhere.
    const screen = h.rooms.screen(id.value);
    expect(screen.ok ? (await screenText(screen.value)).replace(/\s+/gu, '') : '').toContain('onm-1athigh');
    setCatalog(EMPTY_CATALOG);
    await h.close();
  });

  onHost('keeps a long-lived login for a CLI’s rooms sealed, and opens the next room on it — a wrong one is not kept', async () => {
    const refused = await roomsOn('not a token');
    expect(await refused.rooms.login(CLI)).toEqual({ ok: false, error: `not kept — that is not a token ${CLI} makes` });
    await refused.close();
    const h = await roomsOn('tok-abc123');
    expect((await h.rooms.login(CLI)).ok).toBe(true);
    expect(h.store.doorOf(`room-login:${CLI}`)).toBe('tok-abc123');
    const id = await opened(h);
    const screen = h.rooms.screen(id);
    const view = screen.ok ? await screen.value.view() : null;
    // The pane is narrower than the line: the words wrap.
    expect(view?.ok === true ? view.value.rows.map((row) => row.map((r) => r.t).join('')).join('\n') : '').toMatch(/its own\s+token/u);
    await h.close();
  });

  onHost('is taken into your branch on the card’s word, and closes', async () => {
    const h = await roomsOn(TAKE);
    await doneLands(h, await opened(h));
    await h.close();
  });

  // Task row 102, a filmed demo: the card said "taken into your branch", the merge conflicted and was undone, and only
  // the agent's own row heard of it — Codex's work never landed and nobody was told.
  onHost('says a take that conflicts where you look, and keeps the agent yours', async () => {
    const h = await roomsOn(TAKE);
    const id = await opened(h);
    const held: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'task.alert' && e.kind === 'no-take') held.push(e.detail);
    });
    // Code, not a doc: two docs that only added lines keep both (`docs-append.ts`) and are no conflict at all.
    writeFileSync(join(h.repo, 'hello.js'), 'export const hello = "yo";\n');
    gitSync(h.repo, ['add', 'hello.js']);
    gitSync(h.repo, ['commit', '-q', '-m', 'your branch landed first']);
    writeFileSync(join(h.row(id).worktree ?? '', 'hello.txt'), 'hi\n');
    writeFileSync(join(h.row(id).worktree ?? '', 'hello.js'), 'export const hello = "hi";\n');
    expect((await h.rooms.done(id)).ok).toBe(true);
    const said = await until(() => held.some((d) => d.startsWith(`not taken — task #${id} did not merge — it conflicts with main in hello.js`)), WAIT_MS);
    expect(said ? '' : `held: ${JSON.stringify(held)} · row: ${h.row(id).lastAction}`).toBe('');
    expect([h.rooms.has(id), gitSync(h.repo, ['show', 'HEAD:hello.js'])]).toEqual([true, 'export const hello = "yo";']);
    await h.close();
  });

  onHost('races two rooms on one prompt: the winner’s card alone is shown, and the other says why it lost', async () => {
    const h = await roomsOn(TAKE);
    const raced = await h.rooms.race([CLI, CLI], 'write hello.txt hi');
    expect(raced.ok).toBe(true);
    const ids = [...(raced.ok ? raced.value : '').matchAll(/#(\d+)/gu)].map((m) => m[1] ?? '');
    expect(ids).toHaveLength(2);
    expect(await until(() => ids.some((id) => h.row(id).lastAction.includes('lost to')), WAIT_MS)).toBe(true);
    expect(await until(() => { const shown = attempt(() => gitSync(h.repo, ['show', 'HEAD:hello.txt'])); return shown.ok && shown.value === 'hi'; }, WAIT_MS)).toBe(true);
    expect(h.cards.filter((c) => c.text.includes('is ready'))).toHaveLength(1);
    await h.close();
  });

  // Task rows 52 and 113: its CLI said in its own words that it is out of quota — one card, your word, and the same agent
  // goes on in another CLI, in its own checkout and tab: no new agent, nothing closed, nothing said to have failed.
  onHost('goes on in another CLI when its own says it is out of quota — the same agent, on the hand-over', async () => {
    const h = await handingOver();
    const seen: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'worker.quota') seen.push(`${e.adapter} ${e.status}`);
      if (e.type === 'task.failed') seen.push(`failed #${e.taskId}`);
      if (e.type === 'task.started') seen.push(`#${e.taskId} on ${e.adapter}`);
    });
    const id = await opened(h);
    const checkout = h.row(id).worktree;
    expect(await outOfQuota(h, id)).toBe(true);
    expect(h.cards.filter((c) => c.text.includes('out of quota')).map((c) => c.text.split('\n')[0])).toEqual([`#${id}'s ${CLI} is out of quota: You've hit your session limit · resets 5pm`]);
    // It goes on at Briefy's word, never its title (task row 92) — told the chat so far in the room's word, unseen (task
    // row 122).
    expect(await wentOn(h, id)).toBe(true);
    expect([h.rooms.has(id), h.row(id).worktree, h.row(id).state, seen]).toEqual([true, checkout, 'running', [`#${id} on ${CLI}`, `${CLI} rejected`, `#${id} on raw-ollama`]]);
    expect(h.row(id).brief).not.toContain('Go on');
    expect(roomWord(homeOf(id))).toContain(`This chat began in ${CLI} and goes on here`);
    await h.close();
  });

  // Task row 113: the same CLI on another model takes its own session up again on it, in its own tab — nothing redone.
  onHost('takes its own session up again on the model and effort a switch chose', async () => {
    const { h, id } = await askedOnce(BACK);
    const session = h.row(id).room;
    expect(await h.rooms.carry(id, { model: 'm-2', effort: 'high' })).toEqual({ ok: true, value: 'said' });
    // The stand-in's first line says how it was started; its screen is read, as the pane reads it, until it does.
    let shown = '';
    const resumed = async (): Promise<boolean> => {
      const screen = h.rooms.screen(id);
      shown = screen.ok ? (await screenText(screen.value)).replace(/\s+/gu, '') : '';
      return shown.includes('resumed') && shown.includes('onm-2athigh');
    };
    const deadline = Date.now() + WAIT_MS;
    while (!(await resumed()) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, SCREEN_POLL_MS));
    expect(shown).toContain('resumed');
    expect(shown).toContain('onm-2athigh');
    expect([h.row(id).room, h.row(id).model]).toEqual([session, 'm-2']);
    await h.close();
  });

  onHost('opens on no other model for a phone cut off while its CLI ended, and keeps its checkout', async () => {
    const { h, id } = await askedOnce(BACK), checkout = h.row(id).worktree;
    let asked = 0;
    // Asked just before its CLI would open, once the one it ran is gone.
    const moved = await h.rooms.carry(id, { model: 'm-2', effort: 'high', off: () => { asked += 1; return CUT_OFF; } });
    expect([moved, asked, h.row(id).worktree]).toEqual([err(CUT_OFF), 1, checkout]);
    await h.close();
  });

  onHost('is taken by itself once its repo earned it: small, clean, and no card asked', async () => {
    // Every card would say "back": the work lands only if no card was asked.
    const h = await roomsOn(BACK);
    grantTake(h, 'test');
    const rounds: boolean[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'room.round') rounds.push(e.auto);
    });
    await doneLands(h, await opened(h));
    expect(h.cards.filter((c) => c.text.includes('is ready'))).toEqual([]);
    expect(rounds).toEqual([true]);
    await h.close();
  });

  // Sign in on the fly (2026-10-05): its CLI on its own login screen anyway — its row says so until it is asked anything
  // or opened again, and signing in for it opens it again on its session.
  onHost('says not signed in while its CLI shows its login screen, and opens again on its session once signed in for it', async () => {
    // Asked once — a session written — then its login turned away, as a lapsed copy's is.
    const { h, id } = await askedOnce(BACK);
    typed(h, id, 'Select login method:');
    await says(h, id, 'not signed in');
    const resumings: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'task.alert' && e.taskId === id && e.detail === 'resuming') resumings.push(e.detail);
    });
    expect((await h.rooms.signedIn(id)).ok).toBe(true);
    await backWhole(h, id, () => h.row(id).lastAction.includes('resumed'));
    expect(h.row(id).lastAction).not.toContain('not signed in');
    // Its old program's end is ours, never a death: one reopen, not a second on top of it (`rooms.ts reopen`).
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(resumings).toEqual(['resuming']);
    await h.close();
  });

  // Task row 115: an agent's tab showed no context at all. What its CLI says it has left reaches the row's count, every client
  // watching, and the board a client that connects later reads — and the model it names from the session's first second.
  onHost('says what its CLI has left: the row’s count, the clients watching, the board for a later client, the model', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    const meters: unknown[] = [];
    const switched: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'worker.meter' && e.taskId === id) meters.push(e.meter);
      if (e.type === 'worker.retargeted' && e.taskId === id) switched.push(e.model);
    });
    const said = { model: { id: 'm-3[1m]', display_name: 'Model Three (1M context)' }, effort: { level: 'high' }, context_window: { context_window_size: 1_000_000, current_usage: { input_tokens: 10, cache_creation_input_tokens: 90, cache_read_input_tokens: 900 } }, rate_limits: { five_hour: { used_percentage: 80, resets_at: 4_000_000_000 } } };
    writeFileSync(meterFile(h.dir, h.row(id).workerId ?? ''), JSON.stringify(said));
    expect(await until(() => meters.length > 0 && switched.length > 0, WAIT_MS)).toBe(true);
    const meter = { source: 'statusline', allowanceState: 'reported', request: { input: 1000, cached: 900 }, context: { used: 1000, window: 1_000_000 }, limits: [{ used: 80, resets: 4_000_000_000_000, minutes: 300 }], label: 'Model Three (1M context)' };
    expect(meters).toEqual([meter]);
    expect([switched, h.row(id).model, h.row(id).contextTokens]).toEqual([['m-3'], 'm-3', 1000]);
    expect(h.rooms.meter(id)).toEqual(meter);
    // Written again the same: nothing new is said.
    writeFileSync(meterFile(h.dir, h.row(id).workerId ?? ''), JSON.stringify(said));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(meters).toHaveLength(1);
    // Its program again — a reopen, or a switch to another CLI (task row 113): the last program's reading is not the next one's.
    expect((await h.rooms.signedIn(id)).ok).toBe(true);
    expect(h.rooms.meter(id)).toBeUndefined();
    await h.close();
  });

  // The model shown inside a room and the one shown outside it are the same.
  onHost('follows the model you chose inside its CLI: its row says it, and the client is told as a live switch tells it', async () => {
    const h = await roomsOn(BACK);
    const id = await opened(h);
    const switched: string[] = [];
    h.bus.subscribe((e) => {
      if (e.type === 'worker.retargeted' && e.taskId === id) switched.push(e.model);
    });
    writeFileSync(chosenFile(h.dir, h.row(id).workerId ?? ''), JSON.stringify({ theme: 'dark', model: 'm-2' }));
    expect(await until(() => switched.length > 0, WAIT_MS)).toBe(true);
    expect([switched, h.row(id).model]).toEqual([['m-2'], 'm-2']);
    await h.close();
  });
});


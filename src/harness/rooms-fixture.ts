// Rooms as a test or an eval holds them (rooms P1b, task row 4): a real pool, a real checkout and its branch, the
// stand-in CLI behind the first CLI's own room flags (`room-fixture.ts`) — a repo whose checks say `hello.txt` must be
// there, every card answered one word, and the review loop's own answer with its dial off.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { KILL, WORKER } from '../core/budgets.js';
import { createBus, type EventBus } from '../core/events.js';
import { attempt, ok } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { createSemaphore } from '../core/semaphore.js';
import { paths } from '../core/paths.js';
import { openStore, type Store, type TaskRow } from '../memory/store.js';
import { ownWorkIn } from '../memory/store-goals.js';
import type { SpawnOptions, WorkerAdapter } from '../workers/adapter.js';
import { createBrowsers } from '../workers/browsers.js';
import { commitAll, NO_RULES, tempDir, tempRepo, until } from '../workers/fixture.js';
import { createPool, type Leased, type PoolOptions } from '../workers/pool.js';
import { moveAll, type Mover } from '../workers/sandbox-move.js';
import { standInDoor } from '../workers/room-fixture.js';
import { createWarmth } from '../workers/warmth.js';
import { openLaunch } from '../tools/session-launch.js';
import { capabilityNamed } from '../evals/kit.js';
import { createQuota } from './quota.js';
import { withRooms } from './room-controls.js';
import { createRooms, type Rooms, type RoomsOptions } from './rooms.js';
import type { TaskRunner } from './tasks.js';
import type { RoomOpen } from './rooms-api.js';
import { GO_ON } from './room-handover.js';
import { answering } from './task-fixture.js';

export const WAIT_MS = 15_000;
export const CLI = 'raw-openai';
const MODELS: readonly string[] = ['m-1', 'm-2'];

/** A new folder beside the run's home, its name no longer than that one's, which a socket path leaves no more room for. */
const newHome = (from = 0): string => {
  if (from >= MOST_HOMES) throw new Error('no free name for a home beside the run’s');
  const dir = join(dirname(paths.home), `r${String(from)}`);
  return attempt(() => { mkdirSync(dir); }).ok ? dir : newHome(from + 1);
};
const MOST_HOMES = 1000;
// Test files run at once, and each numbers its sessions from 1: in one home the first of each would share its files.
const shared = paths.home, own = newHome();
Object.assign(paths, Object.fromEntries(Object.entries(paths).map(([name, at]) => [name, join(own, relative(shared, at))])));

export type Held = { /** Where the stand-in keeps what a room's CLI writes of itself (`room-fixture.ts standInDoor`). */ readonly dir: string; readonly rooms: Rooms; readonly store: Store; readonly bus: EventBus; readonly repo: string; readonly cards: readonly { readonly text: string }[]; readonly row: (id: string) => TaskRow; readonly close: () => Promise<void>; /** A second holder of the same repo's rooms, on the same store and pool: what a daemon's restart builds. */ readonly again: () => Rooms; /** Another, with its answers in front of `runner`'s, as a daemon has them. */ readonly inFrontOf: (runner: TaskRunner) => ReturnType<typeof withRooms> };

/** What a pool under a test runs on, but for its repo, its adapters, its bus and its warmth: no spares, no sandbox, every card allowed. */
const POOL: Omit<PoolOptions, 'repo' | 'adapters' | 'bus' | 'warmth'> = {
  browsers: createBrowsers({ taskOf: () => null, shotsFor: () => '', installed: () => Promise.resolve(false) }), rules: () => NO_RULES, profile: () => 'auto-edits', size: () => 0, fanOut: () => KILL.fanOut, onPermission: () => Promise.resolve('allow' as const), onAsk: () => Promise.resolve(''), forbid: () => null, ephemeral: true, jail: 'off', spareModel: () => null, weigh: { afterMs: WORKER.weighAfterMs, into: () => undefined }, fleet: createSemaphore({ all: () => KILL.wipLimit, here: () => KILL.wipLimit }), parkAfterMs: WORKER.parkAfterMs, named: () => [],
};

type OpenPool = { readonly repo: string; readonly pool: ReturnType<typeof createPool>; readonly start: (taskId: string) => Promise<Leased>; readonly own: Set<string>; readonly spawned: readonly SpawnOptions[]; readonly closed: readonly string[]; readonly move: () => readonly string[] };
/** A pool over a repo whose user opens their own work, on an adapter that may open: the options each worker was spawned
 *  with, each one closed, and the tasks that are the user's own, which `start` adds to. */
export const openPool = async (o: Partial<PoolOptions> = {}): Promise<OpenPool> => {
  const repo = await tempRepo(), own = new Set<string>(), spawned: SpawnOptions[] = [], closed: string[] = [], movers = o.movers ?? new Set<Mover>();
  const capability = { ...capabilityNamed('codex', 'plan', MODELS), mayOpen: '/bin/sh' as const };
  const adapter: WorkerAdapter = { capability, spawn: (s) => {
    spawned.push(s);
    return {
      id: s.workerId, capability, interrupt: () => Promise.resolve(), close: () => { closed.push(s.workerId); return Promise.resolve(); },
      park: () => Promise.resolve(ok('session')), async *send() { /* No turn runs on it. */ },
    };
  } };
  const pool = createPool({ ...POOL, warmth: createWarmth({ idleMs: WORKER.idleSpareMs }), repo, adapters: [adapter], bus: createBus(), jail: 'seatbelt', open: { ...openLaunch, way: () => Promise.resolve(ok('config')), others: () => Promise.resolve([]) }, traced: (id) => own.has(id), restsOn: () => true, movers, ...o });
  const start = async (taskId: string): Promise<Leased> => {
    own.add(taskId);
    holdSettings({ '': { ownWork: 'open' } });
    const got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', branch: `feat/own-${taskId}` });
    if (!got.ok) throw new Error(got.error);
    return got.value;
  };
  return { repo, pool, start, own, spawned, closed, move: () => moveAll(movers).open('1', (id) => `#${id} moved`) };
};

/** A repo whose checks say `hello.txt` must be there, and the rooms of it; every card answered `answer`. */
export const roomsOn = async (answer: string, o: { readonly checks?: readonly { readonly name: string; readonly run: string }[]; readonly also?: readonly WorkerAdapter[]; /** The stand-in's terminal is held outside the daemon, and what the pool is given beyond its defaults. */ readonly held?: (store: Store) => Partial<PoolOptions> } = {}): Promise<Held> => {
  const repo = await tempRepo();
  writeFileSync(join(repo, '.briefy.json'), JSON.stringify({ checks: o.checks ?? [{ name: 'hello', run: 'test -f hello.txt' }] }));
  // The repo's own agents file, tracked: a checkout Briefy cuts writes its compiled rules over it.
  writeFileSync(join(repo, 'AGENTS.md'), '# the repo’s own agent notes\n');
  commitAll(repo, 'declare the check');
  const dir = await tempDir();
  const opened = openStore(':memory:');
  if (!opened.ok) throw opened.error;
  const store = opened.value;
  const { asker, bus, cards } = answering(answer);
  // The review loop with its dial off, as the daemon's says it (`review.ts unreviewed`): nothing reads the work.
  bus.subscribe((e) => {
    // A verdict on record is not asked for again, so nothing is said of it (`review.ts`).
    if (e.type === 'task.done' && (row(e.taskId).reviewFindings ?? '') === '') bus.emit({ type: 'task.unreviewed', taskId: e.taskId, why: 'off' });
  });
  // Two models, as the `+` form offers them (`rooms.ts clis`): the stand-in says which it was started on.
  const capability = capabilityNamed(CLI, 'api', MODELS);
  const adapter: WorkerAdapter = { capability, spawn: () => { throw new Error('a room spawns no worker'); }, room: { ...standInDoor(dir, capability), ...(o.held === undefined ? {} : { resident: true as const }) } };
  const pool = createPool({ ...POOL, warmth: createWarmth({ idleMs: WORKER.idleSpareMs }), repo, adapters: [adapter, ...(o.also ?? [])], bus, ...o.held?.(store) });
  const quota = createQuota([adapter, ...(o.also ?? [])], store, bus);
  const options: RoomsOptions = { store, bus, asker, repo, pool, adapters: [adapter, ...(o.also ?? [])], quota, traced: ownWorkIn(() => store, () => undefined).traced };
  const holder = (): Rooms => createRooms(options);
  const rooms = holder();
  const row = (id: string): TaskRow => {
    const rows = store.tasks();
    const found = rows.ok ? rows.value.find((r) => r.id === id) : undefined;
    if (found === undefined) throw new Error(`no row ${id}`);
    return found;
  };
  let closing: Promise<void> | undefined;
  return { dir, rooms, store, bus, repo, cards, row, again: holder, inFrontOf: (runner) => withRooms(options, runner), close: () => (closing ??= (async () => { rooms.shut(); await pool.close(); })()) };
};

/** Rooms whose cards carry a room on in a second CLI, `raw-ollama`, on its own stand-in (task rows 50, 52 and 113). */
export const handingOver = async (): Promise<Held> => {
  const capability = capabilityNamed('raw-ollama', 'plan');
  const other: WorkerAdapter = { capability, spawn: () => { throw new Error('a room spawns no worker'); }, room: standInDoor(await tempDir(), capability) };
  return roomsOn('go on in raw-ollama (this machine)', { also: [other] });
};

/** A room opened and asked one thing: a session is written at its first prompt, and only a written one is taken up again. */
export const helloed = async (h: Held): Promise<string> => {
  const id = await opened(h);
  typed(h, id, 'hello\r');
  if (!(await until(() => h.rooms.said(id)?.claimed === 'did: hello', WAIT_MS))) throw new Error('its first turn did not end');
  return id;
};

/** Its CLI says it is out of quota, and the card carries it on in `raw-ollama` (`handingOver`, task row 113): whether
 *  its row came to say so. */
export const outOfQuota = (h: Held, id: string): Promise<boolean> => {
  typed(h, id, 'limit\r');
  return until(() => h.row(id).adapter === 'raw-ollama', WAIT_MS);
};

/** The CLI it was handed to went on at Briefy's word (task row 122): the turn refused goes on there. */
export const wentOn = (h: Held, id: string): Promise<boolean> => until(() => h.rooms.said(id)?.claimed === `did: ${GO_ON}`, WAIT_MS);

/** One room open at its prompt, every card answered `answer`, and where its checkout is. */
export const oneRoom = async (answer: string): Promise<{ readonly h: Held; readonly id: string; readonly at: string }> => {
  const h = await roomsOn(answer);
  const id = await opened(h);
  return { h, id, at: h.row(id).worktree ?? '' };
};

export const opened = async (h: Held, how?: RoomOpen): Promise<string> => {
  const id = await h.rooms.open(CLI, how);
  if (!id.ok) throw new Error(id.error);
  if (!(await until(() => h.row(id.value).lastAction.startsWith('idle'), WAIT_MS))) throw new Error(`room #${id.value} never came to its prompt`);
  return id.value;
};

export const typed = (h: Held, id: string, keys: string): void => {
  const screen = h.rooms.screen(id);
  if (!screen.ok) throw new Error(screen.error);
  screen.value.type(Buffer.from(keys));
};

/** Keys typed the moment its row first says `word`, as you would type on it. Its new program says "resumed" before
 *  the room takes keys, and the row said it then too: typed on it, 8 runs in 20 lost the key (2026-10-13). */
export const typedOn = (h: Held, id: string, word: string, keys: string): void => {
  const stop = h.bus.subscribe((e) => {
    if (e.type !== 'task.alert' || e.taskId !== id || !e.detail.includes(word)) return;
    stop();
    typed(h, id, keys);
  });
};

/** What a session's prompt hooks told the stand-in, one answer a line, as it keeps them beside its session (task row 123). */
export const toldIn = (dir: string, session: string): string => {
  const read = attempt(() => readFileSync(join(dir, 'sessions', `${session}.told`), 'utf8'));
  return read.ok ? read.value : '';
};

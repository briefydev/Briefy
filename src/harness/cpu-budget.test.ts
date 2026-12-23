// The owner, 2026-10-28: "CPU budget + pause". Task #2300's worker ran a model server in its checkout for hours, the
// machine sat at a load of 13 to 48, and every check and queue run went red on time. A played machine here: each look
// is a minute, and each process spends what the case gives it.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import type { Count } from '../core/limits.js';
import { createSemaphore, type Lane } from '../core/semaphore.js';
import { err, ok, type Result } from '../core/result.js';
import { cpuSeconds, type Spent } from '../workers/cpu.js';
import { legMark } from '../workers/owned.js';
import { markOf, thisOwner } from '../workers/owner-mark.js';
import { LOOKS, watchCpu, type CpuMachine, type CpuWatch, type Repo } from './cpu-budget.js';
import { filedTask, freshStore, NO_DOORS, NO_QUOTA, recording } from './fixture.js';
import { createFleet } from './limits.js';
import { createPressure } from './pressure.js';
import { createGate } from './gate.js';

const MINUTE = 60_000;
const MINE = markOf(thisOwner());
/** What the pool's workers carry, and all they start: this daemon's mark and their leg (`owned.ts legMark`). */
const LEG = legMark();
/** One worker's runaway, on its leg. */
const RUNAWAY = { pid: 100, name: 'llama-server', cwd: '/co/7/models', mark: LEG, cores: 6 };

/** A process: where it runs, whose mark it carries, the cores it spends each minute, and when a look reads it as started. */
type Played = { readonly pid: number; readonly start?: (look: number) => number; readonly name: string; readonly cwd: string; readonly mark: string; readonly cores: number };

/** A repo with tasks 7 and 8 running in their checkouts, and each task told it is over its budget; the terminals of the
 *  tasks in `open` are up. */
const repoWith = (adapters: readonly string[] = [], open: readonly string[] = []) => {
  const store = freshStore();
  const { bus, seen } = recording();
  const ids = ['/co/7', '/co/8'].map((worktree, at) => {
    const id = store.addTask(`work in ${worktree}`, 'implement');
    if (!id.ok) throw id.error;
    store.updateTask(id.value, { state: 'running', worktree, adapter: adapters[at] ?? null });
    return id.value;
  });
  const screen = (id: string): Result<{ readonly live: () => boolean }, string> => (open.includes(id) ? ok({ live: () => true }) : err('runs headless'));
  const repo: Repo = { repo: '/r', store, bus, runner: { screen } };
  return { store, repo, ids, said: (): readonly (readonly [string, string])[] => seen.flatMap((e) => (e.type === 'task.alert' ? [[e.taskId, e.detail] as const] : [])) };
};

/** The watch on `repos`, five cores its budget, read once to start from. */
const watching = async (repos: readonly Repo[], machine: CpuMachine, weigh?: (adapter: string, cores: number) => void): Promise<CpuWatch> => {
  const watch = watchCpu({ all: () => repos, cores: () => 5, machine, ...(weigh === undefined ? {} : { weigh }) });
  await watch.tick();
  return watch;
};

/** `n` more looks, a minute apart. */
const looks = async (watch: { readonly tick: () => Promise<void> }, next: () => void, n: number): Promise<void> => {
  for (let look = 0; look < n; look += 1) {
    next();
    await watch.tick();
  }
};

/** `n` looks of a watch on `repos` over `procs`, from a first one that only starts the count. */
const watched = async (repos: readonly Repo[], procs: readonly Played[], n: number, o: { readonly cores?: (p: Played, look: number) => number; readonly weigh?: (adapter: string) => void } = {}): Promise<void> => {
  const { machine, next } = played(procs, o.cores);
  const watch = await watching(repos, machine, o.weigh);
  await looks(watch, next, n).finally(watch.stop);
};

/** A machine whose processes spend `cores(look)` each minute, read at each look. It has no way to stop one. */
const played = (procs: readonly Played[], cores: (p: Played, look: number) => number = (p) => p.cores): { readonly machine: CpuMachine; readonly next: () => void } => {
  let look = 0;
  const spent = new Map<number, number>();
  const machine: CpuMachine = {
    table: () => Promise.resolve(ok(procs.map((p): Spent => ({ pid: p.pid, start: p.start?.(look) ?? 1, cpu: spent.get(p.pid) ?? 0, name: p.name })))),
    cwds: (pids) => Promise.resolve(new Map(procs.filter((p) => pids.includes(p.pid)).map((p) => [p.pid, p.cwd]))),
    marks: (pids) => Promise.resolve(new Map(procs.filter((p) => pids.includes(p.pid)).map((p) => [p.pid, p.mark]))),
    now: () => look * MINUTE,
    mark: MINE,
  };
  const next = (): void => {
    look += 1;
    for (const p of procs) spent.set(p.pid, (spent.get(p.pid) ?? 0) + cores(p, look) * (MINUTE / 1000));
  };
  return { machine, next };
};

describe('one worker never takes the machine', () => {
  it('reserves measured CPU by adapter under load: light workers get nine slots while a heavy kind waits', async () => {
    const { repo, said } = repoWith(['codex', 'raw-ollama']);
    const { machine, next } = played([
      { pid: 100, name: 'client', cwd: '/co/7', mark: MINE, cores: 0.04 },
      { pid: 101, name: 'tool', cwd: '/co/7/tools', mark: MINE, cores: 0.06 },
      { pid: 200, name: 'model-server', cwd: '/co/8', mark: MINE, cores: 4 },
      { pid: 102, name: 'a worker’s test run', cwd: '/co/7', mark: LEG, cores: 7 },
      { pid: 300, name: 'outside', cwd: '/co/7', mark: '', cores: 20 },
    ]);
    const pressure = createPressure({ bus: createBus(), load: () => ({ avg: 24, cores: 10 }) });
    const fleet = createFleet({ global: () => ({ workers: 9 }), machine: { totalBytes: 16 * 1024 ** 3, cores: 10 }, pressure: pressure.admission, cpuBudget: pressure.cpuBudget });
    const slots = createSemaphore(fleet.caps);
    const watch = watchCpu({ all: () => [repo], cores: () => 5, machine, weigh: (adapter, cores) => { fleet.weighCpu(adapter, cores); } });
    const seen = recording();
    const store = freshStore();
    expect(store.ensureTask('heavy-next', 'run the heavy worker', 'implement').ok).toBe(true);
    const gate = createGate({ store, bus: seen.bus, slots, quota: NO_QUOTA, repo: '/r', limits: () => fleet.of('/r'), holds: fleet.holds, slowed: fleet.slowed, assign: { rank: () => [{ adapter: 'raw-ollama', model: null }] }, doors: NO_DOORS });
    const started: number[] = [];
    try {
      // The load cuts no count, measured or not: only the cores a measured worker books shrink with it.
      await watch.tick();
      expect(fleet.caps.all({ adapter: 'codex' })).toBe(9);
      await looks(watch, next, 1);
      expect(fleet.caps.all({ adapter: 'codex' })).toBe(9);
      expect(fleet.caps.all({ adapter: 'unknown' })).toBe(9);
      for (let i = 0; i < 9; i += 1) void slots.take(`light-${String(i)}`, '/r', 'build', () => ({ adapter: 'codex' })).then(() => { started.push(i); });
      await Promise.resolve();
      expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      const heavy = gate.slotFor({ taskId: 'heavy-next', mode: 'implement' });
      gate.freeSlot('light-0');
      expect(slots.state()).toEqual({ taken: 8, waiting: 1, limit: 9 });
      expect(slots.blockedBy('heavy-next')).toBe('cpu');
      expect(seen.seen.filter((e) => e.type === 'task.alert').at(-1)).toMatchObject({ taskId: 'heavy-next', detail: 'queued · build · next for a slot · slowed: CPU 4.0 cores a worker' });
      for (let i = 1; i < 9; i += 1) gate.freeSlot(`light-${String(i)}`);
      await expect(heavy).resolves.toBeUndefined();
      expect(slots.state()).toEqual({ taken: 1, waiting: 0, limit: 9 });
      expect(said()).toEqual([]);
    } finally {
      watch.stop();
    }
  });

  /** A machine of `cores` whose load is `avg`, room for as many workers as its cores hold, and what each start was. */
  const unmeasured = (cores: number, avg = 0, count: Count = 'fixed') => {
    const pressure = createPressure({ bus: createBus(), load: () => ({ avg, cores }) });
    const fleet = createFleet({ global: () => ({}), count: () => count, machine: { totalBytes: 64 * 1024 ** 3, cores }, pressure: pressure.admission, cpuBudget: pressure.cpuBudget });
    const slots = createSemaphore(fleet.caps);
    const started: string[] = [];
    const ask = (lane: Lane, id: string, adapter = 'codex'): void => {
      void slots.lane(lane).take(id, '/r', lane === 'review' ? 'review' : 'build', () => ({ adapter })).then(() => { started.push(id); });
    };
    /** `n` builds and `n` reviews asked for in turn, on two kinds. */
    const mixed = async (n: number): Promise<void> => {
      for (let i = 0; i < n; i += 1) {
        ask('work', `b${String(i)}`);
        ask('review', `r${String(i)}`, 'raw-ollama');
      }
      await Promise.resolve();
    };
    return { fleet, slots, started, ask, mixed };
  };

  it.each([['calm', 0], ['loaded', 24]])('starts builds and reviews nobody measured up to the machine’s cores between them, on a %s machine', async (_how, avg) => {
    const { slots, started, mixed } = unmeasured(10, avg);
    await mixed(9);
    expect(started).toEqual(['b0', 'r0', 'b1', 'r1', 'b2', 'r2', 'b3', 'r3', 'b4', 'r4']);
    expect([slots.blockedBy('b5'), slots.blockedBy('r5')]).toEqual(['cpu', 'cpu']);
    // A freed core goes to a review, though a build gave it back and builds wait.
    slots.release('/r', 'b0');
    await Promise.resolve();
    expect(started.slice(10)).toEqual(['r5']);
  });

  it.each([['nobody measured', undefined, 9, 1], ['measured at three cores', 3, 3, 1], ['measured at two and a half', 2.5, 3, 2]])('starts reviews beside builds %s that fill their share, up to the machine’s cores', async (_how, cores, builds, reviews) => {
    const { fleet, slots, started, ask } = unmeasured(10);
    if (cores !== undefined) fleet.weighCpu('codex', cores);
    for (let i = 0; i < 9; i += 1) ask('work', `b${String(i)}`);
    await Promise.resolve();
    expect(started.length).toBe(builds);
    for (let i = 0; i < 4; i += 1) ask('review', `r${String(i)}`, 'raw-ollama');
    await Promise.resolve();
    expect([started.slice(builds), slots.blockedBy(`r${String(reviews)}`)]).toEqual([['r0', 'r1'].slice(0, reviews), 'cpu']);
  });

  it('books a kind’s measurement in place of the one core once it comes, for what runs and what waits', async () => {
    const { fleet, slots, started, mixed } = unmeasured(10);
    await mixed(9);
    expect(started.length).toBe(10);
    // Five builds at half a core free two and a half: two more reviews, which still book one each.
    fleet.weighCpu('codex', 0.5);
    slots.admit();
    await Promise.resolve();
    expect(started.slice(10)).toEqual(['r5', 'r6']);
    fleet.weighCpu('raw-ollama', 0.5);
    slots.admit();
    await Promise.resolve();
    expect(started.length).toBe(18);
  });

  it.each([['build', 'review'], ['review', 'build']] as const)('runs a %s and a %s together on two cores, and no second build', async (...order) => {
    const { slots, started, ask } = unmeasured(2);
    for (const kind of order) ask(kind === 'review' ? 'review' : 'work', kind);
    ask('work', 'next');
    await Promise.resolve();
    expect([started, slots.state().waiting]).toEqual([order, 1]);
  });

  it('runs one start at a time on one core', async () => {
    const { slots, started, ask } = unmeasured(1);
    ask('work', 'b0');
    ask('review', 'r0');
    await Promise.resolve();
    expect([started, slots.blockedBy('r0')]).toEqual([['b0'], 'cpu']);
    slots.release('/r', 'b0');
    await Promise.resolve();
    expect(started).toEqual(['b0', 'r0']);
  });

  it('says on a review’s row why it waits for cores, and starts it before a build', async () => {
    const { fleet, slots, started, ask } = unmeasured(3);
    const { bus, seen } = recording();
    const store = freshStore();
    const waits = filedTask({ store }, 'review the change', { reviewOf: '3' });
    const gate = createGate({ store, bus, slots, quota: NO_QUOTA, repo: '/r', limits: () => fleet.of('/r'), holds: fleet.holds, slowed: fleet.slowed, assign: { rank: () => [{ adapter: 'codex', model: null }] }, doors: NO_DOORS });
    for (const id of ['b0', 'b1', 'b2']) ask('work', id);
    ask('review', 'r0');
    const review = gate.slotFor({ taskId: waits, mode: 'review' });
    expect(seen.filter((e) => e.type === 'task.alert').at(-1)).toMatchObject({ taskId: waits, detail: 'queued · review · next for a slot · slowed: CPU budget in use' });
    slots.release('/r', 'b0');
    await expect(review).resolves.toBeUndefined();
    expect([started, slots.state().taken, slots.reviews().taken]).toEqual([['b0', 'b1', 'r0'], 1, 2]);
    gate.freeSlot(waits);
    await Promise.resolve();
    expect(started).toEqual(['b0', 'b1', 'r0', 'b2']);
  });

  it('ages a build that reviews keep passing for the machine’s cores, so it starts within a bounded count', async () => {
    const { slots, started, ask } = unmeasured(3);
    ask('work', 'b0');
    for (const id of ['r0', 'r1']) ask('review', id);
    ask('work', 'b1');
    await Promise.resolve();
    for (let i = 0; i < 8 && !started.includes('b1'); i += 1) {
      ask('review', `r${String(i + 2)}`);
      slots.release('/r', `r${String(i)}`);
      await Promise.resolve();
    }
    expect(started).toEqual(['b0', 'r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'b1']);
  });

  it('holds no unmeasured start on cores where memory alone makes the count', async () => {
    const { started, mixed } = unmeasured(4, 0, 'memory');
    await mixed(9);
    expect(started.length).toBe(18);
  });

  it('reads ps’s CPU time in each of its shapes', () => {
    expect(['1:29.53', '360:03.67', '01:02:03', '2-03:04:05'].map(cpuSeconds)).toEqual([89.53, 21_603.67, 3723, 183_845]);
    expect(cpuSeconds('soon')).toBeNull();
  });

  it.each([['the daemon’s own', MINE], ['a worker’s leg', LEG]])('says once, on the task whose checkout holds processes marked %s, that it is over budget for ten looks, and stops nothing', async (_whose, mark) => {
    const { repo, said, ids } = repoWith();
    const [seven] = ids;
    const { machine, next } = played([
      { ...RUNAWAY, mark },
      { pid: 200, name: 'node', cwd: '/co/8', mark: legMark(), cores: 1 },
      { pid: 300, name: 'spotlight', cwd: '/co/7', mark: '', cores: 8 },
      { pid: 400, name: 'node', cwd: '/elsewhere', mark: MINE, cores: 9 },
    ]);
    const watch = await watching([repo], machine);
    try {
      await looks(watch, next, LOOKS - 1);
      expect(said()).toEqual([]);
      await looks(watch, next, 1);
      expect(said()).toEqual([[seven, 'it held 6.0 cores for 10 min (llama-server), over its budget of 5 — it goes on; /pause 1 holds it, and workerCores in limits sets the budget']]);
      await looks(watch, next, LOOKS);
      expect(said().length).toBe(1);
    } finally {
      watch.stop();
    }
  });

  it('counts looks in a row: a minute under its budget starts the count again', async () => {
    const { repo, said } = repoWith();
    const dip = LOOKS - 1;
    await watched([repo], [{ ...RUNAWAY, mark: MINE }], dip + LOOKS - 1, { cores: (p, look) => (look === dip ? 1 : p.cores) });
    expect(said()).toEqual([]);
  });

  it('never charges another daemon’s leg or an unreadable mark, and tells start admission nothing of a worker', async () => {
    const { repo, said } = repoWith(['raw-ollama', 'raw-ollama']);
    const { pid, start } = thisOwner();
    const weighed: string[] = [];
    await watched([repo], [
      { ...RUNAWAY, pid: 101, mark: `${markOf({ pid, start: start - 1 })}.7` },
      { ...RUNAWAY, pid: 102, mark: `${markOf({ pid: pid + 1, start })}.7` },
      { ...RUNAWAY, pid: 103, mark: `${LEG}.1` },
      { ...RUNAWAY, pid: 104, mark: `${MINE}.leg` },
      { ...RUNAWAY, pid: 105, cwd: '/co/8', cores: 4 },
    ], LOOKS + 1, { weigh: (adapter) => { weighed.push(adapter); } });
    expect([said(), weighed]).toEqual([[], []]);
  });

  it.each(['a room', 'a worker whose terminal you opened'])('says nothing of %s', async (kind) => {
    const { store, repo, said } = repoWith([], kind === 'a room' ? [] : ['1']);
    if (kind === 'a room') expect(store.updateTask('1', { room: 'session-1' }).ok).toBe(true);
    await watched([repo], [RUNAWAY, { ...RUNAWAY, pid: 101, mark: MINE }], LOOKS + 1);
    expect(said()).toEqual([]);
  });

  it.each([
    ['a start read a second apart is the same process', (look: number) => 1_000_000 + (look % 2), 1],
    ['a reused pid is another', (look: number) => 1_000_000 + look * 3600, 0],
  ])('%s', async (_what, start, pauses) => {
    const { repo, said } = repoWith();
    await watched([repo], [{ ...RUNAWAY, start }], LOOKS);
    expect(said().length).toBe(pauses);
  });

  it('charges a worker in the second repo to its own task, and counts its children together', async () => {
    const [first, second] = [repoWith(), repoWith()];
    for (const [at, id] of second.ids.entries()) expect(second.store.updateTask(id, { worktree: `/other/${String(at)}` }).ok).toBe(true);
    await watched([first.repo, second.repo], [{ ...RUNAWAY, cwd: '/other/0', cores: 3 }, { ...RUNAWAY, pid: 101, cwd: '/other/0/app', cores: 2 }], LOOKS + 1);
    expect([first.said(), second.said().map(([id]) => id)]).toEqual([[], [second.ids[0]]]);
  });
});

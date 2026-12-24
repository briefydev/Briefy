// The plan's pace and free memory on a running daemon: heard off the bus, read on a stated clock, and fed to the one
// semaphore through the fleet's caps — so a start slows under either, starts again as each eases, never on the
// machine's load, and an owner's answer, which takes no slot, never waits on any of it. Every reading is stated.
import { platform } from 'node:os';
import { describe, expect, it } from 'vitest';
import { PRESSURE, QUOTA } from '../core/budgets.js';
import { createBus, type EventBus } from '../core/events.js';
import { machineHolds, type Machine } from '../core/limits.js';
import type { Load } from '../core/pressure.js';
import { createSemaphore } from '../core/semaphore.js';
import { NO_AUTH } from '../evals/scripted.js';
import { UNREACHABLE } from '../providers/retry.js';
import { tempRepo } from '../workers/fixture.js';
import { createAsker } from './ask.js';
import { bootShared } from './boot.js';
import type { Assign, Placement } from './assign.js';
import { freshStore, NO_DOORS, NO_QUOTA, recording } from './fixture.js';
import { createGate } from './gate.js';
import { createFleet } from './limits.js';
import { CALM_LOAD, createPressure, freeOfMeminfo, freeOfSysctl, machineMemory, sampledOff } from './pressure.js';
import { relayed } from './task-fixture.js';

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const MB = 1_048_576;
const CAP = 6;
/** Stated, so the machine's own ceiling never decides a number here: the cap is the owner's six, and its calm 8 GB
 *  budget easily holds six workers, so only low memory holds one back. */
const ROOMY: Machine = { totalBytes: 16_384 * MB, cores: 32 };
/** Three times what eight cores carry calmly. */
const BUSY: Load = { avg: 24, cores: 8 };

/** The five-hour window, `used` spent with four hours of five to go: 0.875 spent is an eighth over four fifths. */
const quota = (status: 'allowed' | 'allowed_warning' | 'rejected', used: number | null): Parameters<EventBus['emit']>[0] => ({ type: 'worker.quota', adapter: 'codex', status, utilization: used, resetsAt: NOW + 4 * HOUR, window: 'five_hour' });

type Daemon = {
  bus: EventBus; setMemory: (free: number | null) => void; setNow: (t: number) => void;
  fleet: ReturnType<typeof createFleet>; slots: ReturnType<typeof createSemaphore>; stop: () => void;
};

/** A daemon's pressure over a stated load, free memory and clock, its fleet, and its one semaphore, wired as
 *  `bootShared` wires them. */
const daemon = (load: Load = CALM_LOAD, memory: number | null = null): Daemon => {
  const bus = createBus();
  let free = memory;
  let at = NOW;
  const pressure = createPressure({ bus, load: () => load, memory: () => free, now: () => at });
  const fleet = createFleet({ global: () => ({ workers: CAP }), machine: ROOMY, pressure: pressure.admission, login: pressure.login, budget: pressure.budget });
  const slots = createSemaphore(fleet.caps);
  const stop = pressure.watch(slots.admit, HOUR);
  return { bus, setMemory: (f) => { free = f; }, setNow: (t) => { at = t; }, fleet, slots, stop };
};

/** The plan alone, on a calm machine: what each signal heard leaves of the cap. */
const planOnly = (): { bus: EventBus; p: ReturnType<typeof createPressure> } => {
  const bus = createBus();
  return { bus, p: createPressure({ bus, load: () => CALM_LOAD, now: () => NOW }) };
};

/** A start asked for now, and whether it has been granted yet. */
const waiter = (slots: ReturnType<typeof createSemaphore>, id: string): readonly string[] => {
  const started: string[] = [];
  void slots.take(id).then(() => started.push(id));
  return started;
};

/** Every slot pressure leaves taken by `running`: a start asked for waits, slowed for `why`, and goes once `ease` lifts it. */
const heldThenStarted = async (d: ReturnType<typeof daemon>, why: string, ease: () => void, running: readonly string[] = ['r1']): Promise<void> => {
  for (const id of running) await d.slots.take(id);
  const started = waiter(d.slots, 'w1');
  d.slots.admit();
  await Promise.resolve();
  expect(started).toEqual([]);
  expect(d.fleet.slowed()).toBe(why);
  ease();
  await Promise.resolve();
  expect(started).toEqual(['w1']);
  expect(d.fleet.slowed()).toBe('');
  d.stop();
};

/** Where a start runs on the plan whose window `quota` states, and where one billed to the owner's key runs (S213). */
const ON_A_PLAN: readonly Placement[] = [{ adapter: 'codex', model: null }];
const ON_A_KEY: readonly Placement[] = [{ adapter: 'raw-openai', model: null, billed: true }];

/** A gate over the daemon's slots that places each task where `rank` says: how to ask for a slot, and every row a task was shown. */
const gateOver = (d: Daemon, rank: Assign['rank']): { readonly ask: (id: string) => Promise<void>; readonly rows: (id: string) => readonly string[] } => {
  const seen = recording();
  const store = freshStore();
  const gate = createGate({ store, bus: seen.bus, slots: d.slots, quota: NO_QUOTA, repo: '/a', limits: () => d.fleet.of('/a'), holds: d.fleet.holds, slowed: d.fleet.slowed, assign: { rank }, doors: NO_DOORS });
  return { ask: (id) => {
    const filed = store.ensureTask(id, 'wait for pressure to ease', 'implement');
    if (!filed.ok) return Promise.reject(filed.error);
    return gate.slotFor({ taskId: id, mode: 'implement' });
  }, rows: (id) => seen.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : [])) };
};

/** One slot taken by r1, and t1 asked for through the gate: the start t1 waits on, and what its queued row said. */
const queuedRow = async (d: Daemon, rank: () => readonly Placement[] = () => ON_A_PLAN): Promise<{ slot: Promise<unknown>; row: readonly string[] }> => {
  const { ask, rows } = gateOver(d, rank);
  await d.slots.take('r1');
  const slot = ask('t1');
  return { slot, row: rows('t1') };
};

describe('pressure on a running daemon', () => {
  it('lowers the cap on a plan signal heard from any repo, and lifts it when the window says it is clear', () => {
    const { bus, p } = planOnly();
    expect(p.admission(CAP)).toEqual({ cap: CAP, why: '' });
    bus.forRepo('/a').emit(quota('allowed', 0.875));
    expect(p.admission(CAP)).toEqual({ cap: 1, why: 'plan 88% used' });
    // The same window heard again replaces the last reading: an easing is never outvoted by an older one.
    bus.emit(quota('allowed', 0.125));
    expect(p.admission(CAP)).toEqual({ cap: CAP, why: '' });
  });

  it('never lowers the count under load, and shrinks only the cores measured workers book', () => {
    // The run of 2026-12-16: eight starts under a limit of six at 1.2 a core on ten cores. The load cut six to five,
    // and three waited 66 to 108 s where two would have.
    const p = createPressure({ bus: createBus(), load: () => ({ avg: 12, cores: 10 }), now: () => NOW });
    expect(p.admission(CAP)).toEqual({ cap: CAP, why: '' });
    expect(p.admission(CAP, { adapter: 'some-adapter' })).toEqual({ cap: CAP, why: '' });
    expect(p.cpuBudget(9)).toBeCloseTo(7.5);
  });

  it('asks the queue again on every plan signal, and not once it is stopped', () => {
    const { bus, p } = planOnly();
    let asked = 0;
    const stop = p.watch(() => (asked += 1), HOUR);
    bus.emit(quota('allowed', 0.125));
    // Another event is none of its business.
    bus.emit({ type: 'wip.changed', taken: 0, waiting: 0, limit: CAP });
    expect(asked).toBe(1);
    stop();
    bus.emit(quota('allowed', 0.125));
    expect(asked).toBe(1);
  });

  it('holds a start while the plan presses and starts it on the signal that it eased, never the owner’s own numbers', async () => {
    const d = daemon();
    d.bus.emit(quota('allowed', 0.875));
    await heldThenStarted(d, 'plan 88% used', () => {
      // `/status` and every row still read the owner's six: pressure only ever lowers what a start meets.
      expect(d.fleet.of('').workers).toBe(CAP);
      d.bus.emit(quota('allowed', 0.125));
    });
  });

  it('starts up to the owner’s cap under load, and names no load on the fleet', async () => {
    const d = daemon(BUSY);
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) void d.slots.take(id);
    await Promise.resolve();
    expect(d.slots.state()).toEqual({ taken: CAP, waiting: 0, limit: CAP });
    expect(d.fleet.slowed()).toBe('');
    d.stop();
  });

  it('holds a start while memory is low, never stops a running worker, and starts it once memory eases (S196)', async () => {
    // 5% free of a calm 30%: a sixth of the 8 GB budget, 1365 MB — one weighed 800 MB worker, and no second.
    const d = daemon(CALM_LOAD, 0.05);
    d.fleet.weigh('codex', 800 * MB);
    await heldThenStarted(d, 'memory 5% free', () => {
      // Held in bytes, not in workers: the count still reads the owner's six, and the running start keeps its bytes.
      expect(d.slots.state()).toEqual({ taken: 1, waiting: 1, limit: CAP });
      expect(d.slots.bytes?.()).toEqual({ reserved: 800 * MB, budget: Math.floor((8192 * MB * 0.05) / 0.3) });
      d.setMemory(0.45);
      d.slots.admit();
    });
    expect(d.slots.state()).toEqual({ taken: 2, waiting: 0, limit: CAP });
  });

  it('says on a waiting row that low memory holds it', async () => {
    const d = daemon(CALM_LOAD, 0.05);
    d.fleet.weigh('codex', 800 * MB);
    const { slot, row } = await queuedRow(d);
    expect(row).toEqual(['queued · build · next for a slot · slowed: memory 5% free']);
    d.setMemory(null);
    d.slots.admit();
    await slot;
    d.stop();
  });

  it('holds by the plan alone under load, and lifts the hold when the plan eases', () => {
    const d = daemon(BUSY);
    d.bus.emit(quota('allowed', 0.875));
    expect(d.fleet.slowed()).toBe('plan 88% used');
    expect(d.fleet.caps.all()).toBe(1);
    d.bus.emit(quota('allowed', 0.125));
    expect(d.fleet.caps.all()).toBe(CAP);
    d.stop();
  });

  it('is not pressed by the windows a signal lists for the usage card', () => {
    const cap = (more: object): unknown => {
      const bus = createBus(), pressure = createPressure({ bus, load: () => CALM_LOAD, now: () => NOW });
      bus.emit({ ...quota('allowed', null), ...more });
      return pressure.admission(CAP);
    };
    expect(cap({ chat: true, windows: [{ window: 'five_hour', utilization: 1, resetsAt: NOW + 4 * HOUR, status: 'rejected' }] })).toEqual(cap({}));
    expect(cap({ utilization: 1, status: 'rejected' })).not.toEqual(cap({}));
  });

  it('holds starts on a no that names no reopening time only until the longest backoff on it is over', async () => {
    const d = daemon();
    // What a room's refusal sends (`room-quota.ts`), and nothing after it: its room went on in another CLI.
    d.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'rejected', utilization: null, resetsAt: null, window: 'unknown' });
    d.setNow(NOW + QUOTA.unnamedMs - 1);
    await heldThenStarted(d, 'plan window shut', () => {
      // The clock's next ask, past the hold: the start goes.
      d.setNow(NOW + QUOTA.unnamedMs);
      d.slots.admit();
    });
  });

  it('answers the owner while every slot is taken and starts are slowed: an answer takes no slot', async () => {
    const d = daemon(BUSY);
    d.bus.emit(quota('rejected', null));
    await d.slots.take('r1');
    void d.slots.take('w1');
    expect(d.slots.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
    const asker = createAsker(d.bus);
    const answered = asker.ask('Merge it?', ['yes', 'no']);
    const card = asker.pending()[0];
    expect(card).toBeDefined();
    expect(asker.answer(card?.questionId ?? '', 'yes')).toBe(true);
    await expect(answered).resolves.toBe('yes');
    // The queue never moved for it.
    expect(d.slots.state()).toEqual({ taken: 1, waiting: 1, limit: 1 });
    d.stop();
  });

  it('says on a waiting row that pressure holds it, and starts it once the plan eases', async () => {
    const d = daemon();
    d.bus.emit(quota('allowed', 0.875));
    const { slot, row } = await queuedRow(d);
    expect(row).toEqual(['queued · build · next for a slot · slowed: plan 88% used']);
    d.bus.emit(quota('allowed', 0.125));
    await expect(slot).resolves.toBeUndefined();
    d.stop();
  });
});

describe('a waiting row whose limit changes while no slot moves', () => {
  it('names the limit that holds it now, writes nothing while that stands, and stops listening once nothing waits', async () => {
    const d = daemon();
    const { ask, rows } = gateOver(d, () => ON_A_PLAN);
    for (let i = 1; i <= CAP; i += 1) await d.slots.take(`r${String(i)}`);
    const slot = ask('t1');
    const full = `queued · build · next for a slot · ${String(CAP)} of ${String(CAP)} running`;
    const slowed = 'queued · build · next for a slot · slowed: plan 88% used';
    d.bus.emit(quota('allowed', 0.875));
    expect(rows('t1')).toEqual([full, slowed]);
    d.slots.admit();
    // The same limit, a little fuller: the reading moved and the hold did not, so no row is written for it.
    d.bus.emit(quota('allowed', 0.9));
    expect(d.fleet.slowed(ON_A_PLAN[0])).toBe('plan 90% used');
    expect(rows('t1')).toEqual([full, slowed]);
    d.bus.emit(quota('allowed', 0.125));
    expect(rows('t1')).toEqual([full, slowed, full]);
    d.slots.release('', 'r1');
    await slot;
    d.bus.emit(quota('allowed', 0.875));
    expect(rows('t1')).toEqual([full, slowed, full, 'starting']);
    d.stop();
  });
});

/** 2026-10-28: one ChatGPT login ran every Codex worker, up to nine at once, and its streams dropped several at the same
 *  second (19:40:17, four tasks), every ten minutes; each task's next try met the same login as loaded as before. */
describe('streams the vendor closed together on one login', () => {
  const CLOSED = 'stream disconnected before completion: websocket closed by server before response.completed';
  const ON_THE_LOGIN = { adapter: 'codex-native' } as const;
  /** Task `id`'s Codex worker on that login retries once on `reason`, through the real leg relay, onto the daemon's bus. */
  const retried = (d: Daemon, id: string, reason: string): Promise<void> => {
    const store = freshStore();
    store.ensureTask(id, 'work', 'implement');
    return relayed({ store, bus: d.bus }, id, [{ type: 'retry', attempt: 1, of: 5, inMs: null, reason }], { adapter: 'codex-native', input: 'work' });
  };

  it('halves the cap a start on that login meets, says so on its queued row, and lifts it once the hold is over', async () => {
    const d = daemon();
    // One close alone, and a lost network beside it, are no limit of the login's.
    await retried(d, '7', CLOSED);
    await retried(d, '8', UNREACHABLE);
    expect(d.fleet.caps.all(ON_THE_LOGIN)).toBe(CAP);
    await retried(d, '9', CLOSED);
    expect(d.fleet.caps.all(ON_THE_LOGIN)).toBe(CAP / 2);
    expect(d.fleet.caps.all({ adapter: 'codex' })).toBe(CAP);
    for (const id of ['r2', 'r3']) await d.slots.take(id);
    const { slot, row } = await queuedRow(d, () => [{ adapter: 'codex-native', model: null }]);
    expect(row).toEqual(['queued · build · next for a slot · slowed: codex-native closed 2 sessions at once']);
    d.setNow(NOW + PRESSURE.drops.holdMs);
    d.slots.admit();
    await expect(slot).resolves.toBeUndefined();
    d.stop();
  });

  it('runs at most four sessions on one login however calm, says so on the fifth row, and starts it when one ends', async () => {
    const d = daemon();
    const { ask, rows } = gateOver(d, () => [{ adapter: 'codex-native', model: null }]);
    for (const id of ['c1', 'c2', 'c3', 'c4']) await ask(id);
    const fifth = ask('c5');
    // The daemon's six still have room, for a start on any other login.
    await d.slots.take('o1', '/a', 'build', () => ({ adapter: 'codex' }));
    expect([d.slots.state().taken, d.slots.blockedBy('c5')]).toEqual([5, 'login']);
    expect(rows('c5')).toEqual(['queued · build · next for a slot · slowed: codex-native login holds 4 sessions at once']);
    d.slots.release('/a', 'c1');
    await expect(fifth).resolves.toBeUndefined();
    d.stop();
  });
});

/** The goal's day: the owner's plan is at 90% of its seven-day window, and the work has moved to the API key (S213). */
describe('a plan at 90% and work billed to a key', () => {
  const planAt90 = (d: Daemon): void => {
    d.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed_warning', utilization: 0.9, resetsAt: NOW + 120 * HOUR, window: 'seven_day' });
  };
  const KEY = { adapter: 'raw-openai', billed: true } as const;
  const PLAN = { adapter: 'codex' } as const;
  /** A gate over the daemon whose rank places 'key…' tasks on the key and every other task on the plan; what each row said. */
  const gated = (d: Daemon): { readonly ask: (id: string) => Promise<void>; readonly said: (id: string) => string } => {
    const { ask, rows } = gateOver(d, (t) => (t.taskId.startsWith('key') ? ON_A_KEY : ON_A_PLAN));
    return { ask, said: (id) => rows(id).at(-1) ?? '' };
  };

  it('starts a key start up to the owner\'s cap while a plan start behind the same window waits, slowed by the plan', async () => {
    const d = daemon();
    planAt90(d);
    const { ask, said } = gated(d);
    await d.slots.take('r1');
    const plan = ask('plan1');
    const key = ask('key1');
    await expect(key).resolves.toBeUndefined();
    expect(said('plan1')).toBe('queued · build · next for a slot · slowed: plan 90% used');
    // Five more key starts: the cap is the owner's six, not the plan's one.
    for (const id of ['key2', 'key3', 'key4', 'key5']) await ask(id);
    expect(d.slots.state()).toMatchObject({ taken: 6, waiting: 1 });
    d.stop();
    void plan.catch(() => undefined);
  });

  it('never lets a plan start waiting ahead hold a key start back, and holds neither by the load', async () => {
    const d = daemon(BUSY);
    planAt90(d);
    const { ask, said } = gated(d);
    await d.slots.take('r1', '', 'build', () => KEY);
    await d.slots.take('r2', '', 'build', () => KEY);
    void ask('plan1').catch(() => undefined);
    await expect(ask('key1')).resolves.toBeUndefined();
    expect(said('plan1')).toBe('queued · build · next for a slot · slowed: plan 90% used');
    d.stop();
  });

  it('reads the owner\'s cap in the daemon\'s limit while key work runs, queue or none, and the plan\'s one for plan work alone', async () => {
    const d = daemon();
    planAt90(d);
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) await d.slots.take(id, '', 'build', () => KEY);
    expect(d.slots.state()).toEqual({ taken: 6, waiting: 0, limit: CAP });
    void d.slots.take('plan1', '', 'build', () => PLAN).catch(() => undefined);
    expect(d.slots.state()).toEqual({ taken: 6, waiting: 1, limit: CAP });
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6']) d.slots.release('', id);
    // The plan start got a freed slot, and it is all that runs: the plan's one is the limit.
    expect(d.slots.state()).toEqual({ taken: 1, waiting: 0, limit: 1 });
    d.stop();
  });

  it('asks rank once for each waiting task in a pass that starts them, never once per comparison', async () => {
    const d = daemon();
    planAt90(d);
    let ranked = 0;
    const { ask } = gateOver(d, () => {
      ranked += 1;
      return ON_A_PLAN;
    });
    await d.slots.take('r1');
    const waits = ['p1', 'p2', 'p3', 'p4'].map(ask);
    ranked = 0;
    // The plan eases: one admit pass starts all four, deciding again after each start.
    d.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: 0.1, resetsAt: NOW + 120 * HOUR, window: 'seven_day' });
    expect(ranked).toBe(4);
    await Promise.all(waits);
    expect(d.slots.state()).toMatchObject({ taken: 5, waiting: 0 });
    d.stop();
  });

  it('answers each placement its own cap and reason on the fleet', () => {
    const d = daemon();
    planAt90(d);
    expect(d.fleet.caps.all(PLAN)).toBe(1);
    expect(d.fleet.slowed(PLAN)).toBe('plan 90% used');
    expect(d.fleet.caps.all(KEY)).toBe(CAP);
    expect(d.fleet.slowed(KEY)).toBe('');
    // A start whose placement is unknown meets every plan's window.
    expect(d.fleet.caps.all()).toBe(1);
    // A plan the start is not on never slows it either.
    expect(d.fleet.caps.all({ adapter: 'raw-ollama' })).toBe(CAP);
    d.stop();
  });
});

describe('the load a boot reads', () => {
  /** What a booted daemon's starts meet, booted with `load` stated or not — on whatever this host is carrying now. */
  const bootedWith = async (load?: () => Load, memory?: () => number | null): Promise<{ readonly cap: number; readonly slowed: string }> => {
    const shared = await bootShared({ cwd: await tempRepo(), db: ':memory:', auth: NO_AUTH, workers: 'none', preferred: null, machine: ROOMY, ...(load === undefined ? {} : { load }), ...(memory === undefined ? {} : { memory }) });
    if (!shared.ok) throw new Error(shared.error);
    const said = { cap: shared.value.slots.state().limit, slowed: shared.value.limits.slowed() };
    await shared.value.close();
    return said;
  };

  // Nothing names a count here, so a start meets what the stated machine holds.
  it('slows no start on the load a boot states, nor on the box it runs on', async () => {
    expect(await bootedWith()).toEqual({ cap: machineHolds(ROOMY), slowed: '' });
    expect(await bootedWith(() => BUSY)).toEqual({ cap: machineHolds(ROOMY), slowed: '' });
  });

  it('slows starts on the free memory a boot states, and reads none of the box’s own otherwise (S196)', async () => {
    // Memory is held in bytes (goal brief 4): the count stays what the machine holds, and the reason still says memory.
    expect(await bootedWith(undefined, () => 0.1)).toEqual({ cap: machineHolds(ROOMY), slowed: 'memory 10% free' });
  });
});

describe('the free memory this host reads (S196)', () => {
  it('reads macOS’s kern.memorystatus_level as the share free', () => {
    // What `sysctl -n kern.memorystatus_level` printed on the owner's Mac at 18:3x.
    expect(freeOfSysctl('45\n')).toBe(0.45);
    expect(freeOfSysctl('0')).toBe(0);
    expect(freeOfSysctl('100')).toBe(1);
    expect(freeOfSysctl('')).toBeNull();
    expect(freeOfSysctl('101')).toBeNull();
    expect(freeOfSysctl('sysctl: unknown oid')).toBeNull();
  });

  it('reads Linux’s MemAvailable over MemTotal, never MemFree', () => {
    const meminfo = 'MemTotal:       16000000 kB\nMemFree:          400000 kB\nMemAvailable:    4000000 kB\nBuffers:          100000 kB\n';
    expect(freeOfMeminfo(meminfo)).toBe(0.25);
    expect(freeOfMeminfo('MemTotal:       16000000 kB\nMemFree:          400000 kB\n')).toBeNull();
    expect(freeOfMeminfo('MemTotal:              0 kB\nMemAvailable:    4000000 kB\n')).toBeNull();
  });

  // E171 at load 14–25 (2026-10-28): each window's `sysctl` was a process started on the daemon's loop, 10% of a 794 ms hold.
  it('asks the OS once at the first ask, then off the loop at most once inside its window, answering the newest meanwhile', async () => {
    let at = NOW;
    let [firsts, agains] = [0, 0];
    let answer: (n: number) => void = () => undefined;
    const read = sampledOff(() => (firsts += 1), () => new Promise<number>((resolve) => { agains += 1; answer = resolve; }), 1000, () => at);
    expect([read(), read()]).toEqual([1, 1]);
    at += 999;
    expect(read()).toBe(1);
    at += 1;
    expect([read(), read()]).toEqual([1, 1]);
    answer(2);
    await Promise.resolve();
    expect(read()).toBe(2);
    expect([firsts, agains]).toEqual([1, 1]);
  });

  it.runIf(['darwin', 'linux'].includes(platform()))('reads this host’s own as a share of one, never a percent', () => {
    // No machine running this suite is out of memory: some share is free, and no more than all of it.
    expect(machineMemory()).toBeGreaterThan(0);
    expect(machineMemory()).toBeLessThanOrEqual(1);
  });
});

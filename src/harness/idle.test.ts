// A daemon nobody uses goes (goal brief, 2026-10-18): the idle clock, and what holds it.
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { idleExit, idleRepos, idleServer, stayingFor, type Holds, type IdleExit, type IdleOptions, type IdleRepos, type RepoHolds, type Wake } from './idle.js';

const WAIT_MS = 1000;
const FREE: Omit<Holds, 'clients'> = { working: false, waiting: 0, schedules: 0, phone: false, browser: false, learning: false, timers: 0 };
const NOTHING: Holds = { clients: 0, ...FREE };

/** A clock that runs only when the test says: each timer is kept with its ms, and whether it was cancelled. */
const clock = (): { readonly after: NonNullable<IdleOptions['after']>; readonly timers: { ms: number; fn: () => void; cancelled: boolean }[] } => {
  const timers: { ms: number; fn: () => void; cancelled: boolean }[] = [];
  return {
    timers,
    after: (ms, fn) => {
      const t = { ms, fn, cancelled: false };
      timers.push(t);
      return () => { t.cancelled = true; };
    },
  };
};

/** Lets a fired check's awaited `stays` settle. */
const settled = (): Promise<void> => new Promise((r) => { setImmediate(r); });

/** After a fired check settles: nothing went, and `timers` clocks were ever started. */
const stayed = async (t: { readonly exits: () => number; readonly timers: readonly unknown[] }, timers: number): Promise<void> => {
  await settled();
  expect(t.exits()).toBe(0);
  expect(t.timers).toHaveLength(timers);
};

const idleWith = (stays: IdleOptions['stays']): { readonly idle: IdleExit; readonly exits: () => number; readonly lines: string[]; readonly timers: ReturnType<typeof clock>['timers'] } => {
  const c = clock();
  const lines: string[] = [];
  let exits = 0;
  const made = idleExit({ afterMs: WAIT_MS, stays, exit: () => { exits += 1; }, log: (l) => { lines.push(l); }, after: c.after });
  if (!made.ok) throw new Error(made.error);
  return { idle: made.value, exits: () => exits, lines, timers: c.timers };
};

/** The last client left and the first idle check fired. */
const checked = (stays: IdleOptions['stays']): ReturnType<typeof idleWith> => {
  const t = idleWith(stays);
  t.idle.clients(0);
  t.timers[0]?.fn();
  return t;
};

describe('idleExit', () => {
  it('goes once, after the wait, when the last client left and nothing holds it', async () => {
    const t = idleWith(() => null);
    t.idle.clients(0);
    expect(t.timers.map((x) => x.ms)).toEqual([WAIT_MS]);
    t.timers[0]?.fn();
    await settled();
    expect(t.exits()).toBe(1);
    expect(t.lines).toEqual(['idle for 0 min: no client, no work, no planned work — shutting down']);
    expect(t.timers).toHaveLength(1);
  });

  it('stays, and starts the clock again, while something holds it', async () => {
    const t = checked(() => 'planned work, a task or a room is at work');
    await stayed(t, 2);
    expect(t.timers[1]?.cancelled).toBe(false);
  });

  it('stops the clock when a client comes back', () => {
    const t = idleWith(() => null);
    t.idle.clients(0);
    t.idle.clients(1);
    expect(t.timers[0]?.cancelled).toBe(true);
    expect(t.timers).toHaveLength(1);
  });

  it('stays when a client came while it was asking', async () => {
    let answer: (v: string | null) => void = () => undefined;
    const t = idleWith(() => new Promise((r) => { answer = r; }));
    t.idle.clients(0);
    t.timers[0]?.fn();
    t.idle.clients(1);
    answer(null);
    await stayed(t, 1);
  });

  it('stays, says so and asks again when what holds it cannot be read', async () => {
    const t = checked(() => { throw new Error('store closed'); });
    await stayed(t, 2);
    expect(t.lines).toEqual(['idle check: what holds the daemon could not be read (store closed) — staying']);
  });

  it('stop cancels a running clock', () => {
    const t = idleWith(() => null);
    t.idle.clients(0);
    t.idle.stop();
    expect(t.timers[0]?.cancelled).toBe(true);
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])('refuses a wait of %s ms', (afterMs) => {
    const made = idleExit({ afterMs, stays: () => null, exit: () => undefined, log: () => undefined });
    expect(made.ok ? '' : made.error).toBe(`an idle wait must be a positive number of ms, not ${String(afterMs)}`);
  });
});

describe('idleServer', () => {
  const served = (holds: Omit<Holds, 'clients'>, afterMs = WAIT_MS): { readonly server: EventEmitter; readonly exits: () => number; readonly lines: string[]; readonly timers: ReturnType<typeof clock>['timers']; readonly stop: () => void } => {
    const c = clock();
    const server = new EventEmitter();
    const lines: string[] = [];
    let exits = 0;
    const idle = idleServer(server, { afterMs, holds: () => holds, exit: () => { exits += 1; }, log: (l) => { lines.push(l); }, after: c.after });
    return { server, exits: () => exits, lines, timers: c.timers, stop: idle.stop };
  };

  it('starts the clock at once, stops it for a client and starts it again when the last one leaves', async () => {
    const s = served(FREE);
    expect(s.timers).toHaveLength(1);
    const a = new EventEmitter();
    const b = new EventEmitter();
    s.server.emit('connection', a);
    s.server.emit('connection', b);
    expect(s.timers[0]?.cancelled).toBe(true);
    a.emit('close');
    expect(s.timers).toHaveLength(1);
    b.emit('close');
    expect(s.timers).toHaveLength(2);
    s.timers[1]?.fn();
    await settled();
    expect(s.exits()).toBe(1);
  });

  it('stays while the daemon holds work, with no client', async () => {
    const s = served({ ...FREE, working: true });
    s.timers[0]?.fn();
    await stayed(s, 2);
  });

  it('says a refused wait and never goes', () => {
    const s = served(FREE, 0);
    s.server.emit('connection', new EventEmitter());
    expect(s.lines).toEqual(['an idle wait must be a positive number of ms, not 0']);
    expect(s.timers).toHaveLength(0);
  });
});

// A repo with nothing running must not go on using memory or disk.
describe('idleRepos', () => {
  const REPO = '/repos/a';
  const LET_GO: RepoHolds = { clients: 0, working: false, waiting: 0, schedules: 0, timers: 0 };
  type Watch = { readonly idle: IdleRepos; readonly released: string[]; readonly lines: string[]; readonly timers: ReturnType<typeof clock>['timers'] };
  const watching = (holds: RepoHolds, release: (folder: string) => Promise<void> = () => Promise.resolve(), wake?: Wake): Watch => {
    const c = clock();
    const [released, lines]: [string[], string[]] = [[], []];
    const made = idleRepos({ afterMs: WAIT_MS, holds: () => holds, release: (f) => { released.push(f); return release(f); }, log: (l) => { lines.push(l); }, after: c.after, ...(wake === undefined ? {} : { wake }) });
    if (!made.ok) throw new Error(made.error);
    return { idle: made.value, released, lines, timers: c.timers };
  };
  /** Touched once, and its clock run out. */
  const ranOut = async (w: Watch): Promise<Watch> => {
    w.idle.touch(REPO);
    w.timers[0]?.fn();
    await settled();
    return w;
  };

  it('releases a repo once, after the wait, when nothing holds it, and says so', async () => {
    const w = await ranOut(watching(LET_GO));
    expect(w.released).toEqual([REPO]);
    expect(w.lines).toEqual([`${REPO}: idle for 0 min: no client, no work, no planned work — stopping its attachment until it is attached again`]);
    expect(w.timers).toHaveLength(1);
  });

  it.each([{ clients: 1 }, { working: true }, { waiting: 1 }, { schedules: 1 }, { timers: 1 }] as const)('%o keeps the repo, and starts its clock again', async (hold) => {
    const w = await ranOut(watching({ ...LET_GO, ...hold }));
    expect(w.released).toEqual([]);
    // The re-arm disarms the clock that fired first, so only the new one is live.
    expect(w.timers).toHaveLength(2);
    expect(w.timers[1]?.cancelled).toBe(false);
  });

  it('starts the clock over on a touch, and a forget or a stop cancels it', () => {
    const w = watching(LET_GO);
    w.idle.touch(REPO);
    w.idle.touch(REPO);
    w.idle.forget(REPO);
    w.idle.touch('/repos/b');
    w.idle.stop();
    expect(w.timers.map((t) => t.cancelled)).toEqual([true, true, true]);
    expect(w.released).toEqual([]);
  });

  it('says a stop that failed', async () => {
    const w = await ranOut(watching(LET_GO, () => Promise.reject(new Error('front would not close'))));
    await settled();
    expect(w.lines.at(-1)).toBe(`${REPO}: its idle attachment could not be stopped — Error: front would not close`);
  });

  /** A repo released, and asleep on `wake`. */
  const sleeper = (wake: Wake): Promise<Watch> => ranOut(watching(LET_GO, undefined, wake));

  it('asks again after the wait where a wake failed, and says each failure', async () => {
    const booted: string[] = [];
    const w = await sleeper({ due: () => Promise.resolve(true), boot: (f) => { booted.push(f); return booted.length === 1 ? Promise.reject(new Error('no git')) : Promise.resolve(); } });
    expect(w.lines.at(-1)).toBe(`${REPO}: its idle attachment could not be woken for what is due — Error: no git`);
    expect(w.timers).toHaveLength(2);
    w.timers[1]?.fn();
    await settled();
    expect(booted).toEqual([REPO, REPO]);
    expect(w.timers).toHaveLength(2);
  });

  it('boots nothing once stopped, though what is due was still being read', async () => {
    const due = Promise.withResolvers<boolean>();
    const booted: string[] = [];
    const w = await sleeper({ due: () => due.promise, boot: (f) => { booted.push(f); return Promise.resolve(); } });
    w.idle.stop();
    due.resolve(true);
    await settled();
    expect(booted).toEqual([]);
    expect(w.timers).toHaveLength(1);
  });

  it('refuses a wait that is not a positive number of ms', () => {
    const made = idleRepos({ afterMs: 0, holds: () => LET_GO, release: () => Promise.resolve(), log: () => undefined });
    expect(made.ok ? '' : made.error).toBe('an idle wait must be a positive number of ms, not 0');
  });
});

describe('stayingFor', () => {
  it('is null when nothing holds the daemon', () => {
    expect(stayingFor(NOTHING)).toBeNull();
  });

  it.each([
    [{ clients: 1 }, 'a client is connected'],
    [{ working: true }, 'planned work, a task or a room is at work'],
    [{ waiting: 2 }, 'a task waits for a slot'],
    [{ schedules: 1 }, 'a schedule is due'],
    [{ timers: 1 }, 'a chat reminder is due within the hour'],
    [{ phone: true }, 'a phone is watching'],
    [{ browser: true }, 'a browser is connected'],
    [{ learning: true }, 'a learning pass is running'],
  ] as const)('%o keeps it: %s', (hold, why) => {
    expect(stayingFor({ ...NOTHING, ...hold })).toBe(why);
  });
});

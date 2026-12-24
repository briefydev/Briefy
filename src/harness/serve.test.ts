// One connection, one repo's events — and the few that cross repos on purpose (M17 17.1).
import { describe, expect, it, vi } from 'vitest';
import { createConnection, createServer } from 'node:net';
import { Duplex } from 'node:stream';
import type { Booted } from './boot.js';
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fanOut, forThisClient, holdsIn, router, serve, watchLoop, type Route, type Wire } from './serve.js';
import { attachedResult } from '../core/rpc.js';
import { CAN, helloResult, PANEL_CLIENT, TERMINAL_CLIENT, whoOf, type Peer } from '../core/hello.js';
import { commandMemory } from './relay-fixture.js';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createBus, type Stamped } from '../core/events.js';
import { everyLook } from './looks.js';
import { refusal } from '../core/git-fixture.js';
import { repoKey } from '../core/same-path.js';
import { holdSettings } from '../core/setting.js';
import { standUp } from '../evals/daemon-fixture.js';
import { AT_WINDOW, births } from './fixture.js';
import { SAMPLE_MS } from '../core/drift.js';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { until } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { keyVariables, secretsHidden } from '../providers/keys.js';
import { useKeptOut } from '../core/secrets.js';

/** Each attachment whose chat turn the router asked about, in order. */
const turnAsked: Booted[] = [];

vi.mock('./handlers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./handlers.js')>();
  return {
    ...actual,
    handlersFor: (b: Booted) => {
      const made = actual.handlersFor(b);
      return { ...made, isBusy: () => { turnAsked.push(b); return made.isBusy(); } };
    },
  };
});

/** How long a hang-up may take to reach the daemon's side of the socket. */
const LIFETIME_MS = 5_000;

/** The daemon's log is its stderr (`core/log.ts`): a spy on it, and what the spy heard once it is put back. */
const listen = (): ((o?: { readonly keep?: true }) => string[]) => {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return (o = {}) => {
    const lines = spy.mock.calls.map(([chunk]) => String(chunk));
    if (o.keep !== true) spy.mockRestore();
    return lines;
  };
};

const stamp = (repo: string | undefined): { readonly seq: number; readonly at: number; readonly repo?: string } => ({ seq: 1, at: 1, ...(repo === undefined ? {} : { repo }) });
const told = (repo: string | undefined): Stamped => ({ type: 'task.told', taskId: '1', text: 'x', ...stamp(repo) });
const asked = (repo: string | undefined): Stamped => ({ type: 'question.asked', questionId: 'q1', text: 'store?', options: ['a', 'b'], ...stamp(repo) });
const themed = (repo: string | undefined): Stamped => ({ type: 'theme.changed', theme: 'paper', ...stamp(repo) });
const wip = (repo: string | undefined): Stamped => ({ type: 'wip.changed', taken: 0, waiting: 0, limit: 1, ...stamp(repo) });
const shadowed = (repo: string | undefined): Stamped => ({ type: 'shadow.changed', state: 'shadow', line: '20 of 20 answered · agreed on 85%', mayConfirm: true, ...stamp(repo) });
const dialled = (repo: string | undefined): Stamped => ({ type: 'profile.changed', profile: 'full-auto', ...stamp(repo) });
const left = (repo: string | undefined): Stamped => ({ type: 'repo.left', path: '/b', name: 'b', removed: true, worktrees: 1, bytes: 1, tasks: 0, ...stamp(repo) });

describe('forThisClient', () => {
  const a: Wire = { repo: '/a' };
  it("passes the attached repo's own events and the ones from before repos were told apart", () => {
    expect(forThisClient(a, told('/a'))).toBe(true);
    expect(forThisClient(a, told(undefined))).toBe(true);
    expect(forThisClient({ repo: '' }, told('/b'))).toBe(true);
  });
  it("drops another repo's work — its rows would fill this tree", () => {
    expect(forThisClient(a, told('/b'))).toBe(false);
  });
  // R20 pass 6, B3: the dial dialog offers the switch for the attached repo off this event, and Enter takes it.
  it("keeps another repo's shadow rate out: the switch it offers is this repo's, so the number beside it must be", () => {
    expect(forThisClient(a, shadowed('/b'))).toBe(false);
    expect(forThisClient(a, shadowed('/a'))).toBe(true);
  });
  // 27.1 row 1.49: the dial is per repo, and the bar takes the word off this event as it arrives.
  it("keeps another repo's dial off this bar: the position is that repo's, not the developer's", () => {
    expect(forThisClient(a, dialled('/b'))).toBe(false);
    expect(forThisClient(a, dialled('/a'))).toBe(true);
  });
  it('lets a card, the theme and the shared WIP count cross repos: the developer answers wherever they are, the theme and the semaphore are theirs', () => {
    expect(forThisClient(a, asked('/b'))).toBe(true);
    expect(forThisClient(a, themed('/b'))).toBe(true);
    expect(forThisClient(a, wip('/b'))).toBe(true);
  });
  // E7: the sidebar is every client's, so a project leaving briefy has to reach the terminals standing in the
  // other repos too — the row is on their screen as well, and it has just stopped being a place they can go.
  it('lets a project leaving briefy cross repos: every sidebar drew that row', () => {
    expect(forThisClient(a, left('/b'))).toBe(true);
  });
  // A folder that turned out to hold a different repo (`renew.ts`): said while the attach is still in flight, so
  // the client moving onto it is still on its previous wire — and every other sidebar's counts moved too.
  it('lets a renewed repo cross repos, so the client attaching to it hears the one sentence that explains the blank card', () => {
    const renewed: Stamped = { type: 'repo.renewed', path: '/b', previous: '/b@3fa85f64', name: 'b', label: 'b (until 14 Sep)', tasks: 1, facts: 2, how: 'new', seq: 9, at: 9, repo: '/b' };
    expect(forThisClient(a, renewed)).toBe(true);
  });
});

/** `serve` on one real connection, its wire as given: the client's side of it, and both sides closed. */
const served = async (route: Route, wire: Wire) => {
  const path = join(paths.home, `serve-${String(process.pid)}.sock`);
  await rm(path, { force: true });
  const server = createServer((socket) => {
    serve(socket, route, wire);
  });
  await new Promise<void>((r) => server.listen(path, r));
  const client = createConnection(path);
  await new Promise<void>((r) => client.once('connect', r));
  return { client, closed: async () => { client.end(); await new Promise<void>((r) => server.close(() => { r(); })); } };
};

/** `serve` on one real connection: the route under test on the daemon's side, one line fed from the client's,
 *  and the first answer read back; the client hangs up after it. The daemon's log is its stderr (`core/log.ts`),
 *  captured whole. */
const answer = async (route: Route, method: string, said = listen()): Promise<{ readonly answered: string; readonly said: readonly string[] }> => {
  const { client, closed } = await served(route, { repo: '' });
  const answered = new Promise<string>((r) => client.once('data', (chunk: Buffer) => { r(chunk.toString('utf8')); }));
  client.write(`${JSON.stringify({ id: 1, method, params: {} })}\n`);
  const line = await answered;
  await closed();
  return { answered: line, said: said() };
};

/** Controlled handler samples over `answer`'s real connection. */
const sampledAnswer = async (method: string, value: string, ms: number): ReturnType<typeof answer> => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(10_000);
  try {
    return await answer(() => () => { clock.mockReturnValue(10_000 + ms); return Promise.resolve(ok(value)); }, method);
  } finally {
    clock.mockRestore();
  }
};

// The daemon's half of the stall trace (2026-09-16, "sometimes it's stopped"): a handler past `HOST.handlerMs`
// is one line in `daemon.log` naming the method and its time; one under it is nothing — the log is for what went
// wrong, never for the daemon's own rhythm.
// Front-door E2: a script's or an agent's line was drawn as the person's own by a terminal built before senders were
// drawn — one whose hello names no `senders`. The wire stays additive: it is never refused, and is sent the sender in the
// line's own words; every other connection — one with no hello is a script's as often as a screen's (E171's client read
// the label in the line it sent, 2026-10-28) — and every other event, is sent as it was.
describe('a line’s sender, to a terminal that draws none', () => {
  it('is in the words of the line for an older terminal, and left to the client that draws it', () => {
    const started: Stamped = { type: 'turn.started', turnId: 't1', kind: 'command', input: '/merge 5', from: 'briefy say', seq: 1, at: 1 };
    const mine: Stamped = { type: 'turn.started', turnId: 't2', kind: 'command', input: '/status', seq: 2, at: 2 };
    const greeted = (client: string, capabilities: readonly string[]): Wire => ({ repo: '', hello: { wire: 1, client, capabilities: [...capabilities] } });
    const wires: readonly Wire[] = [{ repo: '' }, greeted('terminal', [CAN.rows, CAN.resume]), greeted('terminal', [CAN.rows, CAN.resume, CAN.senders]), greeted('panel', [CAN.rows])];
    const heard = (e: Stamped): readonly string[] => {
      const sockets = wires.map(() => inMemory({ reads: true }));
      fanOut(new Map(sockets.map((c, i) => [c.socket, wires[i] ?? { repo: '' }])), e);
      return sockets.map((c) => { const said: unknown = JSON.parse(c.answers()[0] ?? 'null'); return typeof said === 'object' && said !== null && 'params' in said && typeof said.params === 'object' && said.params !== null && 'input' in said.params ? String(said.params.input) : ''; });
    };
    expect(heard(started)).toEqual(['/merge 5', 'briefy say › /merge 5', '/merge 5', '/merge 5']);
    expect(heard(mine)).toEqual(['/status', '/status', '/status', '/status']);
  });
});

describe('a slow handler is said in the daemon log', () => {
  onHost('names a handler that took longer than the ceiling, with its time', async () => {
    const { answered, said } = await sampledAnswer('task.hunks', 'late', 560);
    expect(answered).toBe('{"id":1,"result":"late"}\n');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/ slow rpc task\.hunks: 560ms, over the 500ms ceiling\n$/u);
  });

  onHost('says nothing about a handler that answered in time', async () => {
    const { answered, said } = await sampledAnswer('status', 'quick', 20);
    expect(answered).toBe('{"id":1,"result":"quick"}\n');
    expect(said).toEqual([]);
  });
});

// Row 41: a line waiting in the front's lane when its caller hangs up is never run, so the handler must hear the
// hang-up — every call is handed its connection's lifetime, live while the call is answered and over once it is gone.
describe("a call's connection", () => {
  onHost('is live while the call is answered, and over once the caller has hung up', async () => {
    let lifetime: AbortSignal | undefined;
    const { answered } = await answer(() => (_params, signal) => {
      lifetime = signal;
      return Promise.resolve(ok(signal?.aborted === false));
    }, 'turn.run');
    expect(answered).toContain('"result":true');
    expect(await until(() => lifetime?.aborted === true, LIFETIME_MS)).toBe(true);
  });
});

/** The daemon's side of one connection, in memory: calls pushed in as a client sends them, and what `serve` writes back
 *  kept — taken at once, or never (`reads: false`), as by a client that stopped reading. */
const inMemory = (o: { readonly reads: boolean }): { readonly socket: Duplex; readonly ask: (ids: readonly number[]) => void; readonly answers: () => readonly string[] } => {
  const written: string[] = [];
  // A mark well under one answer, as a real socket's 64 KiB is under the answers that reach it: `write` says false.
  const socket = new Duplex({
    writableHighWaterMark: 1024,
    read: () => undefined,
    write: (chunk: unknown, _encoding: BufferEncoding, done: (error?: Error | null) => void) => {
      written.push(String(chunk));
      if (o.reads) done();
    },
  });
  return {
    socket,
    ask: (ids) => { socket.push(ids.map((id) => `${JSON.stringify({ id, method: 'task.hunks', params: { id } })}\n`).join('')); },
    answers: () => written.join('').split('\n').filter((line) => line !== ''),
  };
};
const idIn = (params: unknown): number => (typeof params === 'object' && params !== null && 'id' in params ? Number(params.id) : -1);
const BOUNDS = { lineChars: 8_388_608, unsentBytes: 10_000_000, behindMs: 300, inFlight: 64, waitingLines: 1024 };

// Scale step 0e (design §4.3): a client that stopped reading grew the daemon without end — every write was buffered, its
// return never read — and every line a connection sent was run at once, however many.
describe("a connection's queues", () => {
  it('lets go a client behind for its time on this loop, or at once past its unsent bytes, and never one that reads', async () => {
    const said = listen();
    const route: Route = () => () => Promise.resolve(ok('x'.repeat(20_000)));
    const stalled = inMemory({ reads: false });
    const flooded = inMemory({ reads: false });
    const reading = inMemory({ reads: true });
    serve(stalled.socket, route, { repo: '' }, BOUNDS);
    serve(flooded.socket, route, { repo: '' }, { ...BOUNDS, unsentBytes: 30_000, behindMs: 600_000 });
    serve(reading.socket, route, { repo: '' }, BOUNDS);
    for (const c of [stalled, flooded, reading]) c.ask([1, 2, 3]);
    const settled = await until(() => stalled.socket.destroyed && flooded.socket.destroyed && reading.answers().length === 3, LIFETIME_MS);
    const lines = said().filter((line) => line.includes('a client stopped reading'));
    expect([settled, reading.socket.destroyed]).toEqual([true, false]);
    // One let go by its time behind (60 KB is under its bytes), one by its bytes (its time is ten minutes).
    expect([lines.filter((line) => line.includes('not caught up')).length, lines.filter((line) => line.includes('not read')).length]).toEqual([1, 1]);
    reading.socket.destroy();
  });

  it("runs a connection's calls a few at a time in order, tells a flood busy, and drops what waits when it hangs up", async () => {
    const started: number[] = [];
    const releases: (() => void)[] = [];
    const route: Route = (_method, params) => () => {
      started.push(idIn(params));
      return new Promise((resolve) => { releases.push(() => { resolve(ok('done')); }); });
    };
    const c = inMemory({ reads: true });
    serve(c.socket, route, { repo: '' }, { ...BOUNDS, inFlight: 2, waitingLines: 3 });
    c.ask([1, 2, 3, 4, 5, 6]);
    // Two run, three wait, and the sixth is told at once that it may be sent again.
    expect(await until(() => started.length === 2 && c.answers().length === 1, LIFETIME_MS)).toBe(true);
    expect(c.answers()[0]).toMatch(/^\{"id":6,"error":"busy: /u);
    releases.shift()?.();
    expect(await until(() => started.length === 3, LIFETIME_MS)).toBe(true);
    c.socket.destroy();
    for (const release of releases.splice(0)) release();
    expect(await until(() => started.length > 3, 200)).toBe(false);
    expect(started).toEqual([1, 2, 3]);
  });
});

/** Real watcher, controlled wall/CPU samples: two quiet ticks, one hold, then two ticks without a duplicate. `by` is
 *  what the engine's stacks say held it (`core/held-by.ts`), read on the watch's own tick. */
const watched = async (hold: (sample: () => void, tick: () => void, said: () => string[]) => Promise<void> | void, by: readonly string[] = []): Promise<readonly string[]> => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setInterval', 'clearInterval'] });
  let cpu = { user: 9_000_000, system: 4_000_000 };
  const usage = vi.spyOn(process, 'cpuUsage').mockImplementation((previous) => ({
    user: cpu.user - (previous?.user ?? 0), system: cpu.system - (previous?.system ?? 0),
  }));
  const said = listen();
  let read = 0;
  const watch = watchLoop('the daemon', { tick: () => { read += 1; }, named: () => (read > 0 ? by : []) });
  const tick = (): void => { vi.advanceTimersByTime(SAMPLE_MS); };
  const sample = (): void => {
    vi.setSystemTime(Date.now() + 210);
    cpu = { user: cpu.user + 180_000, system: cpu.system + 30_000 };
  };
  try {
    tick(); tick();
    expect(said({ keep: true })).toEqual([]);
    await hold(sample, tick, () => said({ keep: true }));
    tick();
    const lines = said({ keep: true });
    tick(); tick();
    expect(said({ keep: true })).toHaveLength(1);
    return lines;
  } finally {
    watch.stop();
    said();
    usage.mockRestore();
    vi.useRealTimers();
  }
};

const CPU = /— (\d+)ms of CPU in the (\d+)ms since the tick before; running: (.*?)(?:; held by: .*)?$/u;
/** A line's stamp under the fake clock: some moment, read back as one. */
const STAMPED: unknown = expect.any(Number);

describe('the daemon loop watch', () => {
  it('says how long the loop was held when a synchronous block outlasts the ceiling, and nothing while it keeps time', async () => {
    const lines = await watched((sample) => { sample(); });
    expect(lines).toEqual([expect.stringContaining(`slow loop in the daemon (pid ${String(process.pid)}): held 210ms, over the 100ms ceiling`)]);
  });

  // S157 (2026-10-17): CPU is the delta over this span, never the process's large prior lifetime total.
  it("says the process's CPU time over the same span, and that no marked work was running", async () => {
    const lines = await watched((sample) => { sample(); });
    expect(lines.map((line) => CPU.exec(line.trim())?.slice(1))).toEqual([['210', '260', 'nothing marked']]);
  });

  // E171 reads holds back off the daemon's log (`holdsIn`): the very hold the line says, its work and its process.
  it('names the event whose listener held the loop, and the line reads back as that hold', async () => {
    const bus = createBus();
    const lines = await watched((sample) => {
      bus.subscribe(sample);
      bus.emit({ type: 'task.told', taskId: '1', text: 'x' });
    });
    expect(lines.map((line) => CPU.exec(line.trim())?.slice(1))).toEqual([['210', '260', 'event task.told']]);
    expect(holdsIn(lines.join(''))).toEqual([{ ms: 210, cpuMs: 210, spanMs: 260, running: ['event task.told'], process: 'the daemon', pid: process.pid, by: [], at: STAMPED }]);
  });

  // The owner, 2026-10-23: a 42 s hold named only the calls around it. The line now says the code that held the loop,
  // off the engine's stacks read on the watch's own tick, and reads back as those stacks.
  it('says the code that held the loop, and the line reads back with it', async () => {
    const by = ['sleepSync ← run memory/store.ts:313 84%', 'parse harness/serve.ts:210 16%'];
    const lines = await watched((sample) => { sample(); }, by);
    expect(lines).toEqual([expect.stringMatching(/running: nothing marked; held by: sleepSync ← run memory\/store\.ts:313 84%, parse harness\/serve\.ts:210 16%\n?$/u)]);
    expect(holdsIn(lines.join('')).map((h) => h.by)).toEqual([by]);
  });

  // A repo host's lines share the daemon's log, beside lines that are no hold at all. Each hold keeps its span and its
  // line's stamp: the scale histogram (`evals/shared/hold-histogram.ts`) tells working from waiting and one day from the next by them.
  it('reads every hold a log says with its process, the daemon’s and a repo host’s, and passes over the rest', () => {
    const log = [
      '2026-10-19T10:00:00.000Z slow loop in the daemon (pid 101): held 8400ms, over the 100ms ceiling — 8300ms of CPU in the 8410ms since the tick before; running: rpc task.hunks, look main-watch',
      '2026-10-19T10:00:01.000Z slow rpc repo.state: 9700ms, over the 500ms ceiling',
      '2026-10-19T10:00:02.000Z slow loop in a repo host (pid 202): held 140ms, over the 100ms ceiling — 20ms of CPU in the 150ms since the tick before; running: nothing marked',
    ].join('\n');
    expect(holdsIn(log)).toEqual([
      { ms: 8400, cpuMs: 8300, spanMs: 8410, running: ['rpc task.hunks', 'look main-watch'], process: 'the daemon', pid: 101, by: [], at: Date.parse('2026-10-19T10:00:00.000Z') },
      { ms: 140, cpuMs: 20, spanMs: 150, running: [], process: 'a repo host', pid: 202, by: [], at: Date.parse('2026-10-19T10:00:02.000Z') },
    ]);
  });

  // A look begun at one tick and holding the loop after an await, ticks later: it was in flight when the hold began.
  it('names a look that began before the tick the hold followed', async () => {
    const lines = await watched(async (sample, tick) => {
      const looks = everyLook(async () => { await Promise.resolve(); tick(); tick(); sample(); }, LIFETIME_MS * 2, 'main-watch');
      try { await looks.tick(); } finally { looks.stop(); }
    });
    expect(lines.map((line) => CPU.exec(line.trim())?.[3])).toEqual(['look main-watch']);
  });

  // Observe the hold while the real served handler is still in flight; both fixtures share the same capture.
  onHost('names the call whose handler held the loop', async () => {
    const lines = await watched(async (sample, tick, said) => {
      const { answered } = await answer(() => async () => { tick(); tick(); await Promise.resolve(); sample(); tick(); return ok('late'); }, 'repo.state', said);
      expect(answered).toBe('{"id":1,"result":"late"}\n');
    });
    expect(lines.map((line) => CPU.exec(line.trim())?.slice(1))).toEqual([['210', '260', 'rpc repo.state']]);
  });
});

describe('a bare attachment re-reads its folder around every call', () => {
  // The owner's own run (T32, 2026-09-20): `!git init` typed in the composer, "Initialized empty Git repository"
  // on the screen, and the next line answered "this folder is not a git repo". The shell turn made the repo on
  // an attachment that could not know, and nothing told the client. The router reads the folder again around
  // every call it serves for a bare attachment: the call lands on the real one, and the wire hears why.
  it('serves the call after `! git init` on the real attachment, and says so on the wire', async () => {
    const bare = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-bare-')));
    const stood = await standUp(repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-'))));
    try {
      const { route } = router(stood.repos);
      const call = (method: string, params: Record<string, unknown> = {}) => route(method, { repo: bare, ...params })?.({ repo: bare, ...params }, undefined, AT_WINDOW) ?? Promise.resolve(err('no handler'));
      const heard = births(stood.shared.bus);
      const before = await stood.repos.attach(bare);
      expect(before.ok && before.value.repo).toBe('');
      expect(refusal(await call('repo.state'))).toContain('not a git repo');
      const ran = await call('turn.run', { input: '!git init' });
      expect(ran.ok).toBe(true);
      // The very next call, at once — inside the window where the stale attachment is gone and its successor is
      // still booting — is served by an attachment with a repo: no restart, no `repo.attach` typed first.
      expect((await call('repo.state')).ok).toBe(true);
      expect(heard).toEqual(['hand']);
      expect(stood.repos.of(bare)?.repo).toBe(bare);
      // Made in another terminal instead — nothing ran through the daemon at all — the call before the fact is
      // served on the real attachment too, because the folder is read before the call as well as after it.
      const other = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-other-')));
      await stood.repos.attach(other);
      execFileSync('git', ['init', '-q', other]);
      const state = await route('repo.state', { repo: other })?.({ repo: other });
      expect(state?.ok).toBe(true);
      expect(heard).toEqual(['hand', 'hand']);
    } finally {
      await stood.close();
    }
  });
});

it('says where the user’s own work runs as it holds it, of a project that is not attached too', async () => {
  const stood = await standUp(repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-'))));
  try {
    holdSettings({ '': { ownWork: 'sandbox' }, '/work/app': { ownWork: 'open' } });
    const { route } = router(stood.repos), held = (repo: string): unknown => route('ownwork.get', { repo })?.({ repo });
    expect([await held('/work/app'), await held('/work/site')]).toEqual([ok({ value: 'open', here: true }), ok({ value: 'sandbox', here: false })]);
  } finally {
    holdSettings({});
    await stood.close();
  }
});

describe('who is on a connection', () => {
  it('is the hello’s client with what the daemon’s own check proved behind it, and never `here` on the hello alone', () => {
    const [terminal, panel, say] = [{ client: TERMINAL_CLIENT }, { client: PANEL_CLIENT }, { client: 'say' }];
    expect([whoOf(terminal, 'here'), whoOf(terminal, 'unknown'), whoOf(terminal, 'self'), whoOf(panel, 'self')]).toEqual(['here', 'window', 'window', 'window']);
    expect([whoOf(panel, 'here'), whoOf(panel, 'unknown'), whoOf(say, 'self')]).toEqual(['program', 'program', 'program']);
    expect([whoOf(say, 'here'), whoOf(undefined, 'here'), whoOf(undefined, 'unknown')]).toEqual(['program', 'program', 'program']);
    expect([whoOf(terminal, 'child'), whoOf(panel, 'child'), whoOf(undefined, 'child')]).toEqual(['child', 'child', 'child']);
  });

  /** One client's connection to `stood`, its peer checked as `peer`: a call at a time, answered. */
  const connected = async (stood: Awaited<ReturnType<typeof standUp>>, repo: string, peer?: Peer) => {
    const { client, closed } = await served(router(stood.repos).route, { repo: '', ...(peer === undefined ? {} : { peer: () => Promise.resolve(peer) }) });
    let id = 0;
    const call = (method: string, params: object = {}): Promise<string> => new Promise((said) => {
      id += 1;
      client.once('data', (chunk: Buffer) => { said(chunk.toString('utf8')); });
      client.write(`${JSON.stringify({ id, method, params: { repo, ...params } })}\n`);
    });
    const hello = (client: string): Promise<string> => call('hello', { wire: 1, client, capabilities: [] });
    return { call, hello, close: closed };
  };
  onHost('gives a call the environment of the terminal it came from, sent before its hello, and of no other connection', async () => {
    const read: unknown[] = [], sent = { TYPED_IN: 'a terminal', EMPTY: '' };
    const route: Route = (method) => (method === 'env.shell' ? () => Promise.resolve(ok(0)) : async (_params, _signal, _who, terminal) => { read.push((await terminal?.())?.variables()); return ok('read'); });
    for (const [peer, client, env] of [['here', TERMINAL_CLIENT, sent], ['here', TERMINAL_CLIENT, { 'A=B': 'x' }], ['here', TERMINAL_CLIENT, undefined], ['unknown', TERMINAL_CLIENT, sent], ['child', TERMINAL_CLIENT, sent], ['here', 'say', sent], ['self', PANEL_CLIENT, sent], ['here', undefined, sent], [undefined, TERMINAL_CLIENT, sent]] as const) {
      const { client: line, closed } = await served(route, { repo: '', ...(peer === undefined ? {} : { peer: () => Promise.resolve(peer) }) });
      const call = (method: string, params: unknown): Promise<unknown> => new Promise((said) => { line.once('data', said); line.write(`${JSON.stringify({ id: 1, method, params })}\n`); });
      if (env !== undefined) await call('env.shell', env);
      if (client !== undefined) await call('hello', { wire: 1, client, capabilities: [] });
      await call('turn.run', {});
      await closed();
    }
    expect(read).toEqual([sent, ...Array.from({ length: 8 }, () => undefined)]);
  });

  /** …that said hello as `client`, where it is one that does. */
  const greeted = async (stood: Awaited<ReturnType<typeof standUp>>, repo: string, { peer, client }: { readonly peer: Peer | undefined; readonly client: string | undefined }) => {
    const c = await connected(stood, repo, peer);
    if (client !== undefined) await c.hello(client);
    return c;
  };

  onHost('runs a `!` line from a terminal that said hello, in a folder that is no repo too, and none from a connection that did not', async () => {
    const bare = repoKey(mkdtempSync(join(tmpdir(), 'briefy-who-bare-')));
    const stood = await standUp(bare);
    const started: (string | undefined)[] = [];
    stood.shared.bus.subscribe((e) => { if (e.type === 'turn.started') started.push(e.from); });
    const c = await connected(stood, bare);
    try {
      expect(await c.call('turn.run', { input: '!echo ran-$((40+2))' })).toContain('this one came from a program');
      expect(await c.call('turn.run', { input: '!echo ran-$((40+2))', door: 'here' })).not.toContain('ran-42');
      expect(await c.call('turn.run', { input: '/status' })).toContain('"result"');
      await c.hello(TERMINAL_CLIENT);
      expect(await c.call('turn.run', { input: '!echo ran-$((40+2))' })).toContain('ran-42');
      expect(started).toEqual(['a program', 'a program', 'a program', undefined]);
    } finally {
      await c.close();
      await stood.close();
    }
  });

  onHost('takes the answer to a card raised where the chat runs as the person from their terminal here alone, and it waits on', async () => {
    const folder = repoKey(mkdtempSync(join(tmpdir(), 'briefy-who-here-')));
    const stood = await standUp(folder);
    try {
      const answered = stood.shared.asker.ask('push?', ['y', 'n'], { here: true }), questionId = stood.shared.asker.pending()[0]?.questionId ?? '';
      const waits: number[] = [];
      for (const [peer, client] of [['unknown', TERMINAL_CLIENT], ['unknown', 'say'], [undefined, undefined], ['self', PANEL_CLIENT], ['here', TERMINAL_CLIENT]] as const) {
        const c = await greeted(stood, folder, { peer, client });
        const said = await c.call('question.answer', { questionId, answer: 'y' });
        waits.push(stood.shared.asker.pending().length);
        expect(said.includes('this card is for Briefy’s own terminal window on this machine'), `${String(peer)} ${String(client)}`).toBe(peer !== 'here');
        await c.close();
      }
      expect([waits, await answered]).toEqual([[1, 1, 1, 1, 0], 'y']);
    } finally {
      await stood.close();
    }
  });

  onHost('takes a card’s answer from every connection but a process this daemon started', async () => {
    const folder = repoKey(mkdtempSync(join(tmpdir(), 'briefy-who-card-')));
    const stood = await standUp(folder);
    try {
      for (const [peer, client, takes] of [['child', TERMINAL_CLIENT, false], ['child', undefined, false], ['unknown', undefined, true], ['unknown', 'say', true], ['here', TERMINAL_CLIENT, true], ['self', PANEL_CLIENT, true], [undefined, undefined, true]] as const) {
        const c = await greeted(stood, folder, { peer, client });
        const answered = stood.shared.asker.ask('go on?', ['y', 'n']);
        const questionId = stood.shared.asker.pending()[0]?.questionId ?? '';
        const said = await c.call('question.answer', { questionId, answer: 'y' });
        expect([said.includes('a program Briefy started cannot answer a card'), stood.shared.asker.pending().length], `${String(peer)} ${String(client)}`).toEqual(takes ? [false, 0] : [true, 1]);
        if (!takes) stood.shared.asker.answer(questionId, 'n');
        await answered;
        await c.close();
      }
    } finally {
      await stood.close();
    }
  });

  it('is told to the attachment a call waited for, where the folder was between two', async () => {
    const folder = repoKey(mkdtempSync(join(tmpdir(), 'briefy-who-reboot-')));
    const stood = await standUp(folder);
    try {
      const booted = stood.repos.of(folder);
      if (booted === null) throw new Error('not attached');
      const { route } = router({ ...stood.repos, of: () => null, rebooting: () => Promise.resolve(ok(booted)) });
      const run = route('turn.run', { repo: folder });
      const said = await run?.({ repo: folder, input: '!echo ran-$((40+2))' }, undefined, AT_WINDOW);
      expect(JSON.stringify(said)).toContain('ran-42');
    } finally {
      await stood.close();
    }
  });
});

// 2026-12-11: every `briefy` hands its shell's keys as it connects, before it has attached anywhere (`start.ts connectHere`).
describe('a shell\'s keys', () => {
  it('are taken by the daemon itself, before any folder is attached, and a call with none changes nothing', async () => {
    const stood = await standUp(repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-keys-'))));
    try {
      const handler = router(stood.repos).route('keys.shell', {});
      expect(await handler?.({})).toEqual(ok([]));
      // …and its environment, so a secret exported there after the daemon started is one the daemon follows.
      const env = router(stood.repos).route('env.shell', {});
      expect(await env?.({ PATH: '/usr/bin:/bin', SHELL_ONLY_SECRET: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' })).toEqual(ok(1));
      expect([keyVariables(['SHELL_ONLY_SECRET']), secretsHidden('key wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')]).toEqual([['SHELL_ONLY_SECRET'], 'key [secret hidden]']);
      useKeptOut([]);
    } finally {
      await stood.close();
    }
  });
});

// The owner, 2026-10-13: two windows started in a removed folder held its chat while the sidebar listed another
// project, and a whole design conversation searched the wrong one. `briefy` started there opens a listed folder.
describe('briefy started in a folder you removed', () => {
  it('opens on the folder the sidebar lists, says how the removed one comes back, and moves nothing already somewhere', async () => {
    const listed = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-listed-')));
    const removed = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-removed-')));
    execFileSync('git', ['init', '-q', listed]);
    execFileSync('git', ['init', '-q', removed]);
    const stood = await standUp(listed);
    try {
      await stood.shared.save({ repos: [listed], archived: [removed] });
      const { route } = router(stood.repos);
      const attach = async (params: Record<string, unknown>): Promise<{ readonly folder: string; readonly note: string }> => {
        const r = await (route('repo.attach', params)?.(params) ?? Promise.resolve(err('no handler')));
        const shaped = attachedResult.parse(r.ok ? r.value : null);
        return { folder: shaped.folder, note: shaped.note };
      };
      const fresh = await attach({ cwd: removed });
      expect([fresh.folder, fresh.note.includes(`so this chat is ${basename(listed)}'s`)]).toEqual([listed, true]);
      // A line from a shell or a program means the folder it names (`here`): never answered in the listed one instead.
      const here = await attach({ cwd: removed, here: true });
      expect([here.folder, here.note.includes('you removed it earlier')]).toEqual([removed, true]);
      // A connection already somewhere — a move, a reconnect — stands where it asked to.
      const moved = await attach({ cwd: removed, repo: listed });
      expect([moved.folder, moved.note.includes('is not in the sidebar')]).toEqual([removed, true]);
      // With nothing listed it opens where it was started, as before, and says why the row is not there.
      await stood.shared.save({ repos: [], archived: [removed, listed] });
      const alone = await attach({ cwd: removed });
      expect([alone.folder, alone.note.includes('you removed it earlier')]).toEqual([removed, true]);
    } finally {
      await stood.close();
    }
  });
});

/** `serve` on a connection with no socket under it — the jail has none to give: lines pushed in, answers counted. */
const onStub = (route: Route, wire: Wire): { readonly send: (method: string, params: Record<string, unknown>) => Promise<void> } => {
  let sent = 0;
  let answered = 0;
  const socket = new Duplex({ read: () => undefined, write: (_chunk, _encoding, done: () => void) => { answered += 1; done(); } });
  serve(socket, route, wire);
  return {
    send: async (method, params) => {
      sent += 1;
      socket.push(`${JSON.stringify({ id: sent, method, params })}\n`);
      await vi.waitFor(() => { expect(answered).toBe(sent); });
    },
  };
};

// The owner, 2026-10-20: "the one which isn't working shouldn't consume memory or space". A folder a client moves off
// may go idle, so the daemon is told which it left (`daemon.ts` touch); and an attachment released for want of use is
// no longer asked about its chat turn — the router kept every one it had served, its handlers and scope with it, for
// the daemon's life (review of #932).
describe('a client moving off a folder that then goes idle', () => {
  it('says which folder it left, and the released attachment is asked about its chat turn no more', async () => {
    const own = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-own-')));
    const other = repoKey(mkdtempSync(join(tmpdir(), 'briefy-serve-other-')));
    execFileSync('git', ['init', '-q', own]);
    execFileSync('git', ['init', '-q', other]);
    const stood = await standUp(own);
    try {
      const { route, update } = router(stood.repos);
      const left: string[] = [];
      const wire: Wire = { repo: '', moved: (from) => { left.push(from); } };
      const client = onStub(route, wire);
      await client.send('repo.attach', { cwd: own });
      expect(left).toEqual([]);
      await client.send('repo.attach', { cwd: other, repo: own });
      expect([wire.repo, left]).toEqual([other, [own]]);
      const gone = stood.repos.of(other);
      await stood.repos.release(other);
      // Asked once more — one still answering is kept until its turn is over — then forgotten.
      update.survey();
      turnAsked.length = 0;
      update.survey();
      expect(turnAsked).not.toContain(gone);
      expect(turnAsked).toContain(stood.repos.of(own));
    } finally {
      await stood.close();
    }
  });
});

// Scale step 6a (design §4.6): a client says its wire and what it can do on its own connection, and the daemon the same.
describe("a connection's hello", () => {
  const said = (line: string | undefined): Readonly<Record<string, unknown>> => z.record(z.string(), z.unknown()).parse(JSON.parse(line ?? '{}'));
  const talk = async (lines: readonly object[], opened?: () => void): Promise<{ readonly wire: Wire; readonly answers: readonly string[] }> => {
    const conn = inMemory({ reads: true });
    const wire: Wire = { repo: '', ...(opened === undefined ? {} : { opened }) };
    serve(conn.socket, (method) => (method === 'status' ? () => Promise.resolve(ok('up')) : null), wire, BOUNDS);
    conn.socket.push(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    await until(() => conn.answers().length === lines.length, LIFETIME_MS);
    return { wire, answers: conn.answers() };
  };

  it('is kept on the connection, answered with the daemon\'s wire, build and capabilities, and never reaches a repo', async () => {
    const { wire, answers } = await talk([{ id: 1, method: 'hello', params: { wire: 1, client: 'say', capabilities: ['x'] } }]);
    expect(wire.hello).toEqual({ wire: 1, client: 'say', capabilities: ['x'] });
    // Not `answer`: the file's `answer` helper starts a server, and the test policy reads a name as a call of it.
    const back = helloResult.parse(said(answers[0])['result']);
    expect([back.wire, back.capabilities, back.build.length > 0]).toEqual([1, [], true]);
  });

  it('says a window opened for a terminal alone, not for a script', async () => {
    let windows = 0;
    const opened = (): void => { windows += 1; };
    await talk([{ id: 1, method: 'hello', params: { wire: 1, client: 'say', capabilities: [] } }], opened);
    expect(windows).toBe(0);
    await talk([{ id: 1, method: 'hello', params: { wire: 1, client: TERMINAL_CLIENT, capabilities: [] } }], opened);
    expect(windows).toBe(1);
  });

  it('refuses a hello that is not one and keeps none; a client that never says one is served as before', async () => {
    const { wire, answers } = await talk([{ id: 1, method: 'hello', params: { wire: 0, client: 'say' } }, { id: 2, method: 'status' }]);
    expect(wire.hello).toBeUndefined();
    expect(answers.map((a) => Object.keys(said(a)).sort().join())).toEqual(['error,id', 'id,result']);
  });
});

// Scale step 6c (design §4.6): a call sent again under its command id runs once, and is answered what it said; a refusal
// did nothing and is forgotten, so the same command sent again when it may run, runs.
describe('a command sent again on the socket', () => {
  const sent = async (lines: readonly object[], reply: () => Result<unknown, string>): Promise<{ readonly runs: number; readonly answers: readonly string[] }> => {
    const conn = inMemory({ reads: true });
    let runs = 0;
    serve(conn.socket, () => () => { runs += 1; return Promise.resolve(reply()); }, { repo: '', once: commandMemory() }, BOUNDS);
    for (const line of lines) {
      conn.socket.push(`${JSON.stringify(line)}\n`);
      await until(() => conn.answers().length > lines.indexOf(line), LIFETIME_MS);
    }
    return { runs, answers: conn.answers() };
  };

  it('runs once under its id and says what it said; a call with no id runs every time', async () => {
    const { runs, answers } = await sent([{ id: 1, method: 'task.merge', cid: 'm1' }, { id: 2, method: 'task.merge', cid: 'm1' }, { id: 3, method: 'task.merge' }, { id: 4, method: 'task.merge' }], () => ok('merged'));
    expect(runs).toBe(3);
    expect(answers).toEqual(['{"id":1,"result":"merged"}', '{"id":2,"result":"merged"}', '{"id":3,"result":"merged"}', '{"id":4,"result":"merged"}']);
  });

  it('forgets a refusal, so the same command sent again runs', async () => {
    const { runs } = await sent([{ id: 1, method: 'task.merge', cid: 'm1' }, { id: 2, method: 'task.merge', cid: 'm1' }], () => err('busy'));
    expect(runs).toBe(2);
  });
});

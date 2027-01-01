// The socket's own clock (T36 row 1), on a server that does what a gone daemon does: ends the connection, or
// keeps it open and answers nothing. The clocks are shortened; the rule is the budget's. Every claim is read
// off the promises a caller holds — a call that would have waited for ever settles `disconnected`, and a later
// one never waits at all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server, type Socket } from 'node:net';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, DISCONNECTED, LOST, readLine, type Client, type Clocks } from './client.js';
import { encode, lineSplitter, request } from '../core/rpc.js';
import { CLIENT, HOST } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { clientLogFrom } from '../engine/loop-fixture.js';
import { onHost, onSocket } from '../workers/jail-fixture.js';
import { frontToolsHandler } from '../harness/front-tools.js';
import { createFrontTools } from '../providers/mcp-rpc.js';
import { ok } from '../core/result.js';

const CLOCKS = { deadAfterMs: 60, probeMs: 40, busyMs: 300, lifeMs: 20 } as const;
/** Long enough for the clocks above to run out twice over: a wait that runs out is a red check, never a hang. */
const WAIT_MS = 400;
/** The real clock's own, kept before a case stands its clock still: a wait on the socket is real however the case's runs. */
const { setTimeout: realTimeout } = globalThis;
const tick = (ms = 5): Promise<void> => new Promise((r) => realTimeout(r, ms));
/** Polled on the real clock until true, or thrown at after `WAIT_MS`. */
const until = async (cond: () => boolean): Promise<void> => {
  for (let waited = 0; !cond(); waited += 5) {
    if (waited >= WAIT_MS) throw new Error(`not so after ${String(WAIT_MS)}ms`);
    await tick();
  }
};

/** The case controls each clock boundary and counts socket events (rule 3). The socket itself stays real. */
const stoodStill = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
};
/** Whether a call has settled yet, read without waiting on it. */
const settled = (p: Promise<unknown>): (() => boolean) => {
  let done = false;
  void p.then(() => {
    done = true;
  });
  return () => done;
};

type Stand = { readonly client: Client; readonly seen: { readonly method: string; readonly id: number }[]; readonly peer: () => Socket; readonly closed: string[]; readonly close: () => Promise<void> };

type Counted = {
  readonly busy: boolean[];
  readonly counts: (wanted: readonly number[]) => void;
  readonly boundary: (ms: number, before: readonly number[], at: readonly number[]) => Promise<void>;
};
type Stalled = { readonly st: Stand; readonly waiting: ReturnType<Client['call']> } & Counted;

/** Counts from the real socket: probes, busy transitions, caller settlements, closes. */
const counted = (st: Stand, waiting?: ReturnType<Client['call']>): Counted => {
  const busy: boolean[] = [];
  const done = vi.fn();
  st.client.onBusy?.((since) => busy.push(since !== null));
  if (waiting !== undefined) void waiting.then(done);
  const counts: Counted['counts'] = (wanted) => {
    expect([st.seen.filter((s) => s.method === 'status').length, busy.length, done.mock.calls.length, st.closed.length]).toEqual(wanted);
  };
  return {
    busy, counts,
    boundary: async (ms, before, at) => {
      await vi.advanceTimersByTimeAsync(ms - 1);
      counts(before);
      await vi.advanceTimersByTimeAsync(1);
      counts(at);
    },
  };
};

/** No early probe, exactly one at the silence boundary, still pending just before its own deadline. */
const beforeProbeDeadline = async (st: Stand, counts: Counted['counts']): Promise<void> => {
  counts([0, 0, 0, 0]);
  await vi.advanceTimersByTimeAsync(CLOCKS.deadAfterMs - 1);
  counts([0, 0, 0, 0]);
  await vi.advanceTimersByTimeAsync(1);
  await until(() => st.seen.some((s) => s.method === 'status'));
  counts([1, 0, 0, 0]);
  await vi.advanceTimersByTimeAsync(CLOCKS.probeMs - 1);
  counts([1, 0, 0, 0]);
};

/** A server on a socket of its own, its behaviour the test's: `serve` is handed every request line it reads. */
const stand = async (serve: (socket: Socket, method: string, id: number, params: unknown) => void, behind: (() => boolean) | null = null, clocks: Clocks = CLOCKS): Promise<Stand> => {
  const dir = await mkdtemp(join(tmpdir(), 'bcl-'));
  const path = join(dir, 's.sock');
  const seen: { readonly method: string; readonly id: number }[] = [];
  let accepted: Socket | null = null;
  const server: Server = createServer((socket) => {
    accepted = socket;
    const lines = lineSplitter();
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      for (const line of lines(chunk).lines) {
        const r = request.safeParse(JSON.parse(line));
        if (!r.success) continue;
        seen.push({ method: r.data.method, id: r.data.id });
        serve(socket, r.data.method, r.data.id, r.data.params);
      }
    });
    socket.on('error', () => undefined);
  });
  await once(server.listen(path), 'listening');
  const connected = await connect(path, clocks, behind);
  if (!connected.ok) throw new Error(connected.error);
  const closed: string[] = [];
  connected.value.onClose?.((reason) => closed.push(reason));
  await until(() => accepted !== null);
  return {
    client: connected.value,
    seen,
    closed,
    peer: () => {
      if (accepted === null) throw new Error('no peer');
      return accepted;
    },
    close: async () => {
      connected.value.close();
      server.close();
      await once(server, 'close');
      await rm(dir, { recursive: true, force: true });
    },
  };
};

const answer = (socket: Socket, id: number): void => {
  socket.write(encode({ id, result: { ok: true } }));
};

/** A `turn.run` the daemon has been sent, and the caller's wait on its answer. */
const sentTurn = async (st: Stand): Promise<{ readonly waiting: ReturnType<Client['call']> }> => {
  const waiting = st.client.call('turn.run', { input: 'hi' });
  await until(() => st.seen.length === 1);
  return { waiting };
};

// An event the client cannot read must not be dropped without a word, or a merged task is drawn working while the
// client stays connected and logs nothing; and a line that is not JSON must not throw away the rest of its read. Each
// such line is one `unapplied` line in client.log, and the next line is read as ever.
describe('readLine — a line the client cannot apply (S208)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const event = (params: Record<string, unknown>): string => encode({ method: 'event', params: { seq: 1, at: 1, ...params } }).trimEnd();
  const RELAY = event({ type: 'relay.changed', up: true });
  /** The lines read in order: what was heard and answered, and every client.log line they wrote. */
  const reading = (lines: readonly string[]): { readonly heard: Stamped[]; readonly answered: number[]; readonly written: string[] } => {
    const written = clientLogFrom();
    const heard: Stamped[] = [];
    const answered: number[] = [];
    for (const line of lines) {
      readLine(line, {
        answer: (id) => answered.push(id),
        event: (e) => {
          if (e.seq === 2) throw new Error('the handler broke');
          heard.push(e);
        },
      });
    }
    return { heard, answered, written: written() };
  };

  // Each case: the bad line, then a good one — one line written, naming what it could of the bad one, and the good
  // one still heard.
  it.each([
    ['a line that is not JSON, under the unknown-type marker', '{"method":"event","par', /^\S+Z unapplied \(unknown type\) · \S/u],
    ['an event of a type this client does not know, by its type', event({ type: 'task.vanished', taskId: '7' }), /^\S+Z unapplied task\.vanished · \S/u],
    ['a known type in a shape this client does not read, by its type and the field', event({ type: 'task.merged' }), /^\S+Z unapplied task\.merged · .*taskId/u],
    ['a message that is neither an answer nor an event, under the unknown-type marker', '{"hello":1}', /^\S+Z unapplied \(unknown type\) · \S/u],
    ['a handler that throws, by its type and the error', event({ type: 'relay.changed', up: false, seq: 2 }), /^\S+Z unapplied relay\.changed · .*the handler broke/u],
  ])('%s: one line, and the next line is still read', (_name, bad, said) => {
    const r = reading([bad, RELAY]);
    expect(r.written).toHaveLength(1);
    expect(r.written[0]).toMatch(said);
    expect(r.heard.map((e) => [e.type, e.seq])).toEqual([['relay.changed', 1]]);
  });

  it('an answer and a good event write nothing', () => {
    const r = reading([encode({ id: 4, result: { ok: true } }).trimEnd(), RELAY]);
    expect([r.answered, r.heard.length, r.written]).toEqual([[4], 1, []]);
  });
});

describe('connect — the attached client’s front tools', () => {
  onSocket('answers repo-stamped list and call requests through the existing handler', async () => {
    const owner = 'a'.repeat(64);
    const tools = [{ name: 'board', description: 'Show the board', inputSchema: { type: 'object' } }];
    const dispatch = vi.fn(() => Promise.resolve(ok({ rows: [] })));
    const front = createFrontTools({ tools, dispatch, folder: '/attached', turn: () => ({ id: 't1', owner }) });
    const callTool = vi.spyOn(front, 'callTool');
    const handler = frontToolsHandler({ front });
    const received: unknown[] = [];
    const st = await stand((socket, method, id, params) => {
      received.push({ method, params });
      void handler(params).then((reply) => {
        socket.write(encode(reply.ok ? { id, result: reply.value } : { id, error: reply.error }));
      });
    });
    try {
      st.client.attach('/attached');
      expect(await st.client.call('front.tools', { action: 'list', owner })).toEqual(ok({ ...front.tools(owner), news: true }));
      const call = { action: 'call', owner, turn: front.tools(owner).turn, name: 'board', input: { repo: 'tool argument', answer: 'y' } };
      expect(await st.client.call('front.tools', call)).toEqual(ok({ rows: [] }));
      expect(received).toEqual([
        { method: 'front.tools', params: { repo: '/attached', action: 'list', owner } },
        { method: 'front.tools', params: { repo: '/attached', ...call } },
      ]);
      // The handler hands its caller on, for a cancelled request to stop the call; this stand calls it with none.
      expect(callTool.mock.calls).toStrictEqual([[call, undefined]]);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith('board', call.input);
    } finally { await st.close(); }
  });
});

describe('connect — the socket ended by the daemon', () => {
  onSocket('settles every waiter disconnected, tells the closers once, and answers every later call at once', async () => {
    const st = await stand(() => undefined);
    try {
      const { waiting } = await sentTurn(st);
      st.peer().end();
      expect(await waiting).toEqual({ ok: false, error: DISCONNECTED });
      await until(() => st.closed.length === 1);
      const later = await st.client.call('status');
      expect(later).toEqual({ ok: false, error: DISCONNECTED });
      await tick(20);
      expect(st.closed).toEqual([DISCONNECTED]);
      expect(st.seen.map((s) => s.method)).toEqual(['turn.run']);
    } finally { await st.close(); }
  });
});

describe('connect — the socket open, the daemon silent', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  onHost('a call unanswered for deadAfterMs is followed by a status probe; a probe nothing answers is the socket\'s death', async () => {
    stoodStill();
    const st = await stand(() => undefined);
    const waiting = st.client.call('question.answer', { questionId: 'q', answer: 'y' });
    const { counts } = counted(st, waiting);
    await until(() => st.seen.length === 1);
    await beforeProbeDeadline(st, counts);
    // The probe's own deadline closes once; sending it must not re-arm the long silence clock (T36).
    await vi.advanceTimersByTimeAsync(1);
    counts([1, 0, 1, 1]);
    expect(await waiting).toEqual({ ok: false, error: DISCONNECTED });
    expect([st.seen.map((s) => s.method), st.closed]).toEqual([['question.answer', 'status'], [DISCONNECTED]]);
    await vi.advanceTimersByTimeAsync(CLOCKS.busyMs);
    counts([1, 0, 1, 1]);
    await st.close();
  });

  onHost('a daemon that answers the probe is slow, not gone: the call keeps waiting and gets its answer', async () => {
    let slowId = 0;
    const st = await stand((socket, method, id) => {
      if (method === 'status') answer(socket, id);
      else slowId = id;
    });
    const waiting = st.client.call('task.hunks', { taskId: '1' });
    await until(() => st.seen.filter((s) => s.method === 'status').length >= 2);
    expect(st.closed).toEqual([]);
    answer(st.peer(), slowId);
    expect(await waiting).toEqual({ ok: true, value: { ok: true } });
    await st.close();
  });

  onHost('events arriving are a daemon alive: no probe while the socket speaks, however long the call waits', async () => {
    const st = await stand(() => undefined);
    const heard: string[] = [];
    st.client.onEvent((e) => heard.push(e.type));
    const waiting = st.client.call('task.hunks', { taskId: '1' });
    const talking = setInterval(() => {
      st.peer().write(encode({ method: 'event', params: { type: 'relay.changed', up: true, seq: 1, at: 1 } }));
    }, 15);
    await tick(CLOCKS.deadAfterMs * 3);
    clearInterval(talking);
    expect(st.seen.map((s) => s.method)).toEqual(['task.hunks']);
    expect(st.closed).toEqual([]);
    expect(heard.length).toBeGreaterThan(3);
    // …and once it falls silent with the call still waiting, the clock runs as before.
    expect(await waiting).toEqual({ ok: false, error: DISCONNECTED });
    expect(st.seen.map((s) => s.method)).toEqual(['task.hunks', 'status']);
    await st.close();
  });

  onHost('nothing waiting, nothing probed: an idle socket is never asked', async () => {
    const st = await stand((socket, _method, id) => { answer(socket, id); });
    expect(await st.client.call('status')).toEqual({ ok: true, value: { ok: true } });
    await tick(CLOCKS.deadAfterMs + CLOCKS.probeMs + 20);
    expect(st.seen.map((s) => s.method)).toEqual(['status']);
    expect(st.closed).toEqual([]);
    await st.close();
  });
});

// The socket that can look at its daemon's process (`pid.ts daemonBehind`): a probe unanswered while that process runs
// is "Briefy is busy", waited on up to `busyMs`; the process killed or replaced is the socket's end within `probeMs`,
// however the socket behaves. The 8 s blocked daemon against the budget's 5 s + 1 s, scaled to these clocks.
describe('connect — a daemon whose process the socket can look at', () => {
  /** Longer than the probe's clock, so the socket without `behind` was dead by now; shorter than `busyMs`. */
  const BLOCKED_MS = CLOCKS.deadAfterMs + CLOCKS.probeMs * 4;

  /** The pending-call and probe boundaries before the daemon is first reported busy. */
  const TOLD_BUSY = CLOCKS.deadAfterMs + CLOCKS.probeMs;

  beforeEach(stoodStill);
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A stand whose daemon `runs`, a `turn.run` sent to it and gone unanswered past the probe: told busy, once. */
  const stalled = async (runs: () => boolean, serve: (socket: Socket, method: string, id: number) => void = () => undefined): Promise<Stalled> => {
    const st = await stand(serve, runs);
    const { waiting } = await sentTurn(st);
    const observed = counted(st, waiting);
    await beforeProbeDeadline(st, observed.counts);
    await vi.advanceTimersByTimeAsync(1);
    observed.counts([1, 1, 0, 0]);
    return { st, waiting, ...observed };
  };

  /** Every pending caller settles once, busy clears, and one close carries the exact reason. */
  const ended = async (s: Stalled, reason = DISCONNECTED, idleMs = 0): Promise<void> => {
    s.counts([1, 2, 1, 1]);
    expect([await s.waiting, s.busy, s.st.closed]).toEqual([{ ok: false, error: reason }, [true, false], [reason]]);
    if (idleMs > 0) {
      await vi.advanceTimersByTimeAsync(idleMs);
      s.counts([1, 2, 1, 1]);
    }
    await s.st.close();
  };

  onHost('a daemon still running that answers nothing past the probe is busy, not gone, and its answer still lands', async () => {
    let slowId = 0;
    const { st, busy, waiting, counts } = await stalled(() => true, (_socket, method, id) => {
      if (method !== 'status') slowId = id;
    });
    await vi.advanceTimersByTimeAsync(BLOCKED_MS - TOLD_BUSY);
    counts([1, 1, 0, 0]);
    const closedWhileBlocked = [...st.closed];
    answer(st.peer(), slowId);
    const settled = await waiting;
    counts([1, 2, 1, 0]);
    expect([closedWhileBlocked, settled, busy, st.closed]).toEqual([[], { ok: true, value: { ok: true } }, [true, false], []]);
    await st.close();
  });

  onHost('the busy wait is bounded: a daemon running and silent past busyMs is let go', async () => {
    const s = await stalled(() => true);
    // Six checks still fall below the busy budget; the seventh is the first eligible expiry probe.
    for (let probe = 0; probe < 6; probe += 1) {
      await s.boundary(CLOCKS.probeMs, [1, 1, 0, 0], [1, 1, 0, 0]);
    }
    await s.boundary(CLOCKS.probeMs, [1, 1, 0, 0], [1, 2, 1, 1]);
    await ended(s, DISCONNECTED, CLOCKS.probeMs);
  });

  onHost('the daemon killed or replaced during the busy wait is gone within probeMs, never left busy', async () => {
    let runs = true;
    const s = await stalled(() => runs);
    runs = false;
    // The independent process probe was last at 2 * probeMs, before the busy notification.
    const nextProbe = CLOCKS.probeMs - TOLD_BUSY % CLOCKS.probeMs;
    await s.boundary(nextProbe, [1, 1, 0, 0], [1, 2, 1, 1]);
    await ended(s, LOST, CLOCKS.probeMs);
  });

  onHost('nothing waiting and the socket still open: the daemon killed is found gone within probeMs all the same', async () => {
    let runs = true;
    const behind = vi.fn(() => runs);
    const st = await stand(() => undefined, behind);
    const { counts } = counted(st);
    const processProbe = async (probe: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(CLOCKS.probeMs - 1);
      expect(behind).toHaveBeenCalledTimes(probe - 1);
      counts([0, 0, 0, 0]);
      await vi.advanceTimersByTimeAsync(1);
      expect(behind).toHaveBeenCalledTimes(probe);
    };
    for (let probe = 1; probe <= 3; probe += 1) {
      await processProbe(probe);
      counts([0, 0, 0, 0]);
    }
    runs = false;
    await processProbe(4);
    counts([0, 0, 0, 1]);
    expect([st.closed, await st.client.call('status')]).toEqual([[LOST], { ok: false, error: LOST }]);
    expect(st.seen).toEqual([]);
    await vi.advanceTimersByTimeAsync(CLOCKS.probeMs);
    expect(behind).toHaveBeenCalledTimes(4);
    counts([0, 0, 0, 1]);
    await st.close();
  });

  onHost('a socket that ends during the busy wait is gone at once, not busy', async () => {
    const s = await stalled(() => true);
    s.st.peer().destroy();
    // At once is with the clock stood still: gone on the socket's end, never on a timer, or this wait never settles.
    await until(settled(s.waiting));
    await ended(s);
  });
});

// 2026-10-18: `board.list` (every task row, 9.7 MB) passed the 8 MiB request ceiling, the client dropped it whole and
// never drew. An answer from the daemon is read up to its own ceiling.
/** One line written a piece at a time, each once the last has drained: handed over whole, Bun moves all that is left of it
 *  at every partial write, over a minute for this size on macOS. */
const inPieces = async (socket: Socket, line: string): Promise<void> => {
  const piece = 1024 * 1024;
  for (let at = 0; at < line.length; at += piece) if (!socket.write(line.slice(at, at + piece))) await once(socket, 'drain');
};

describe('connect — an answer past the request ceiling', () => {
  onHost('reaches its caller whole', async () => {
    const big = 'x'.repeat(HOST.lineChars + 2 * 1024 * 1024);
    const st = await stand((socket, _method, id) => socket.write(encode({ id, result: big })), null, CLIENT);
    const r = await st.client.call('board.list');
    expect(r.ok && typeof r.value === 'string' ? r.value.length : 0).toBe(big.length);
    await st.close();
  });

  onHost('past its own ceiling is said to its caller, and the next answer still lands', async () => {
    // One answer after the other: the long one is said to its caller before the last of it is sent.
    let sent = Promise.resolve();
    const st = await stand((socket, method, id) => {
      const line = encode({ id, result: method === 'board.list' ? 'x'.repeat(HOST.answerChars + 2 * 1024 * 1024) : 'fine' });
      sent = sent.then(() => inPieces(socket, line));
    }, null, CLIENT);
    const r = await st.client.call('board.list');
    expect(r.ok ? '' : r.error).toContain('was not read');
    expect(await st.client.call('status')).toEqual({ ok: true, value: 'fine' });
    await st.close();
  });
});

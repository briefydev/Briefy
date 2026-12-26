import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, createConnection, Socket } from 'node:net';
import { z } from 'zod';
import { join } from 'node:path';
import { PTY } from '../core/budgets.js';
import { paths } from '../core/paths.js';
import { NOT_ANSWERING } from '../core/words.js';
import { err, ok, type Result } from '../core/result.js';
import { keeperPeer } from './keeper-peer.js';
import { onHost } from './jail-fixture.js';
import type { OwnCall } from '../providers/types.js';
import { ON_CARD, sessionCalls, type SessionReads } from './session-calls.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** Exercise the socket parser and peer lifetimes without opening a host socket. */
const wire = () => {
  const left = new Socket(), right = new Socket();
  const messages: unknown[] = [];
  const joinSockets = (from: Socket, to: Socket): void => {
    vi.spyOn(from, 'write').mockImplementation((chunk) => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const value: unknown = JSON.parse(text);
      messages.push(value);
      to.emit('data', text);
      return true;
    });
    vi.spyOn(from, 'destroy').mockImplementation(() => { from.emit('close'); to.emit('close'); return from; });
    vi.spyOn(from, 'end').mockImplementation(() => { from.emit('close'); to.emit('close'); return from; });
  };
  joinSockets(left, right); joinSockets(right, left);
  return { left, right, messages };
};
type Answer = Result<unknown, string>;
const pair = (handle: Parameters<typeof keeperPeer>[1]) => {
  const sockets = wire();
  const gone = vi.fn();
  const caller = keeperPeer(sockets.left, () => Promise.resolve(err('no calls here')), gone);
  const remote = keeperPeer(sockets.right, handle, gone);
  return { ...sockets, caller, remote, gone };
};
const signalPair = (answer: (method: string) => Promise<Answer>) => {
  const signals: AbortSignal[] = [];
  const handle = vi.fn((method: string, _value: unknown, signal?: AbortSignal) => {
    if (signal === undefined) throw new Error('request has no cancellation signal');
    signals.push(signal);
    return answer(method);
  });
  return { ...pair(handle), signals, handle };
};
const expectClosed = (peers: ReturnType<typeof pair>): void => { expect(peers.gone).toHaveBeenCalledTimes(2); };
const cancelled = (messages: readonly unknown[]): readonly unknown[] => messages.filter((value) => z.object({ kind: z.literal('news'), method: z.literal('$cancel') }).safeParse(value).success);

describe('resident call cancellation', () => {
  it('rejects an already cancelled call before sending it', async () => {
    const handle = vi.fn(() => Promise.resolve(ok('unexpected')));
    const peers = pair(handle), stop = new AbortController();
    stop.abort();
    try {
      expect(await peers.caller.call('browser', {}, stop.signal)).toEqual(err('the room holder call was cancelled'));
      expect(handle).not.toHaveBeenCalled();
      expect(peers.messages).toEqual([]);
    } finally { peers.caller.close(); }
  });

  it('cancels only the requested call and lets another call finish', async () => {
    const first = Promise.withResolvers<Answer>(), second = Promise.withResolvers<Answer>();
    const peers = signalPair((method) => method === 'first' ? first.promise : second.promise);
    const stop = new AbortController();
    try {
      const one = peers.caller.call('first', null, stop.signal);
      const two = peers.caller.call('second');
      stop.abort();
      expect(await one).toEqual(err('the room holder call was cancelled'));
      expect(peers.signals.map((signal) => signal.aborted)).toEqual([true, false]);
      second.resolve(ok('second finished'));
      expect(await two).toEqual(ok('second finished'));
      first.resolve(ok('late first result'));
      await first.promise;
      expect(cancelled(peers.messages)).toEqual([{ kind: 'news', method: '$cancel', value: { id: 0 } }]);
    } finally { peers.caller.close(); }
  });

  it('cancels remote work once when the unchanged timeout expires', async () => {
    vi.useFakeTimers();
    const done = Promise.withResolvers<Answer>();
    let stops = 0;
    const peers = pair((_method, _value, signal) => {
      signal?.addEventListener('abort', () => { stops += 1; });
      return done.promise;
    });
    const stop = new AbortController();
    try {
      const pending = peers.caller.call('browser', {}, stop.signal);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await pending).toEqual(err('the room holder call timed out'));
      expect(stops).toBe(1);
      stop.abort();
      await vi.advanceTimersByTimeAsync(30_000);
      done.resolve(ok('too late'));
      await done.promise;
      expect(cancelled(peers.messages)).toHaveLength(1);
      expect(stops).toBe(1);
      expect(peers.messages.filter((value) => z.object({ kind: z.literal('answer') }).safeParse(value).success)).toEqual([]);
    } finally { peers.caller.close(); }
  });

  it.each([['a start may take', undefined, PTY.openMs], ['it is said to take', PTY.openInstallMs, PTY.openInstallMs]] as const)('lets an open wait for as long as %s, and no longer', async (_what, said, most) => {
    vi.useFakeTimers();
    const peers = pair(() => new Promise(() => undefined)), over = vi.fn();
    try {
      const pending = peers.caller.call('open', {}, undefined, said);
      void pending.then(over);
      await vi.advanceTimersByTimeAsync(most - 1);
      expect(over).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual(err('the room holder call timed out'));
    } finally { peers.caller.close(); }
  });

  it('lets a permission card wait past the timeout, until you answer it', async () => {
    vi.useFakeTimers();
    const done = Promise.withResolvers<Answer>();
    const peers = pair(() => done.promise);
    try {
      const pending = peers.caller.call('permission', {});
      await vi.advanceTimersByTimeAsync(5 * 30_000);
      expect(cancelled(peers.messages)).toEqual([]);
      done.resolve(ok('allow'));
      expect(await pending).toEqual(ok('allow'));
    } finally { peers.caller.close(); }
  });

  it('lets a call wait for its card past the timeout and is answered without the daemon where the daemon does not say in time what it makes of it', async () => {
    vi.useFakeTimers();
    const done = Promise.withResolvers<Answer>(), call = { tool: 'Bash', input: { command: 'cat .env' }, id: 'c-1', log: '', cwd: '' };
    const peers = pair((method) => (method === ON_CARD ? done.promise : Promise.resolve(ok('it reads a secret')))), silent = pair(() => new Promise(() => undefined));
    const callsIn = (): readonly OwnCall[] => [{ kind: 'read', path: '.env' }], record = { runs: () => Promise.resolve(true), answers: () => Promise.resolve({ unheard: '' }) };
    const by = ({ caller }: typeof peers, reads: SessionReads, found: { readonly why: string; readonly held: boolean } | null = { why: 'it reads a secret', held: true }): ReturnType<typeof sessionCalls> => sessionCalls({ workerId: 'room-1', ask: caller.call, reads, weigh: () => Promise.resolve(found), whole: () => false, slow: () => undefined, asks: () => undefined });
    try {
      const waits = by(peers, { callsIn })(call), others = [by(silent, { callsIn })(call), by(silent, { callsIn, record })(call), by(silent, { callsIn }, null)(call)];
      await vi.advanceTimersByTimeAsync(5 * 30_000);
      const refused = { refused: 'it reads a secret, and Briefy could not be asked. Open Briefy, then try again.' };
      expect(await Promise.all(others)).toEqual([refused, refused, { refused: NOT_ANSWERING }]);
      expect([cancelled(peers.messages), cancelled(silent.messages)].map(({ length }) => length)).toEqual([0, 3]);
      done.resolve(ok(null));
      expect(await waits).toBeNull();
    } finally { for (const { caller } of [peers, silent]) caller.close(); }
  });

  it('detaches a completed call and ignores late replies and cancellation for it', async () => {
    const second = Promise.withResolvers<Answer>();
    const peers = signalPair((method) => method === 'first' ? Promise.resolve(ok('first finished')) : second.promise);
    const stop = new AbortController();
    const detached = vi.spyOn(stop.signal, 'removeEventListener');
    try {
      expect(await peers.caller.call('first', null, stop.signal)).toEqual(ok('first finished'));
      expect(detached).toHaveBeenCalledTimes(1);
      let settled = false;
      const pending = peers.caller.call('second').then((answer) => { settled = true; return answer; });
      stop.abort();
      expect(cancelled(peers.messages)).toEqual([]);
      peers.caller.tell('$cancel', { id: 0 });
      peers.right.write(`${JSON.stringify({ kind: 'answer', id: 0, answer: ok('late') })}\n`);
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(peers.signals.map((signal) => signal.aborted)).toEqual([false, false]);
      second.resolve(ok('second finished'));
      expect(await pending).toEqual(ok('second finished'));
      peers.caller.finish();
      expect(peers.signals.map((signal) => signal.aborted)).toEqual([false, false]);
      expectClosed(peers);
    } finally { peers.caller.close(); }
  });

  it('cancels active remote requests on disconnect and does not accept late work', async () => {
    const done = Promise.withResolvers<Answer>();
    const peers = signalPair(() => done.promise);
    try {
      const first = peers.caller.call('first'), second = peers.caller.call('second');
      peers.remote.close();
      expect(await first).toEqual(err('the daemon or room holder disconnected'));
      expect(await second).toEqual(err('the daemon or room holder disconnected'));
      expect(peers.signals.map((signal) => signal.aborted)).toEqual([true, true]);
      done.resolve(ok('late'));
      await done.promise;
      peers.right.emit('data', `${JSON.stringify({ kind: 'ask', id: 9, method: 'late', value: null })}\n`);
      expect(peers.handle).toHaveBeenCalledTimes(2);
      expect(await peers.caller.call('after')).toEqual(err('the room holder is disconnected'));
      expectClosed(peers);
    } finally { peers.caller.close(); }
  });

  it('uses the legacy news envelope without dropping a peer that ignores cancellation', async () => {
    const sockets = wire();
    // An old holder accepts these three message kinds and ignores unknown notification methods.
    const legacy = z.object({ kind: z.enum(['ask', 'answer', 'news']), method: z.string().optional(), id: z.number().optional() });
    sockets.right.on('data', (line: string) => {
      const message = legacy.parse(JSON.parse(line));
      if (message.kind === 'ask' && message.method === 'probe') sockets.right.write(`${JSON.stringify({ kind: 'answer', id: message.id, answer: ok('still connected') })}\n`);
    });
    const peer = keeperPeer(sockets.left, () => Promise.resolve(ok(null)), () => undefined);
    const stop = new AbortController();
    try {
      const pending = peer.call('browser', {}, stop.signal);
      stop.abort();
      expect(await pending).toEqual(err('the room holder call was cancelled'));
      expect(cancelled(sockets.messages)).toEqual([{ kind: 'news', method: '$cancel', value: { id: 0 } }]);
      expect(await peer.call('probe')).toEqual(ok('still connected'));
      expect(peer.live()).toBe(true);
    } finally { peer.close(); }
  });
});

onHost('carries a full coloured history larger than the old transport bound', async () => {
  const payload = 'a'.repeat(5 * 1024 * 1024);
  const server = createServer((socket) => {
    keeperPeer(socket, () => Promise.resolve(ok(payload)), () => undefined);
  });
  const path = join(paths.home, 'keeper-wire-test.sock');
  await new Promise<void>((resolve) => { server.listen(path, resolve); });
  const socket = createConnection(path);
  const peer = keeperPeer(socket, () => Promise.resolve(err('no calls here')), () => undefined);
  try {
    const answer = await peer.call('frame');
    expect(answer).toEqual(ok(payload));
  } finally {
    peer.close();
    await new Promise<void>((resolve) => { server.close(() => { resolve(); }); });
  }
});

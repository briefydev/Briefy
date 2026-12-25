// A room on a holder of an older protocol (scale step 3, the owner 2026-10-22: "Move each at idle"): found where it
// runs, asked to move only once it is idle and quiet, and the old holder told to stop when the last one has left.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { Socket } from 'node:net';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import { err, ok } from '../core/result.js';
import type { RoomNews } from './adapter.js';
import { looked } from './fixture.js';
import { holderAt } from './keeper-fixture.js';
import { keeperPeer } from './keeper-peer.js';
import { endOpen, holderOf, leftOlder, liveAs, moveAtIdle } from './keeper-move.js';
import { onSocket } from './jail-fixture.js';
import { claimOf, placeOf, PROTOCOL } from './keeper-place.js';

const QUIET_MS = 30_000;
const LOOK_MS = 5000;

/** The watch on a room of a holder of `protocol`, under fake timers, and what it told the rooms. */
const watching = (protocol: number): { readonly watch: ReturnType<typeof moveAtIdle>; readonly told: RoomNews[] } => {
  vi.useFakeTimers();
  const told: RoomNews[] = [];
  return { watch: moveAtIdle({ protocol, link: Promise.resolve(err('unused')) }, (news) => { told.push(news); return undefined; }), told };
};

describe('moving a room at its idle', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([1, 2, 5])('moves a v%i room once, only when idle and nothing has been typed for a while', async (protocol) => {
    const { watch, told } = watching(protocol);
    watch.heard({ kind: 'reading', state: 'working', line: '' });
    await vi.advanceTimersByTimeAsync(QUIET_MS + LOOK_MS);
    expect(told).toEqual([]);
    watch.heard({ kind: 'reading', state: 'idle', line: '' });
    watch.typed();
    await vi.advanceTimersByTimeAsync(QUIET_MS - LOOK_MS);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(LOOK_MS * 2);
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(told).toEqual([{ kind: 'move' }]);
  });

  it('never asks on the holder this daemon runs', async () => {
    const { watch, told } = watching(PROTOCOL);
    watch.heard({ kind: 'reading', state: 'idle', line: '' });
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2);
    expect(told).toEqual([]);
  });

  onSocket.each([1, 2, 5])('finds a room on the v%i holder and stops it only after both rooms have left', async (protocol) => {
    mkdirSync(paths.home, { recursive: true });
    const names = [`room-a-${String(protocol)}`, `room-b-${String(protocol)}`] as const;
    const held = new Set<string>(names);
    const stops: unknown[] = [];
    const claims: unknown[] = [];
    writeFileSync(placeOf(protocol).token, 'test-holder-token');
    const server = await holderAt(paths.home, (socket) => {
      keeperPeer(socket, (method, value) => {
        if (method === 'claim') { claims.push(value); return Promise.resolve(ok('claimed')); }
        if (method === 'stop') { stops.push(value); return Promise.resolve(ok('stopped')); }
        const asked = z.object({ workerId: z.string() }).safeParse(value);
        return Promise.resolve(asked.success && held.has(asked.data.workerId) ? ok({ rows: [] }) : err('this room is not held'));
      }, () => undefined);
    }, protocol);
    try {
      const a = await holderOf(names[0]);
      const b = await holderOf(names[1]);
      expect([a.protocol, b.protocol, claims]).toEqual([protocol, protocol, [claimOf(protocol, 'test-holder-token')]]);
      await leftOlder(a, names[0]);
      expect(stops).toEqual([]);
      await leftOlder(b, names[1]);
      expect(stops).toEqual([{ force: false }]);
    } finally { server.close(); }
  });
});

describe('how a live session runs', () => {
  onSocket('is what the holder that runs answers, no session where none runs, and unknown where the answer cannot be read', async () => {
    mkdirSync(paths.home, { recursive: true });
    expect([await liveAs('room-8'), existsSync(placeOf(PROTOCOL).socket)]).toEqual([ok(null), false]);
    writeFileSync(placeOf(PROTOCOL).token, 'test-holder-token');
    const says: Readonly<Record<string, unknown>> = { 'room-8': 'open', 'room-9': 'sandboxed', 'room-10': null, 'room-11': 'perhaps' };
    const sockets: Socket[] = [], server = await holderAt(paths.home, (socket) => {
      sockets.push(socket);
      keeperPeer(socket, (method, value) => Promise.resolve(ok(method === 'runs' ? says[z.object({ workerId: z.string() }).parse(value).workerId] : method)), () => undefined);
    }, PROTOCOL);
    try {
      expect(await Promise.all(Object.keys(says).map(liveAs))).toEqual([ok('open'), ok('sandboxed'), ok(null), err('the room holder gave an unreadable answer')]);
    } finally {
      // The link is kept for as long as its socket is open, and the next case has a holder of its own.
      server.close();
      await Promise.all(sockets.filter(({ destroyed }) => !destroyed).map((socket) => new Promise((resolve) => { socket.once('close', resolve).destroy(); })));
      await looked();
    }
  });
});

describe('ending an open session', () => {
  onSocket('asks the holder that runs, and starts none', async () => {
    mkdirSync(paths.home, { recursive: true });
    await endOpen('room-7');
    expect(existsSync(placeOf(PROTOCOL).socket)).toBe(false);
    writeFileSync(placeOf(PROTOCOL).token, 'test-holder-token');
    const asked: unknown[] = [], server = await holderAt(paths.home, (socket) => {
      keeperPeer(socket, (method, value) => { if (method === 'endOpen') asked.push(value); return Promise.resolve(ok(method)); }, () => undefined);
    }, PROTOCOL);
    try {
      await endOpen('room-7');
      expect(asked).toEqual([{ workerId: 'room-7' }]);
    } finally { server.close(); }
  });
});

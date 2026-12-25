// How the holder starts a session, with the CLI's own side a stand-in: what a failed start leaves, a start that meets a
// close, and what the row says before the program runs.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { z } from 'zod';
import { channel } from '../core/channel.js';
import { err, ok } from '../core/result.js';
import { capabilityNamed } from '../evals/kit.js';
import type { RoomDoor, Worker } from './adapter.js';
import { blankScreen, rawSpawn, tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import type { JailSpec } from './jail.js';
import { sessionOpener } from './keeper-opening.js';
import { keeperOperations, type HeldRoom } from './keeper-operations.js';
import { keeperPacket } from './keeper-packet.js';
import { PROTOCOL } from './keeper-place.js';
import { environmentsHeld, NO_ENVIRONMENT, PASSES_PROXY } from './keeper-start.js';
import { onwardFor } from './onward.js';
import { TerminalEnvironment } from './terminal-env.js';

const ID = 'room-1';
const answer = z.object({ open: z.boolean(), news: z.array(z.object({ kind: z.string(), said: z.string().optional() })) });
const inTerminal = (variables: Readonly<Record<string, string>> = {}): { readonly environment: TerminalEnvironment | undefined } => ({ environment: TerminalEnvironment.from(variables) });

/** A holder of one session whose CLI is a stand-in: what it did in turn, and its operations as a daemon calls them.
 *  `starting` hears each step of a start, and may fail it. */
const holderOf = async ({ starting = () => undefined, ...door }: Pick<RoomDoor, 'masks'> & { readonly starting?: (step: 'prepare' | 'open') => void } = {}) => {
  const home = await tempDir(), vendorHome = join(home, 'vendor'), did: string[] = [], rooms = new Map<string, HeldRoom>(), environments = environmentsHeld();
  mkdirSync(vendorHome);
  const jail: JailSpec = { backend: 'off', worktree: home, home, writable: [], guarded: [], denied: [], vendor: [vendorHome], net: 'proxied' };
  /** How each program it started ends: at once, unless a test holds it. */
  const ends: (() => Promise<void>)[] = [];
  const program = (): Worker => {
    const n = ends.push(() => Promise.resolve()) - 1;
    did.push(`program ${String(n)} started`);
    return { id: ID, capability: capabilityNamed('copilot', 'plan'), send: () => channel(), interrupt: () => Promise.resolve(), close: () => ends[n]?.() ?? Promise.resolve(), screen: { ...blankScreen(), type: () => { did.push(`program ${String(n)} typed into`); } } };
  };
  const opens = sessionOpener({
    rooms, environments, tell: () => undefined, attached: () => true, stopping: () => false, ready: () => Promise.resolve(), 
    doorOf: () => ({ ...door, ready: () => Promise.resolve(err('not asked')), prepare: () => { starting('prepare'); return Promise.resolve([]); }, open: () => { starting('open'); return program(); } }),
    ask: (method, value) => { if (method === 'news') did.push(`told ${z.object({ news: z.object({ said: z.string() }) }).parse(value).news.said}`); return Promise.resolve(ok(null)); },
  });
  const operate = keeperOperations(rooms, opens, environments.drop);
  const packet = (open?: ReturnType<typeof inTerminal>, token: string | null = null) => keeperPacket({ ...rawSpawn({ cwd: home, onPermission: () => Promise.resolve('deny') }), workerId: ID, vendorHome }, { session: 's', resume: false, cli: { file: '', version: '', note: '' }, token, told: () => undefined, ...(open === undefined ? {} : { open }) }, { adapter: 'copilot', jail, protocol: PROTOCOL });
  const ask = async (open?: ReturnType<typeof inTerminal>, token?: string) => {
    const said = await operate('open', packet(open, token));
    if (!said.ok) throw new Error(said.error);
    const read = answer.parse(said.value);
    return { open: read.open, row: read.news.map((n) => n.said) };
  };
  return { did, ends, rooms, operate, ask, end: async () => { for (const h of rooms.values()) await h.end(); } };
};

describe('a session that could not start', () => {
  onHost.each(['prepare', 'open'] as const)('leaves no way out behind where its CLI’s %s throws, so the sandboxed one after it has none', async (fails) => {
    const ways: unknown[] = [];
    const h = await holderOf({ starting: (step) => { if (step === fails && ways.push(onwardFor(ID)) === 1) throw new Error('it could not start'); } });
    try {
      await expect(h.ask(inTerminal({ HTTPS_PROXY: 'http://p.test:1' }))).rejects.toThrow('it could not start');
      expect([onwardFor(ID), h.rooms.size]).toEqual([null, 0]);
      expect(await h.ask()).toEqual({ open: false, row: [] });
      expect(ways).toEqual([expect.anything(), null]);
    } finally { await h.end(); }
  });
});

describe('an open that meets a close', () => {
  onHost('starts once the old program is gone, and is the session every later call reaches', async () => {
    const h = await holderOf(), old = Promise.withResolvers<undefined>();
    try {
      await h.ask(inTerminal({ KEPT: 'by the first' }));
      h.ends[0] = () => old.promise;
      const closing = h.operate('close', { workerId: ID }), opening = h.ask({ environment: undefined }), again = h.ask({ environment: undefined });
      old.resolve(undefined);
      expect(await closing).toEqual(ok('closed'));
      // The close dropped the first one's environment, and neither open brought it back.
      expect(await opening).toEqual({ open: true, row: [NO_ENVIRONMENT] });
      expect(await again).toEqual({ open: true, row: [] });
      expect(await h.operate('keys', { workerId: ID, value: Buffer.from('a').toString('base64') })).toEqual(ok('typed'));
      expect(h.did.filter((line) => line.startsWith('program'))).toEqual(['program 0 started', 'program 1 started', 'program 1 typed into']);
    } finally { await h.end(); }
  });
});

describe('a proxy Briefy cannot use', () => {
  onHost.each(['socks5h://p.test:1080', 'http://'])('named as %s is said on the row before a program whose traffic would pass it by starts', async (ALL_PROXY) => {
    const h = await holderOf({ masks: true });
    try {
      expect(await h.ask(inTerminal({ ALL_PROXY }), 'a-key')).toEqual({ open: true, row: [PASSES_PROXY] });
      expect(h.did).toEqual([`told ${PASSES_PROXY}`, 'program 0 started']);
    } finally { await h.end(); }
  });
});

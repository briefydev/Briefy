// How the holder starts a session, with the CLI's own side a stand-in: what a failed start leaves, a start that meets a
// close, and what the row says before the program runs.
import { z } from 'zod';
import { mkdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect } from 'vitest';
import { channel } from '../core/channel.js';
import { err, ok } from '../core/result.js';
import { capabilityNamed } from '../evals/kit.js';
import type { RoomDoor, SpawnOptions, Worker } from './adapter.js';
import type { StoreAt } from './daemon-git.js';
import { createLoginMask } from './egress-link.js';
import { blankScreen, rawSpawn, tempDir } from './fixture.js';
import { onHost } from './jail-fixture.js';
import type { JailSpec } from './jail.js';
import { SESSIONS_HELD } from './keeper-fixture.js';
import { sessionOpener } from './keeper-opening.js';
import { keeperOperations, type HeldRoom } from './keeper-operations.js';
import { NOT_STARTED } from './keeper-wire.js';
import { keeperPacket } from './keeper-packet.js';
import { PROTOCOL } from './keeper-place.js';
import { environmentsHeld, FROM_FOLDER, NO_ENVIRONMENT, NO_SANDBOX, NOT_TAKEN_IN, PASSES_PROXY, type SessionsHeld } from './keeper-start.js';
import type { Masked } from './login-mask.js';
import { callThrough, vendorStandIn } from './mask-fixture.js';
import { onwardFor } from './onward.js';
import type { OwnStart } from './own-start.js';
import { asGiven, roomDoor } from './room-door.js';
import { TerminalEnvironment } from './terminal-env.js';
import type { Way } from './worker-git.js';

const ID = 'room-1';
const answer = z.object({ open: z.boolean(), news: z.array(z.object({ kind: z.string(), said: z.string().optional() })) });
const OWN: OwnStart = { trusts: '/repo', hooks: true, rules: { deny: [], ask: [], allow: ['Bash(make:*)'] }, memory: '/memory', hooksClosed: null, said: [] };
const READS = { callsIn: () => [], shell: '$SHELL' } as const;
const inTerminal = (variables: Readonly<Record<string, string>> = {}): { readonly environment: TerminalEnvironment | undefined; readonly joins?: boolean } => ({ environment: TerminalEnvironment.from(variables) });

/** A holder of one session whose CLI is a stand-in: what it did in turn, and its operations as a daemon calls them.
 *  `starting` hears each step of a start, and may fail it. `opens`: the door's own start, in the stand-in's place. */
const holderOf = async ({ starting = () => undefined, held, opens: own, store = null, own: setup = OWN, ...door }: Pick<RoomDoor, 'masks' | 'reads'> & { readonly store?: StoreAt | null; readonly own?: OwnStart; readonly starting?: (step: 'prepare' | 'open') => void; readonly held?: Partial<SessionsHeld>; readonly opens?: RoomDoor['open'] } = {}) => {
  const home = await tempDir(), vendorHome = join(home, 'vendor'), did: string[] = [], rooms = new Map<string, HeldRoom>(), environments = environmentsHeld();
  mkdirSync(vendorHome);
  const jail: JailSpec = { backend: 'off', worktree: home, home, writable: [], guarded: [], denied: [], vendor: [vendorHome], net: 'proxied' };
  /** How each program it started ends: at once, unless a test holds it. */
  const ends: (() => Promise<void>)[] = [];
  /** The end of each push's question. */
  const asks: (AbortSignal | undefined)[] = [];
  /** What each program was started with. */
  const given: SpawnOptions[] = [], owns: unknown[] = [];
  const program = (): Worker => {
    const n = ends.push(() => Promise.resolve()) - 1;
    did.push(`program ${String(n)} started`);
    return { id: ID, capability: capabilityNamed('copilot', 'plan'), send: () => channel(), interrupt: () => Promise.resolve(), close: () => ends[n]?.() ?? Promise.resolve(), screen: { ...blankScreen(), type: () => { did.push(`program ${String(n)} typed into`); } } };
  };
  /** What it keeps of each session that closed. */
  const kept: (() => void)[] = [];
  const opens = sessionOpener({
    left: { keep: (_id, done) => { kept.push(done); }, closing: () => Promise.resolve() },
    rooms, environments, tell: () => undefined, attached: () => true, stopping: () => false, ready: () => Promise.resolve(), held: { ...SESSIONS_HELD, ...held },
    doorOf: () => ({ ...door, ready: () => Promise.resolve(err('not asked')), prepare: (room) => { starting('prepare'); owns.push(room.own); return Promise.resolve([]); }, open: (o, r) => { starting('open'); given.push(o); owns.push(r.own); return own === undefined ? program() : own(o, r); } }),
    ask: (method, value, signal) => { if (method === 'push') asks.push(signal); if (method === 'news') did.push(`told ${z.object({ news: z.object({ said: z.string() }) }).parse(value).news.said}`); return Promise.resolve(ok(null)); },
  });
  const operate = keeperOperations(rooms, opens, { closed: environments.drop, moved: () => undefined });
  const packet = (open?: ReturnType<typeof inTerminal>, token: string | null = null) => keeperPacket({ ...rawSpawn({ cwd: home, onPermission: () => Promise.resolve('deny') }), workerId: ID, vendorHome }, { session: 's', resume: false, cli: { file: process.execPath, version: '', note: '' }, token, told: () => undefined, own: setup, ...(open === undefined ? {} : { open }) }, { adapter: 'copilot', jail, protocol: PROTOCOL, store });
  const ask = async (open?: ReturnType<typeof inTerminal>, token?: string) => {
    const said = await operate('open', packet(open, token));
    if (!said.ok) throw new Error(said.error);
    const read = answer.parse(said.value);
    return { open: read.open, row: read.news.map((n) => n.said) };
  };
  return { did, ends, given, owns, kept, asks, rooms, operate, ask, end: async () => { for (const h of rooms.values()) await h.end(); } };
};

describe('a session that could not start', () => {
  onHost.each(['prepare', 'open'] as const)('leaves no way out behind where its CLI’s %s throws, so the sandboxed one after it has none', async (fails) => {
    const ways: unknown[] = [];
    const h = await holderOf({ starting: (step) => { if (step === fails && ways.push(onwardFor(ID)) === 1) throw new Error('it could not start'); } });
    try {
      await expect(h.ask(inTerminal({ HTTPS_PROXY: 'http://p.test:1' }))).rejects.toThrow(fails === 'prepare' ? `${NOT_STARTED}: it could not start` : /^it could not start$/u);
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
      expect(await opening).toEqual({ open: true, row: [`${NO_SANDBOX} · ${NO_ENVIRONMENT}`] });
      expect(await again).toEqual({ open: true, row: [NO_SANDBOX] });
      expect(await h.operate('keys', { workerId: ID, value: Buffer.from('a').toString('base64') })).toEqual(ok('typed'));
      expect(h.did.filter((line) => line.startsWith('program'))).toEqual(['program 0 started', 'program 1 started', 'program 1 typed into']);
    } finally { await h.end(); }
  });
});

describe('a session taken up only as it runs now', () => {
  onHost('goes on open where it still runs, and is started in the sandbox where it does not, its row saying why', async () => {
    const h = await holderOf(), joining = { ...inTerminal({ KEPT: 'here' }), joins: true };
    try {
      expect(await h.operate('runs', { workerId: ID })).toEqual(ok(null));
      await h.ask(inTerminal());
      expect(await h.operate('runs', { workerId: ID })).toEqual(ok('open'));
      expect((await h.ask(joining)).open).toBe(true);
      await h.operate('close', { workerId: ID });
      expect(await h.operate('runs', { workerId: ID })).toEqual(ok(null));
      expect(await h.ask(joining)).toEqual({ open: false, row: [expect.stringContaining('a new session of this task is sandboxed')] });
      expect(await h.operate('runs', { workerId: ID })).toEqual(ok('sandboxed'));
      expect(h.given.map((o) => 'environment' in o)).toEqual([true, false]);
    } finally { await h.end(); }
  });
});

describe('what the user’s own CLI gives a session', () => {
  onHost('reaches its home and its program where it runs with no sandbox, and neither where it was kept in one', async () => {
    const open = await holderOf(), kept = await holderOf({ held: { way: () => Promise.resolve(err('git is too old')) } });
    try {
      await open.ask(inTerminal());
      await kept.ask(inTerminal());
      await kept.operate('close', { workerId: ID });
      await kept.ask();
      expect([open.owns, kept.owns]).toEqual([[OWN, OWN], [undefined, undefined, undefined, undefined]]);
    } finally { await open.end(); await kept.end(); }
  });
});

describe('the store a session’s git writes to', () => {
  onHost('is the repository’s from its start with no sandbox, once its own is taken in, and its own in one', async () => {
    const dir = await tempDir(), gitdir = join(dir, 'gitdir'), common = join(dir, 'common'), link = join(gitdir, 'own-common', 'objects'), OWN_ONE = join('..', 'objects');
    mkdirSync(join(gitdir, 'own-common'), { recursive: true });
    symlinkSync(OWN_ONE, link);
    writeFileSync(join(gitdir, 'HEAD'), `${'1'.repeat(40)}\n`);
    const leads: string[] = [], starting = (step: string): void => { if (step === 'open') leads.push(readlinkSync(link)); };
    const holder = await holderOf({ starting, store: { gitdir, common, takenIn: true } }), untaken = await holderOf({ starting, store: { gitdir, common, takenIn: false } });
    try {
      await holder.ask(inTerminal());
      await holder.operate('close', { workerId: ID });
      await holder.ask();
      await untaken.ask(inTerminal());
      expect(leads).toEqual([join(common, 'objects'), OWN_ONE, OWN_ONE]);
      expect([holder, untaken].map(({ did }) => did.some((line) => line.includes(NOT_TAKEN_IN)))).toEqual([false, true]);
    } finally { await holder.end(); await untaken.end(); }
  });
});

describe('a proxy Briefy cannot use', () => {
  onHost.each(['socks4://p.test:1080', 'http://'])('named as %s is said on the row before a program whose traffic would pass it by starts', async (ALL_PROXY) => {
    const h = await holderOf({ masks: true });
    try {
      expect(await h.ask(inTerminal({ ALL_PROXY }), 'a-key')).toEqual({ open: true, row: [`${NO_SANDBOX} · ${PASSES_PROXY}`] });
      expect(h.did).toEqual([`told ${NO_SANDBOX} · ${PASSES_PROXY}`, 'program 0 started']);
    } finally { await h.end(); }
  });
});

describe('git’s ask at a push of an open session', () => {
  onHost('is in what its program starts with, is put to the daemon, and outlives the session until nothing it started runs', async () => {
    const said: unknown[] = [], over = new AbortController(), h = await holderOf({ held: {
      pushes: async (ask, variables) => { said.push(variables, await ask({ at: '/repo', remote: 'origin', url: 'https://host.test/a.git', refs: [], whole: true, exact: 'its digest' }, over.signal)); return { env: { GIT_CONFIG_COUNT: '4' }, done: () => { over.abort(); said.push('done'); } }; },
    } });
    try {
      expect(await h.ask(inTerminal({ KEPT: 'here' }))).toEqual({ open: true, row: [NO_SANDBOX] });
      expect(said).toEqual([{ KEPT: 'here' }, null]);
      expect(h.given[0]?.pushes).toEqual({ GIT_CONFIG_COUNT: '4' });
      await h.operate('close', { workerId: ID });
      expect([said.at(-1), h.kept.length, h.asks.map((signal) => signal?.aborted)]).toEqual([null, 1, [false]]);
      h.kept[0]?.();
      expect([said.at(-1), h.asks.map((signal) => signal?.aborted)]).toEqual(['done', [true]]);
    } finally { await h.end(); }
  });

  onHost('is asked for before it starts: where git would not ask, the session runs in the sandbox and its row says why', async () => {
    const h = await holderOf({ held: { way: ({ PATH = '' }) => Promise.resolve(err(`${PATH}/git is too old`)), pushes: () => Promise.reject(new Error('nothing is started')) } });
    try {
      expect(await h.ask(inTerminal({ PATH: '/old' }))).toEqual({ open: false, row: ['runs in the sandbox: /old/git is too old'] });
      expect(h.given[0]).not.toHaveProperty('environment');
      expect(h.given[0]?.calls).toBeUndefined();
    } finally { await h.end(); }
  });

  onHost('is asked from Briefy’s hooks folder on an older git, which its row says, and not where the CLI’s own sandbox may keep git from it', async () => {
    const asked: unknown[] = [], pushes: SessionsHeld['pushes'] = (_ask, _variables, o) => { asked.push(o.way); return Promise.resolve({ env: {}, done: () => undefined }); };
    const opened = async (way: Way, hooksClosed: string | null = null): Promise<unknown> => {
      const h = await holderOf({ held: { way: () => Promise.resolve(ok(way)), pushes }, own: { ...OWN, hooksClosed } });
      try { return await h.ask(inTerminal()); } finally { await h.end(); }
    };
    expect(await opened('folder')).toEqual({ open: true, row: [`${NO_SANDBOX} · ${FROM_FOLDER}`] });
    expect(await opened('config', 'on by the setting x')).toEqual({ open: true, row: [NO_SANDBOX] });
    expect(await opened('folder', 'on by the setting x')).toEqual({ open: false, row: [expect.stringMatching(/^runs in the sandbox: .* the CLI’s own sandbox, on by the setting x, may keep git from reading\. Git 2\.54 or later needs no such folder$/u)] });
    expect(asked).toEqual(['folder', 'config']);
  });
});

describe('the calls of a session', () => {
  onHost('are read as those of an open one only where it runs open', async () => {
    const h = await holderOf({ reads: READS });
    try {
      await h.ask();
      await h.operate('close', { workerId: ID });
      await h.ask(inTerminal());
      expect(h.given.map((o) => typeof o.calls)).toEqual(['undefined', 'function']);
    } finally { await h.end(); }
  });

  onHost('say who answered them only where it runs open, for as long as it does, and its row says where they cannot', async () => {
    const starts: unknown[] = [], closed: string[] = [], heard = { env: { SAYS: 'who' }, byUser: () => Promise.resolve(true), close: () => { closed.push('closed'); } };
    const h = await holderOf({ reads: { ...READS, record: { runs: () => Promise.resolve(false), answers: (variables) => { starts.push(variables); return Promise.resolve(starts.length === 1 ? heard : { unheard: 'it cannot be heard' }); } } } });
    try {
      await h.ask();
      await h.operate('close', { workerId: ID });
      expect(await h.ask(inTerminal({ KEPT: 'here' }))).toEqual({ open: true, row: [NO_SANDBOX] });
      expect([h.given[1]?.pushes?.['SAYS'], closed]).toEqual(['who', []]);
      await h.operate('close', { workerId: ID });
      expect(closed).toEqual(['closed']);
      expect((await h.ask(inTerminal())).row).toEqual([`${NO_SANDBOX} · it cannot be heard`]);
      expect(starts).toEqual([{ KEPT: 'here' }, {}]);
    } finally { await h.end(); }
  });
});

describe('the login of an open session whose task goes on in the sandbox', () => {
  onHost('carries no request of the old program’s from then on', async () => {
    const api = await vendorStandIn(), masks = createLoginMask({ upstream: { host: '127.0.0.1', port: api.port, secure: false } }), held: { masked: Masked | null } = { masked: null };
    await masks.ready();
    const door = roomDoor({
      cli: 'stand-in', versions: { oldest: '0.0.0', proven: '0.0.0' }, update: '', titles: null, floor: 'deny', masked: asGiven(masks),
      home: ({ masked }) => { held.masked = masked; return {}; }, args: () => ['-e', 'setInterval(() => {}, 1000)'],
    })(capabilityNamed('copilot', 'plan'));
    const h = await holderOf({ masks: true, opens: door.open });
    try {
      expect((await h.ask(inTerminal({ PATH: process.env['PATH'] ?? '' }), 'the-key')).open).toBe(true);
      const { masked } = held;
      if (masked === null) throw new Error('the session was given no placeholder');
      expect((await callThrough(masked, masked.placeholder, '/v1/messages')).status).toBe(200);
      expect(await h.operate('endOpen', { workerId: ID })).toEqual(ok('closed'));
      expect((await callThrough(masked, masked.placeholder, '/v1/messages')).status).toBe(403);
      expect(api.seen).toEqual(['Bearer the-key']);
    } finally { await h.end(); }
  });
});

// How the holder starts a session, with the CLI's own side a stand-in: what a failed start leaves, a start that meets a
// close, and what the row says before the program runs.
import { mkdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Size } from '../core/cell.js';
import { channel } from '../core/channel.js';
import { err, ok, type Result } from '../core/result.js';
import { MAYBE_UNREAD, SLOW } from '../core/words.js';
import { capabilityNamed } from '../evals/kit.js';
import { afterEach, describe, expect, vi } from 'vitest';
import { z } from 'zod';
import type { AdapterId, RoomDoor, RoomSpawn, SpawnOptions, Worker } from './adapter.js';
import type { StoreAt } from './daemon-git.js';
import { createLoginMask } from './egress-link.js';
import { blankScreen, rawSpawn, tempDir } from './fixture.js';
import { CLOSED, UNHEARD } from './first-hook.js';
import { onHost } from './jail-fixture.js';
import { roomAdapters } from './index.js';
import { jailFor, type JailSpec } from './jail.js';
import { residentWorker } from './keeper-client.js';
import { SESSIONS_HELD } from './keeper-fixture.js';
import { sessionOpener } from './keeper-opening.js';
import { keeperOperations, type HeldRoom } from './keeper-operations.js';
import { keeperNews, NEEDS_LOGIN, NOT_STARTED } from './keeper-wire.js';
import { keeperPacket } from './keeper-packet.js';
import { PROTOCOL } from './keeper-place.js';
import { environmentsHeld, FROM_FOLDER, NO_ENVIRONMENT, NO_SANDBOX, NOT_TAKEN_IN, PASSES_PROXY, type SessionsHeld } from './keeper-start.js';
import type { Masked } from './login-mask.js';
import { callThrough, vendorStandIn } from './mask-fixture.js';
import { onwardFor } from './onward.js';
import { NeedsSandbox, type OwnStart, type TrustSaid } from './own-start.js';
import { asGiven, roomDoor } from './room-door.js';
import { TerminalEnvironment } from './terminal-env.js';
import { LATE } from './session-calls.js';
import type { Way } from './worker-git.js';
import { KEYS_LOST, KEYS_UNSENT, TEXT_TYPED, TEXT_UNSENT, TEXT_WAITS } from './trust-asked.js';

/** The holder that a daemon's own side of a session is linked to. */
const linked = vi.hoisted((): { operate: (method: string, value: unknown) => Promise<unknown> } => ({ operate: () => Promise.resolve(null) }));
vi.mock('./keeper-link.js', async () => {
  const { err: no, ok: yes, tryCatch } = await import('../core/result.js');
  // As the link does (`keeper-peer.ts`): what the holder throws is answered.
  const call = async (method: string, value: unknown): Promise<unknown> => {
    if (method === 'known') return yes(null);
    const said = await tryCatch(() => linked.operate(method, value));
    return said.ok ? said.value : no(said.error.message);
  };
  return { linkOlder: () => Promise.resolve(no('no holder answers')), linkKeeper: () => Promise.resolve(yes({ call, tell: () => undefined, close: () => undefined, finish: () => undefined, live: () => true })) };
});

const ID = 'room-1';
const answer = z.object({ open: z.boolean(), news: z.array(z.object({ kind: z.string(), said: z.string().optional() })) });
const toldSetup = z.object({ news: z.object({ kind: z.literal('setup'), said: z.string(), tab: z.string().optional() }) });
const OWN: OwnStart = { trusts: '/repo', hooks: true, rules: { deny: [], ask: [], allow: ['Bash(make:*)'] }, memory: '/memory', hooksClosed: null, said: [] };
const READS = { callsIn: () => [], shell: '$SHELL' } as const;
const inTerminal = (variables: Readonly<Record<string, string>> = {}): { readonly environment: TerminalEnvironment | undefined; readonly joins?: boolean } => ({ environment: TerminalEnvironment.from(variables) });

/** A holder of one session whose CLI is a stand-in: what it did in turn, and its operations as a daemon calls them.
 *  `starting` hears each step of a start, and may fail it. `opens`: the door's own start, in the stand-in's place. */
const holderOf = async ({ starting = () => undefined, judged = ok(null), held, opens: own, hears, store = null, own: setup = OWN, ...door }: Pick<RoomDoor, 'masks' | 'reads' | 'firstHookMs' | 'slowStart' | 'trust' | 'hooksAwaitTrust' | 'heardHere' | 'hookOff' | 'brought' | 'ownLogin' | 'asStarted' | 'login' | 'signedIn'> & { /** Whether this program's hook is heard as it starts. */ readonly hears?: (n: number) => boolean; readonly store?: StoreAt | null; readonly own?: OwnStart; readonly starting?: (step: 'prepare' | 'open') => void; readonly held?: Partial<SessionsHeld>; /** What a daemon says of each call. */ readonly judged?: Result<null, string>; readonly opens?: RoomDoor['open'] } = {}) => {
  const home = await tempDir(), vendorHome = join(home, 'vendor'), did: string[] = [], /** What each setup news said of the tab. */ tabs: (string | undefined)[] = [], rooms = new Map<string, HeldRoom>(), environments = environmentsHeld();
  mkdirSync(vendorHome);
  const jail: JailSpec = { backend: 'off', worktree: home, home, writable: [], guarded: [], denied: [], vendor: [vendorHome], net: 'proxied' };
  /** How each program it started ends: at once, unless a test holds it. */
  const ends: (() => Promise<void>)[] = [];
  /** The end of each push's question. */
  const asks: (AbortSignal | undefined)[] = [];
  /** What each program was started with. */
  const given: SpawnOptions[] = [], spawns: RoomSpawn[] = [], drafts: string[] = [], owns: unknown[] = [], typed: [number, string][] = [];
  const program = (): Worker => {
    const n = ends.push(() => Promise.resolve()) - 1;
    did.push(`program ${String(n)} started`);
    let size: Size = { cols: 80, rows: 24 };
    return { id: ID, capability: capabilityNamed('copilot', 'plan'), send: () => channel(), interrupt: () => Promise.resolve(), close: () => { did.push(`program ${String(n)} closed`); return ends[n]?.() ?? Promise.resolve(); }, draft: ({ evidence, typed: was }) => { drafts.push(evidence); was?.(true); return true; }, screen: { ...blankScreen(), get size() { return size; }, resize: (next) => { size = next; return true; }, type: (bytes) => { did.push(`program ${String(n)} typed into`); typed.push([n, Buffer.from(bytes).toString()]); } } };
  };
  /** What it keeps of each session that closed. */
  const kept: (() => void)[] = [];
  const opens = sessionOpener({
    left: { keep: (_id, done) => { kept.push(done); }, closing: () => Promise.resolve() },
    rooms, environments, tell: () => undefined, attached: () => true, stopping: () => false, ready: () => Promise.resolve(), held: { ...SESSIONS_HELD, ...held },
    doorOf: () => ({ ...door, ready: () => Promise.resolve(err('not asked')), prepare: (room) => { starting('prepare'); owns.push(room.own); return Promise.resolve([]); }, open: (o, r) => { starting('open'); given.push(o); spawns.push(r); owns.push(r.own); if (hears?.(given.length - 1) === true) o.hooked?.(); return own === undefined ? program() : own(o, r); } }),
    ask: (method, value, signal) => { if (method === 'push') asks.push(signal); const told = method === 'news' ? toldSetup.safeParse(value) : null; if (told?.success === true) { did.push(`told ${told.data.news.said}`); tabs.push(told.data.news.tab); } return Promise.resolve(method === 'judge' ? judged : ok(null)); },
  });
  const operate = keeperOperations(rooms, opens, { closed: environments.drop, moved: () => undefined });
  const packet = (open?: ReturnType<typeof inTerminal>, token: string | null = null, adapter: AdapterId = 'copilot') => keeperPacket({ ...rawSpawn({ cwd: home, onPermission: () => Promise.resolve('deny') }), workerId: ID, vendorHome }, { session: 's', resume: false, cli: { file: process.execPath, version: '', note: '' }, token, told: () => undefined, own: setup, ...(open === undefined ? {} : { open }) }, { adapter, jail, protocol: PROTOCOL, store });
  const ask = async (open?: ReturnType<typeof inTerminal>, token?: string, adapter?: AdapterId) => {
    const said = await operate('open', packet(open, token, adapter));
    if (!said.ok) throw new Error(said.error);
    const read = answer.parse(said.value);
    return { open: read.open, row: read.news.map((n) => n.said) };
  };
  return { did, tabs, typed, home, vendorHome, ends, given, spawns, drafts, owns, kept, asks, rooms, operate, packet, ask, end: async () => { for (const h of rooms.values()) await h.end(); } };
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

describe('a session on the user’s own sign-ins that has the sandbox', () => {
  const login = { env: 'THE_KEY', asks: 'a key of theirs', shape: /./u }, ownLogin = (): boolean => true;
  onHost('starts no program without a login given to Briefy, and says what gives one, the text it was to start on and why', async () => {
    const h = await holderOf({ login, ownLogin, held: { way: () => Promise.resolve(err('git does not ask at a push')) } });
    try {
      const sent = h.packet(inTerminal());
      const said = await h.operate('open', { ...sent, room: { ...sent.room, first: 'fix the login page' } });
      expect(said).toEqual(err(`${NEEDS_LOGIN}: /drive login copilot asks for a key of theirs · the text for it was not sent, so send it again: fix the login page · runs in the sandbox: git does not ask at a push`));
      expect([h.given.length, h.rooms.size]).toEqual([0, 0]);
    } finally { await h.end(); }
  });

  onHost('says why it has the sandbox where its CLI asked for it', async () => {
    const h = await holderOf({ login, ownLogin, starting: (step) => { if (step === 'prepare') throw new NeedsSandbox('its hook did not load'); } });
    try {
      expect(await h.operate('open', h.packet(inTerminal()))).toEqual(err(`${NEEDS_LOGIN}: /drive login copilot asks for a key of theirs · runs in the sandbox: its hook did not load`));
    } finally { await h.end(); }
  });

  onHost.each([['on a key given to Briefy', { login, ownLogin }, 'sk-given'], ['signed out, with a sign-in of its own to offer', { login, ownLogin, signedIn: () => Promise.resolve(false) }, null], ['where its sessions never run on the user’s own sign-ins', { login }, null]] as const)('starts there %s', async (_what, door, token) => {
    const h = await holderOf(door);
    try {
      expect((await h.operate('open', h.packet(undefined, token))).ok).toBe(true);
      expect(h.given).toHaveLength(1);
    } finally { await h.end(); }
  });
});

describe('a session of a CLI that starts as the user starts it', () => {
  onHost.each([['starts as the user starts it', { asStarted: true }], ['keeps to the user’s own sign-ins', { ownKeys: true }]] as const)('is not given the key kept in Briefy where it %s, which it is in the sandbox, and goes on as it is where it is opened again', async (_, door) => {
    const h = await holderOf({ masks: true, ...door, ownLogin: () => true });
    try {
      const opens = (): ReturnType<typeof h.ask> => h.ask(inTerminal({ HTTPS_PROXY: 'http://p.test:1' }), 'a-key');
      expect([await opens(), await opens()]).toEqual(Array(2).fill({ open: true, row: [NO_SANDBOX] }));
      expect(await h.operate('open', h.packet(undefined, 'a-key'))).toMatchObject({ ok: false });
      expect((await h.ask(undefined, 'a-key')).open).toBe(false);
      expect(h.spawns.map((spawn) => spawn.token)).toEqual([null, 'a-key']);
    } finally { await h.end(); }
  });
});

describe('a session whose CLI turns out to need the sandbox as its home is made ready', () => {
  onHost('starts in it in the same opening, with one program, nothing left of the first try, and a row that says why', async () => {
    const ways: unknown[] = [];
    const h = await holderOf({ starting: (step) => { if (step === 'prepare' && ways.push(onwardFor(ID)) === 1) throw new NeedsSandbox('its hook did not load'); } });
    try {
      expect(await h.ask(inTerminal({ HTTPS_PROXY: 'http://p.test:1' }))).toEqual({ open: false, row: ['runs in the sandbox: its hook did not load'] });
      expect(ways).toEqual([expect.anything(), null]);
      expect([h.given.length, h.given[0] !== undefined && 'environment' in h.given[0], h.owns.at(-1), h.kept.length]).toEqual([1, false, undefined, 1]);
      expect(await h.operate('runs', { workerId: ID })).toEqual(ok('sandboxed'));
    } finally { await h.end(); }
  });
});

const WAIT_MS = 20_000, WAITING = 'waiting for Gemini to start; what you type is kept', CHECKING = 'Briefy checks its hook with Gemini first; what you type now is not sent', BOXED = `runs in the sandbox: ${UNHEARD}`;
/** A daemon's own side of a session of that holder, its opening under way. */
const sideOf = (h: Awaited<ReturnType<typeof holderOf>>, first?: string) => {
  const adapter = roomAdapters([]).find((a) => a.capability.id === 'gemini'), said: string[] = [], ids: string[] = [], open: boolean[] = [];
  if (adapter === undefined) throw new Error('Gemini has no sessions');
  linked.operate = h.operate;
  const jail: JailSpec = { backend: 'off', worktree: h.home, home: h.home, writable: [], guarded: [], denied: [], vendor: [h.vendorHome], net: 'proxied' };
  const w = residentWorker(adapter, { ...rawSpawn({ cwd: h.home, onPermission: () => Promise.resolve('deny') }), workerId: ID, vendorHome: h.vendorHome, jail: jailFor(jail) }, {
    room: { session: 's', resume: false, cli: { file: process.execPath, version: '', note: '' }, token: null, ...(first === undefined ? {} : { first }), told: (news) => { if (news.kind === 'setup') said.push(news.said); if (news.kind === 'session') ids.push(news.id); return undefined; }, open: { ...inTerminal(), runs: (is) => { open.push(is); } } }, jail, own: () => Promise.resolve(OWN),
  });
  return { w, said, ids, open };
};
/** Only the waits of a start are on this clock; the links and files of the test are real. */
const clocked = (): void => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); };
const programs = (h: Awaited<ReturnType<typeof holderOf>>, count: number): Promise<unknown> => vi.waitFor(() => { expect(h.given).toHaveLength(count); });

describe('a session whose hook is waited for', () => {
  afterEach(() => { vi.useRealTimers(); });

  onHost.each([['the hook is heard', true, 0, [NO_SANDBOX]], ['it is not', false, 1, [BOXED]]] as const)('is given what the user types once, in its order, to the program that runs then: %s', async (_what, hears, runs, row) => {
    clocked();
    const h = await holderOf({ firstHookMs: WAIT_MS, hears: () => hears });
    try {
      const { w, said, open } = sideOf(h);
      for (const text of ['fix', ' it', '\r']) w.screen?.type(Buffer.from(text));
      expect(h.typed).toEqual([]);
      await programs(h, 1);
      if (!hears) await vi.advanceTimersByTimeAsync(WAIT_MS);
      await vi.waitFor(() => { expect(h.typed).toEqual([[runs, 'fix'], [runs, ' it'], [runs, '\r']]); });
      expect([h.given.length, open, said]).toEqual([runs + 1, [hears], row]);
      expect(h.given.map((o) => 'environment' in o)).toEqual(hears ? [true] : [true, false]);
      await w.close();
    } finally { await h.end(); }
  });

  onHost('has a row that says it waits, before its program starts', async () => {
    clocked();
    const h = await holderOf({ firstHookMs: WAIT_MS });
    try {
      const { w } = sideOf(h);
      await programs(h, 1);
      expect([h.did.slice(0, 2), h.tabs]).toEqual([[`told ${WAITING}`, 'program 0 started'], ['starting']]);
      h.given[0]?.hooked?.();
      await vi.waitFor(() => { expect(h.tabs, 'the first start heard').toEqual(['starting', undefined]); });
      await w.close();
    } finally { await h.end(); }
  });

  onHost('has a row that says what a longer start is for, and the sandbox with the reason where its limit is reached', async () => {
    clocked();
    const asked: unknown[] = [], h = await holderOf({ firstHookMs: WAIT_MS, slowStart: ({ cwd, env }) => { asked.push(cwd, env['HOME']); return Promise.resolve({ waitMs: WAIT_MS * 2, said: 'it installs', cut: 'it was cut off' }); } });
    try {
      const { w, said } = sideOf(h);
      await programs(h, 1);
      expect([h.did.slice(0, 2), h.tabs]).toEqual([[`told ${WAITING} · it installs`, 'program 0 started'], ['installing']]);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      expect([h.given.length, h.did.includes('program 0 closed')]).toEqual([1, false]);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      await vi.waitFor(() => { expect(said).toEqual(['runs in the sandbox: it was cut off']); });
      expect(h.given.map((o) => 'environment' in o)).toEqual([true, false]);
      // Asked of the tab's own variables, which name no home, and not of the holder's.
      expect(new Set(asked)).toEqual(new Set([h.home, undefined]));
      await w.close();
    } finally { await h.end(); }
  });

  onHost('shows the program’s screen and takes a size for it, and no key', async () => {
    const h = await holderOf({ firstHookMs: WAIT_MS });
    const at = { workerId: ID }, opening = h.operate('open', h.packet(inTerminal()));
    try {
      expect(await h.operate('frame', { ...at, value: null })).toMatchObject({ ok: true });
      expect(await h.operate('resize', { ...at, value: { cols: 90, rows: 30 } })).toEqual(ok(true));
      const key = h.operate('keys', { ...at, value: Buffer.from('a').toString('base64') });
      expect([h.given.length, h.typed]).toEqual([1, []]);
      h.given[0]?.hooked?.();
      expect(await opening).toMatchObject(ok({ open: true, size: { cols: 90, rows: 30 } }));
      expect([await key, h.typed]).toEqual([ok('typed'), [[0, 'a']]]);
    } finally { await h.end(); }
  });

  onHost('is closed by a close at once, with one program and no start in the sandbox', async () => {
    const h = await holderOf({ firstHookMs: WAIT_MS }), opening = h.operate('open', h.packet(inTerminal()));
    try {
      await h.operate('frame', { workerId: ID, value: null });
      const closing = h.operate('close', { workerId: ID });
      await expect(opening).rejects.toThrow(CLOSED);
      expect(await closing).toEqual(err('this room is not held'));
      expect([h.did.filter((line) => line.startsWith('program')), h.rooms.size]).toEqual([['program 0 started', 'program 0 closed'], 0]);
    } finally { await h.end(); }
  });

  onHost.each([['none was given', undefined, 1, []], ['the second program had them', 'fix it', 2, ['fix it']]] as const)('goes on in the sandbox under an id of its own and without its first words: %s', async (_what, first, before, given) => {
    clocked();
    const h = await holderOf({ firstHookMs: WAIT_MS, hears: (n) => n === before - 2 });
    try {
      const { w, said, ids } = sideOf(h, first);
      await programs(h, before);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      await vi.waitFor(() => { expect(ids).toHaveLength(1); });
      const own = h.spawns.map((r) => r.session);
      expect([h.spawns.length, own[before - 1], own.slice(0, before).includes(own[before] ?? ''), ids]).toEqual([before + 1, 's', false, [own[before]]]);
      expect([h.spawns.flatMap((r) => r.first ?? []), said]).toEqual([given, [first === undefined ? BOXED : `${BOXED} · ${MAYBE_UNREAD}: ${first}`]]);
      // The daemon may ask for it by either id until its task has the new one.
      expect((await h.ask(inTerminal(), undefined, 'gemini')).open).toBe(false);
      expect(h.given).toHaveLength(before + 1);
      await w.close();
    } finally { await h.end(); }
  });

  onHost.each([
    ['gives its first words to the sandbox once where the program tried before it was not heard', {}, 'fix it', [[undefined, false], ['fix it', true]]],
    ['has the sandbox where a CLI that has to be heard in its own folder is silent in one the user trusts', { trust: () => 'trusted', hooksAwaitTrust: true, heardHere: { answers: 'yn', unheard: 'sign in there' } }, undefined, [[undefined, true], [undefined, false]]],
    ['goes on in the sandbox under its own id where its home holds a conversation brought into it', { brought: () => true }, undefined, [[undefined, true], [undefined, true]]],
  ] as const)('%s', async (_what, door, first, spawned) => {
    clocked();
    const h = await holderOf({ firstHookMs: WAIT_MS, ...door });
    try {
      const { w, said } = sideOf(h, first);
      await programs(h, 1);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      await vi.waitFor(() => { expect(said).toEqual(['heardHere' in door ? `${BOXED} · ${door.heardHere.unheard}` : BOXED]); });
      expect(h.spawns.map((r) => [r.first, r.session === 's'])).toEqual(spawned);
      await w.close();
    } finally { await h.end(); }
  });

  onHost.each([['trust is not decided', 'asks', CHECKING, []], ['it is', 'trusted', WAITING, [[0, '\r'], [0, 'a'], [0, 'b']]]] as const)('has keys typed before its answer, or not, as its row says, where %s', async (_what, trust, row, early) => {
    const h = await holderOf({ firstHookMs: WAIT_MS, trust: () => trust });
    try {
      const { w } = sideOf(h);
      for (const text of ['\r', 'a']) w.screen?.type(Buffer.from(text));
      await programs(h, 1);
      h.given[0]?.hooked?.();
      await vi.waitFor(() => { expect(w.screen?.live()).toBe(true); expect(w.open?.()).toBe(true); });
      w.screen?.type(Buffer.from('b'));
      await vi.waitFor(() => { expect(h.typed.at(-1)).toEqual([0, 'b']); });
      expect(h.typed).toEqual(early.length === 0 ? [[0, 'b']] : early);
      expect(h.did.filter((line) => line.endsWith(KEYS_UNSENT))).toHaveLength(early.length === 0 ? 1 : 0);
      expect(h.did[0]).toBe(`told ${row}`);
      await w.close();
    } finally { await h.end(); }
  });

  onHost.each([
    ['with no first words', { heard: [false, false], spawned: [[true, undefined], [false, undefined], [true, undefined]], renamed: 1, row: NO_SANDBOX }],
    ['with first words no program had yet', { first: 'fix it', heard: [false], spawned: [[true, undefined], [false, undefined], [true, 'fix it']], renamed: 0, row: NO_SANDBOX }],
    ['with first words one program had', { first: 'fix it', heard: [true], spawned: [[true, undefined], [true, 'fix it'], [false, undefined], [true, undefined]], renamed: 1, row: `${NO_SANDBOX} · ${MAYBE_UNREAD}: fix it` }],
  ] as const)('is heard in an empty folder where a trusted checkout is silent, and opens there with the user’s keys passing: %s', async (_what, { spawned, renamed, row, ...how }) => {
    clocked();
    const heard: readonly boolean[] = how.heard, h = await holderOf({ firstHookMs: WAIT_MS, trust: () => 'trusted', hooksAwaitTrust: true, hears: (n) => heard[n] === true || h.given[n]?.cwd !== h.home });
    try {
      const { w, said, ids, open } = sideOf(h, 'first' in how ? how.first : undefined), silent = spawned.findIndex(([own]) => !own);
      w.screen?.type(Buffer.from('\r'));
      await programs(h, silent);
      await vi.advanceTimersByTimeAsync(WAIT_MS);
      await vi.waitFor(() => { expect(open).toEqual([true]); });
      expect(h.spawns.map((r, n) => [h.given[n]?.cwd === h.home, r.first])).toEqual(spawned);
      expect([said, ids.length, h.did.filter((line) => line === `told ${CHECKING}`).length]).toEqual([[row], renamed, 1]);
      w.screen?.type(Buffer.from('1'));
      await vi.waitFor(() => { expect(h.typed).toEqual([[spawned.length - 1, '1']]); });
      await w.close();
    } finally { await h.end(); }
  });

  onHost('has the sandbox where a trusted checkout and an empty folder are both silent, after one start in each', async () => {
    clocked();
    const h = await holderOf({ firstHookMs: WAIT_MS, trust: () => 'trusted', hooksAwaitTrust: true });
    try {
      const { w, said } = sideOf(h);
      for (const count of [1, 2]) { await programs(h, count); await vi.advanceTimersByTimeAsync(WAIT_MS); }
      await vi.waitFor(() => { expect(said).toEqual([BOXED]); });
      expect(h.given.map((o) => ['environment' in o, o.cwd === h.home])).toEqual([[true, true], [true, false], [false, true]]);
      expect(h.did[0]).toBe('told waiting for Gemini to start; what you type is sent once it has started');
      await w.close();
    } finally { await h.end(); }
  });

  onHost('runs in its own folder with the user’s keys once it was heard in another, where its CLI runs no hook before the answer', async () => {
    const h = await holderOf({ firstHookMs: WAIT_MS, trust: () => 'asks', hooksAwaitTrust: true, hears: (n) => n === 0 });
    try {
      const { w, said } = sideOf(h, 'fix it');
      w.screen?.type(Buffer.from('\r'));
      await vi.waitFor(() => { expect(w.open?.()).toBe(true); });
      expect([h.given.map((o) => o.cwd === h.home), h.spawns.map((r) => r.first), said]).toEqual([[false, true], [undefined, 'fix it'], [NO_SANDBOX]]);
      w.screen?.type(Buffer.from('1'));
      await vi.waitFor(() => { expect(h.typed).toEqual([[1, '1']]); });
      // Text waits for the program's own first event.
      expect(await w.draft?.({ ask: '', evidence: 'and this' })).toBe(true);
      expect(h.drafts).toEqual([]);
      await h.spawns[1]?.told({ kind: 'session', id: 's' });
      await vi.waitFor(() => { expect(h.drafts).toEqual(['and this']); });
      await w.close();
    } finally { await h.end(); }
  });

  onHost('gives a CLI that has to be heard in its own folder no line before that, and starts it again in the sandbox where it is silent after the user’s yes', async () => {
    clocked();
    const record: { said: TrustSaid } = { said: 'asks' }, h = await holderOf({ firstHookMs: WAIT_MS, trust: () => record.said, hooksAwaitTrust: true, heardHere: { answers: 'yn', unheard: 'sign in there' }, hears: (n) => n === 0 });
    try {
      const { w } = sideOf(h, 'fix it');
      await vi.waitFor(() => { expect(w.open?.()).toBe(true); });
      expect(h.spawns.map((r) => r.first)).toEqual([undefined, undefined]);
      w.screen?.type(Buffer.from('y'));
      await vi.waitFor(() => { expect(h.typed).toEqual([[1, 'y']]); });
      record.said = 'trusted';
      w.screen?.type(Buffer.from('and this\r'));
      await vi.advanceTimersByTimeAsync(2 * WAIT_MS);
      expect(h.typed).toEqual([[1, 'y']]);
      await w.close();
      const { said } = sideOf(h, 'fix it');
      await vi.waitFor(() => { expect(said).toEqual([`${BOXED} · sign in there · ${TEXT_UNSENT}: fix it · ${KEYS_LOST}`]); });
      expect(h.spawns.at(-1)?.first).toBe('fix it');
    } finally { await h.end(); }
  });

  onHost('keeps text for it while its CLI asks about trust, its first words too, and puts it into the input line after a yes', async () => {
    const record: { said: TrustSaid } = { said: 'asks' }, h = await holderOf({ firstHookMs: WAIT_MS, trust: () => record.said, hears: () => true });
    try {
      const { w, said } = sideOf(h, 'fix it');
      expect(await w.draft?.({ ask: 'and this', evidence: '' })).toBe(true);
      expect([h.spawns.map((r) => r.first), h.drafts, said]).toEqual([[undefined], [], [`${NO_SANDBOX} · ${TEXT_WAITS}`]]);
      record.said = 'trusted';
      await h.spawns[0]?.told({ kind: 'session', id: 's' });
      await vi.waitFor(() => { expect(h.did.at(-1)).toContain(TEXT_TYPED); });
      expect(h.drafts).toEqual(['fix it\n\nand this']);
      await w.close();
    } finally { await h.end(); }
  });

  onHost('says on its row that the user switched Briefy’s hook off, until it is on again or the session ends, and still takes what they type', async () => {
    clocked();
    const now: { said: string | null } = { said: null }, looks = vi.fn(() => Promise.resolve(now.said)), h = await holderOf({ hookOff: looks });
    try {
      const { w, said } = sideOf(h);
      await vi.waitFor(() => { expect(said).toEqual([NO_SANDBOX]); });
      now.said = 'switched off';
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.did.filter((each) => each.startsWith('told'))).toEqual([`told ${NO_SANDBOX}`, `told ${NO_SANDBOX} · switched off`]);
      const later = z.object({ value: z.object({ news: z.array(keeperNews) }) }).parse(await h.operate('open', h.packet(inTerminal(), null, 'gemini')));
      expect(later.value.news, 'to a daemon that connects later').toContainEqual({ kind: 'setup', said: `${NO_SANDBOX} · switched off`, tab: 'hook-off' });
      await h.spawns[0]?.told({ kind: 'setup', said: 'its own news' });
      expect(h.did.at(-1), 'news of the program leaves it on the row').toBe(`told ${NO_SANDBOX} · its own news · switched off`);
      w.screen?.type(Buffer.from('/hooks\r'));
      await vi.waitFor(() => { expect(h.typed).toEqual([[0, '/hooks\r']]); });
      now.said = null;
      await vi.advanceTimersByTimeAsync(2000);
      expect(h.did.filter((each) => each.startsWith('told'))).toEqual([`told ${NO_SANDBOX}`, `told ${NO_SANDBOX} · switched off`, `told ${NO_SANDBOX} · its own news · switched off`, `told ${NO_SANDBOX}`]);
      expect(h.tabs).toEqual([undefined, 'hook-off', 'hook-off', undefined]);
      await w.close();
      const times = looks.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5000);
      expect(looks).toHaveBeenCalledTimes(times);
    } finally { await h.end(); }
  });

  onHost('says in the bar too that its CLI ran a call which the hook did not tell of, and that the hook is switched off', async () => {
    clocked();
    const now = { ran: 'c-1', switched: false }, seen = new Set<string>();
    const h = await holderOf({ reads: READS, hookOff: ({ heard, home, session }) => { seen.add(`${session()} ${home}`); return Promise.resolve(now.switched ? 'switched off' : heard.has(now.ran) ? null : 'a call was not told of'); } });
    try {
      const { w } = sideOf(h);
      await programs(h, 1);
      await h.spawns[0]?.told({ kind: 'session', id: 'named' });
      const last = async (): Promise<unknown> => { await vi.advanceTimersByTimeAsync(2000); return [h.did.findLast((each) => each.startsWith('told')), h.tabs.at(-1)]; };
      expect(await last()).toEqual([`told ${NO_SANDBOX} · a call was not told of`, 'hook-off']);
      await h.given[0]?.calls?.({ tool: 'Read', input: {}, id: 'c-1', log: '', cwd: '' });
      expect(await last()).toEqual([`told ${NO_SANDBOX}`, undefined]);
      now.switched = true;
      expect(await last()).toEqual([`told ${NO_SANDBOX} · switched off`, 'hook-off']);
      expect([...seen].at(-1)).toBe(`named ${h.vendorHome}`);
      await w.close();
    } finally { await h.end(); }
  });

  onHost('is not waited for in a session that has the sandbox', async () => {
    const h = await holderOf({ firstHookMs: 60_000 });
    try { expect(await h.ask()).toEqual({ open: false, row: [] }); } finally { await h.end(); }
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
      expect(h.did.filter((line) => line.startsWith('program'))).toEqual(['program 0 started', 'program 0 closed', 'program 1 started', 'program 1 typed into']);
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
    const said: unknown[] = [], over = new AbortController(), h = await holderOf({ reads: { ...READS, asksUnder: 'its-folder' }, held: {
      pushes: async (ask, variables, { under }) => { said.push(variables, under, await ask({ at: '/repo', remote: 'origin', url: 'https://host.test/a.git', refs: [], whole: true, exact: 'its digest' }, over.signal)); return { env: { GIT_CONFIG_COUNT: '4' }, done: () => { over.abort(); said.push('done'); } }; },
    } });
    try {
      expect(await h.ask(inTerminal({ KEPT: 'here' }))).toEqual({ open: true, row: [NO_SANDBOX] });
      expect(said).toEqual([{ KEPT: 'here' }, 'its-folder', null]);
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

  onHost('that Briefy does not answer in time have its row say once that it is slow, after what the row said', async () => {
    const h = await holderOf({ reads: READS, judged: err(LATE), held: { whole: () => true } });
    try {
      await h.ask(inTerminal());
      const calls = h.given[0]?.calls, call = { tool: 'x', input: null, id: 'c-1', log: '', cwd: '' };
      expect([await calls?.(call), await calls?.(call)]).toEqual([null, null]);
      expect(h.did.filter((line) => line.includes(SLOW))).toEqual([`told ${NO_SANDBOX} · ${SLOW}`]);
      const news = h.rooms.get(ID)?.news.get('setup');
      expect(news).toEqual({ kind: 'setup', said: `${NO_SANDBOX} · ${SLOW}` });
    } finally { await h.end(); }
  });

  onHost('that no hook could follow are asked about only where it runs open, by the terminal’s variables', async () => {
    const h = await holderOf({ reads: { ...READS, handsTo: ({ tool }, { env }) => Promise.resolve(tool === env['HANDS_OVER'] ? { agent: 'other', by: '1', why: 'it runs elsewhere', instead: 'Open it in a tab.' } : null) } });
    /** The calls whose hook was told that it waits for an answer. It may be told so more than once. */
    const asked = new Set<string>(), made = (tool: string): unknown => h.given.at(-1)?.calls?.({ tool, input: {}, id: 'c-1', log: '', cwd: '' }, { signal: new AbortController().signal, asked: () => { asked.add(tool); } });
    try {
      await h.ask();
      await made('agent');
      expect([...asked]).toEqual([]);
      await h.operate('close', { workerId: ID });
      await h.ask(inTerminal({ HANDS_OVER: 'agent' }));
      await made('agent');
      await made('edit');
      expect([...asked]).toEqual(['agent']);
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

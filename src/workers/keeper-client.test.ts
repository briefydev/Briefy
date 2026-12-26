// A room's terminal over the holder's socket (`keeper-client.ts`): a size asked for before the holder has answered is
// kept and sent once it has. A switch's carry (`rooms.ts relaunch`) was refused there, and the new CLI ran at the default
// 78×40 under a smaller pane, its top cut off where no wheel could reach it (the owner, 2026-10-14, task 187).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PTY } from '../core/budgets.js';
import { createBus } from '../core/events.js';
import { looked, rawSpawn } from './fixture.js';
import { roomAdapters } from './index.js';
import { jailFor, type JailSpec } from './jail.js';
import { residentWorker } from './keeper-client.js';
import { BOUNDARY_CHANGED, keeperOpen, type KeeperOpen, NEEDS_LOGIN, NOT_STARTED } from './keeper-wire.js';
import { hearKeeperOn } from './keeper-callbacks.js';
import { PROTOCOL } from './keeper-place.js';
import { KNOWN } from './keeper-known.js';
import type { RoomDoor, RoomNews, RoomSpawn } from './adapter.js';
import { TerminalEnvironment } from './terminal-env.js';
import { spawnEnv } from './env.js';

/** The holder, faked: every call it hears, and the `open` it answers only when the test says so. */
type Holder = { /** The older protocol that still holds the rooms, or none. */ older: number | null; readonly heard: { readonly method: string; readonly value: unknown; readonly mostMs?: number | undefined }[]; answer: (value: unknown) => void; refuse: (why: string) => void };
const holder = vi.hoisted((): Holder => ({ older: null, heard: [], answer: () => undefined, refuse: () => undefined }));

vi.mock('./keeper-link.js', async () => {
  const { err, ok } = await import('../core/result.js');
  const call = (method: string, value: unknown, _signal?: AbortSignal, mostMs?: number): Promise<unknown> => {
    holder.heard.push({ method, value, mostMs });
    if (method !== 'open') return Promise.resolve(ok(null));
    return new Promise((resolve) => {
      holder.answer = (v) => { resolve(ok(v)); };
      holder.refuse = (why) => { resolve(err(why)); };
    });
  };
  const linked = () => Promise.resolve(ok({ call, tell: () => undefined, close: () => undefined, finish: () => undefined, live: () => true }));
  // Unless a case names one, no holder of an older protocol runs here (scale step 3): every room opens on this daemon's own.
  return { linkKeeper: linked, linkOlder: (protocol: number) => (protocol === holder.older ? linked() : Promise.resolve(err('no holder answers'))) };
});

const SPEC: JailSpec = { backend: 'off', worktree: '/tmp/room-9', writable: [], net: 'proxied', home: '/tmp/home', denied: [], guarded: [], vendor: [], scratch: '/tmp/private-room-9', pinned: ['/tmp/private-room-9'], reads: ['/tmp/pictures-of-room-9'] };
const DEFAULT = { cols: 78, rows: 40 };
const PANE = { cols: 55, rows: 35 };

const opened = (workerId: string, modelCatalog?: string, told: (news: RoomNews) => undefined = () => undefined, { own, slowStart, ...session }: Pick<RoomSpawn, 'open' | 'leaves'> & Pick<RoomDoor, 'own' | 'slowStart'> = {}): ReturnType<typeof residentWorker> => {
  holder.heard.length = 0;
  const adapter = roomAdapters([]).find((a) => a.capability.id === 'claude-code');
  if (adapter?.room === undefined) throw new Error('no claude-code room door');
  const options = { ...rawSpawn({ cwd: SPEC.worktree, onPermission: () => Promise.resolve('deny' as const) }), workerId, bus: createBus(), vendorHome: null, jail: jailFor(SPEC) };
  return residentWorker(slowStart === undefined ? adapter : { ...adapter, room: { ...adapter.room, slowStart } }, options, { room: { session: 's', resume: false, cli: { file: '/bin/false', version: '2.1.299', note: '', ...(modelCatalog === undefined ? {} : { modelCatalog }) }, token: null, told, ...session }, jail: SPEC, own });
};
const resizes = (): readonly unknown[] => holder.heard.filter((h) => h.method === 'resize').map((h) => h.value);
/** The holder has been asked to open the room, and answers: the program started at `size`. The link and every call on
 *  it are promises that settle at once here, so a turn of the event loop has heard all they do. */
const answered = async (size: typeof DEFAULT): Promise<KeeperOpen> => {
  await looked();
  expect(holder.heard.filter((h) => h.method === 'open')).toHaveLength(1);
  expect(resizes()).toEqual([]);
  holder.answer({ size, live: true, news: [] });
  await looked();
  return keeperOpen.parse(holder.heard.find((h) => h.method === 'open')?.value);
};
/** The one resize the holder heard: the pane's size, for this room. */
const sentPane = async (workerId: string): Promise<void> => {
  await looked();
  expect(resizes()).toEqual([{ workerId, value: PANE }]);
};

/** A room opened on the holder, not answered yet: the news it is told, as it comes. */
const hearing = async (workerId: string): Promise<RoomNews[]> => {
  const news: RoomNews[] = [];
  opened(workerId, undefined, (n) => {
    news.push(n);
    return undefined;
  });
  await looked();
  return news;
};

describe('a session asked for with no sandbox', () => {
  const SENT = { DEPLOY_TOKEN: 'a-value-nobody-prints' }, open = { environment: TerminalEnvironment.from(SENT) };
  const own = { trusts: '/repo', hooks: true, rules: { deny: [], ask: [], allow: ['Bash(make:*)'] }, memory: '/memory', hooksClosed: null, said: [] };
  afterEach(() => { holder.older = null; });
  const asked = (): unknown => holder.heard.find((h) => h.method === 'open')?.value;
  const answers = async (said: object): Promise<void> => { holder.answer({ size: DEFAULT, live: true, news: [], ...said }); await looked(); };

  it('is sent the environment and the sandbox it has otherwise, and counts as sandboxed until the holder answers that it is open', async () => {
    const w = opened('room-open', undefined, undefined, { open });
    await looked();
    expect(asked()).toMatchObject({ open: { environment: SENT }, jail: { backend: SPEC.backend, worktree: SPEC.worktree } });
    expect(w.open?.()).toBe(false);
    await answers({ open: true });
    expect(w.open?.()).toBe(true);
    expect(holder.heard.filter((h) => h.method === KNOWN)).toHaveLength(1);
  });

  it('is given longer to answer where its CLI’s start takes longer, and never for a session in the sandbox', async () => {
    const most = async ({ slow, ...session }: Pick<RoomSpawn, 'open'> & { readonly slow: boolean }): Promise<unknown> => {
      opened('room-slow', undefined, undefined, { ...session, slowStart: () => Promise.resolve(slow ? { waitMs: 1, said: '', cut: '' } : null) });
      await answered(DEFAULT);
      return holder.heard.find((h) => h.method === 'open')?.mostMs;
    };
    expect([await most({ slow: true, open }), await most({ slow: false, open }), await most({ slow: true })]).toEqual([PTY.openInstallMs, undefined, undefined]);
  });

  it.each([['says it is sandboxed', { open: false }], ['says nothing of it', {}]])('is sandboxed where the holder %s', async (_what, said) => {
    const w = opened('room-shut', undefined, undefined, { open });
    await looked();
    await answers(said);
    expect(w.open?.()).toBe(false);
    expect(holder.heard.filter((h) => h.method === KNOWN)).toEqual([]);
  });

  it('is sent what the user’s own CLI gives it, read as it is asked for, and is not started where that cannot be read', async () => {
    opened('room-own', undefined, undefined, { open, own: (checkout) => Promise.resolve({ ...own, trusts: checkout }) });
    expect((await answered(DEFAULT)).open?.own).toEqual({ ...own, trusts: SPEC.worktree });
    const news: RoomNews[] = [];
    opened('room-unread', undefined, (n) => { news.push(n); return undefined; }, { open, own: () => Promise.reject(new Error('the disk is full')) });
    await vi.waitFor(() => { expect(news).toEqual([{ kind: 'exit', code: null, said: 'your own CLI’s setup could not be read: the disk is full', fate: 'lost' }]); });
    expect(holder.heard.filter((h) => h.method === 'open')).toEqual([]);
  });

  it('is told that it was not asked for where its start failed before that, and nothing once a holder was asked', async () => {
    const unsent = vi.fn(), runs = vi.fn();
    opened('room-unsent', undefined, undefined, { open: { ...open, unsent, runs }, own: () => Promise.reject(new Error('the disk is full')) });
    await vi.waitFor(() => { expect(unsent).toHaveBeenCalledTimes(1); });
    opened('room-lost', undefined, undefined, { open: { ...open, unsent, runs } });
    await looked();
    holder.refuse('the connection to the holder was lost');
    await looked();
    expect([unsent.mock.calls.length, runs.mock.calls]).toEqual([1, []]);
  });

  it('is told that no program was started where the holder says so, and that its answer is over in each case', async () => {
    for (const [why, times, fate] of [[`${NOT_STARTED}: its proxy did not listen`, 1, 'lost'], ['the connection to the holder was lost', 0, 'unread']] as const) {
      const unsent = vi.fn(), over = vi.fn(), news: RoomNews[] = [];
      opened('room-refused', undefined, (n) => { news.push(n); return undefined; }, { open: { ...open, unsent, answered: (until) => { void until.then(over); } } });
      await looked();
      expect(over).not.toHaveBeenCalled();
      holder.refuse(why);
      await vi.waitFor(() => { expect(over).toHaveBeenCalledTimes(1); });
      expect(unsent).toHaveBeenCalledTimes(times);
      expect(news).toEqual([{ kind: 'exit', code: null, said: why, fate }]);
    }
  });

  it.each([['shown before the answer', true, 'unread'], ['none shown', false, 'lost']] as const)('is told what became of its text by whether a program was started in the opening, where no other could be: %s', async (_what, shown, fate) => {
    const news: RoomNews[] = [];
    opened('room-shown', undefined, (n) => { news.push(n); return undefined; }, { open });
    await looked();
    if (shown) await hearKeeperOn(PROTOCOL)('news', { workerId: 'room-shown', news: { kind: 'setup', said: 'waits for its CLI' } });
    holder.refuse(`${NOT_STARTED}: its proxy did not listen`);
    await vi.waitFor(() => { expect(news.at(-1)).toEqual({ kind: 'exit', code: null, said: `${NOT_STARTED}: its proxy did not listen`, fate }); });
  });

  it('is told that nothing was sent where the user’s setup cannot be read for a second start, whatever became of the first', async () => {
    const unsent = vi.fn(), news: RoomNews[] = [], setup = vi.fn<NonNullable<RoomDoor['own']>>().mockResolvedValueOnce(own).mockRejectedValue(new Error('the disk is full'));
    opened('room-twice', undefined, (n) => { news.push(n); return undefined; }, { open: { ...open, unsent }, own: setup });
    await looked();
    holder.refuse(`${BOUNDARY_CHANGED}; its old process was closed — reopen it on the current settings`);
    await vi.waitFor(() => { expect(unsent).toHaveBeenCalledTimes(1); });
    expect(news).toEqual([{ kind: 'exit', code: null, said: 'your own CLI’s setup could not be read: the disk is full', fate: 'lost' }]);
    expect([setup.mock.calls.length, holder.heard.filter((h) => h.method === 'open').length]).toEqual([2, 1]);
  });

  it.each([[`${NEEDS_LOGIN}: how to give one`, true], [`${NOT_STARTED}: its proxy did not listen`, undefined]])('ends as one that waits for the user only where it lacks what signs it in: %s', async (why, waits) => {
    const news = await hearing('room-waits');
    holder.refuse(why);
    await vi.waitFor(() => { expect(news.map((each) => (each.kind === 'exit' ? [each.said, each.waits] : each.kind))).toEqual([[why, waits]]); });
  });

  it.each([['a prompt', 'fix the login page', ' · what you typed here was not sent either'], ['no report of the pane’s focus', '\u001B[I', ''], ['no report of its mouse', '\u001B[<0;4;2M', '']])('names what was typed while it started as not sent, where it lacks what signs it in: %s', async (_what, bytes, unsent) => {
    const news: RoomNews[] = [], w = opened('room-typed', undefined, (n) => { news.push(n); return undefined; });
    await looked();
    w.screen?.type(Buffer.from(bytes));
    holder.refuse(`${NEEDS_LOGIN}: how to give one`);
    await vi.waitFor(() => { expect(news).toContainEqual(expect.objectContaining({ kind: 'exit', said: `${NEEDS_LOGIN}: how to give one${unsent}`, waits: true })); });
  });

  it('is asked of a holder on protocol 5 as that holder knows it, with nothing of the environment, and is sandboxed there', async () => {
    holder.older = 5;
    const w = opened('room-five', undefined, undefined, { open });
    await looked();
    expect(asked()).not.toHaveProperty('open');
    expect(JSON.stringify(holder.heard)).not.toContain(SENT.DEPLOY_TOKEN);
    await answers({});
    expect(w.open?.()).toBe(false);
  });

  it('is read by the holder into what shows no variable, and an unreadable environment is none, unnamed in any error', async () => {
    opened('room-read');
    await looked();
    const sent = z.looseObject({}).parse(asked());
    const read = keeperOpen.parse({ ...sent, open: { environment: SENT, own: null, joins: false } });
    expect(read.open?.environment?.variables()).toEqual(SENT);
    expect(JSON.stringify(read)).not.toMatch(/DEPLOY_TOKEN|a-value-nobody-prints/u);
    const broken = keeperOpen.safeParse({ ...sent, cwd: 1, open: { environment: { ...SENT, DEPLOY_TOKEN: 7 }, own: null, joins: false } });
    expect(JSON.stringify(broken.error?.issues)).toContain('cwd');
    expect(JSON.stringify(broken.error?.issues)).not.toContain('DEPLOY_TOKEN');
    expect(keeperOpen.parse({ ...sent, open: { environment: null, own: null, joins: false } }).open).toEqual({ environment: undefined, own: null, joins: false });
  });
});

/** Everything the daemon sends a session's program, once its task goes on in the sandbox. */
describe('a session whose task goes on in the sandbox', () => {
  const inputs = (): readonly unknown[] => holder.heard.filter((h) => ['keys', 'type', 'draft'].includes(h.method));
  const KEYS = Buffer.from('ls\r'), DRAFT = { ask: 'go on', evidence: '' };
  const session = (workerId: string): { readonly w: ReturnType<typeof opened>; readonly leaves: AbortController; readonly runs: boolean[] } => {
    const leaves = new AbortController(), runs: boolean[] = [];
    return { w: opened(workerId, undefined, undefined, { open: { environment: undefined, runs: (open) => { runs.push(open); } }, leaves: leaves.signal }), leaves, runs };
  };
  const runsOpen = async (): Promise<void> => { await looked(); holder.answer({ size: DEFAULT, live: true, news: [], open: true }); await looked(); };

  it('is sent neither keys nor a draft, though it took both before', async () => {
    const { w, leaves, runs } = session('room-left');
    await runsOpen();
    w.screen?.type(KEYS);
    await w.draft?.(DRAFT);
    await looked();
    expect([runs, inputs().length]).toEqual([[true], 2]);
    leaves.abort();
    w.screen?.type(KEYS);
    expect(await w.draft?.(DRAFT)).toBe(false);
    await looked();
    expect(inputs()).toHaveLength(2);
  });

  it('is not sent the keys and the draft that waited on the holder’s answer', async () => {
    const { w, leaves } = session('room-early');
    w.screen?.type(KEYS);
    const drafted = w.draft?.(DRAFT);
    leaves.abort();
    await runsOpen();
    expect(await drafted).toBe(false);
    expect(inputs()).toEqual([]);
  });
});

describe('a room’s terminal over the holder', () => {
  it('carries checked startup model settings through the holder’s parsed packet', async () => {
    const catalog = '{"models":[{"slug":"new-model","supports_reasoning_effort_updates":false}]}';
    opened('room-codex', catalog);
    const packet = await answered(DEFAULT);
    expect(packet.room.cli.modelCatalog).toBe(catalog);
    // A room's jail in the holder reads the pictures its goals take, as the daemon drew it.
    expect(packet.jail.reads).toEqual(SPEC.reads);
  });

  it('keeps a size asked for before the holder answered, and sends it once it has', async () => {
    const w = opened('room-9');
    // A switch's carry, at once: taken, not refused, and what the terminal says it is from now on.
    expect(w.screen?.resize(PANE)).toBe(true);
    expect(w.screen?.size).toEqual(PANE);
    // The holder answers: the program started at the default, and is told its pane.
    const packet = await answered(DEFAULT);
    expect(spawnEnv({ port: packet.port, jail: jailFor(packet.jail) })['TMPDIR']).toBe('/tmp/private-room-9');
    expect([packet.jail.scratch, packet.jail.pinned]).toEqual(['/tmp/private-room-9', ['/tmp/private-room-9']]);
    await sentPane('room-9');
    expect(w.screen?.size).toEqual(PANE);
  });

  it('sends nothing when the size asked for early is the one the program started at', async () => {
    const w = opened('room-10');
    expect(w.screen?.resize(DEFAULT)).toBe(true);
    await answered(DEFAULT);
    expect(resizes()).toEqual([]);
    // Open, a later size goes straight out.
    expect(w.screen?.resize(PANE)).toBe(true);
    await sentPane('room-10');
  });
  // The owner, 2026-12-02: an agent read "failed to resume: exit 143" each time Briefy came back to it. The holder closed
  // its live program for a changed boundary, that program's end reached the room as its own, and the open was refused.
  it('opens again at once where the holder closed the old program for a changed boundary, whose end is not the room’s', async () => {
    const news = await hearing('room-12');
    // The old program, closed by the holder, says its end before the open is answered.
    await hearKeeperOn(PROTOCOL)('news', { workerId: 'room-12', news: { kind: 'exit', code: 143, said: '' } });
    holder.refuse(`${BOUNDARY_CHANGED}; its old process was closed — reopen it on the current settings`);
    await looked();
    expect(holder.heard.filter((h) => h.method === 'open')).toHaveLength(2);
    holder.answer({ size: DEFAULT, live: true, news: [] });
    await looked();
    expect(news).toEqual([]);
    // Its own end, after it is open, is the room's.
    await hearKeeperOn(PROTOCOL)('news', { workerId: 'room-12', news: { kind: 'exit', code: 1, said: 'died' } });
    expect(news).toEqual([{ kind: 'exit', code: 1, said: 'died', fate: 'unread' }]);
  });
  // The review of that fix: an end said before the answer is the room's own where the open was not refused — a program
  // that never started says it before the answer that opened it — and it is said once it is attached, not lost.
  it('says a room’s own early end once it is attached, where its open was answered', async () => {
    const news = await hearing('room-13');
    await hearKeeperOn(PROTOCOL)('news', { workerId: 'room-13', news: { kind: 'exit', code: null, said: 'it never started' } });
    expect(news).toEqual([]);
    holder.answer({ size: DEFAULT, live: false, news: [] });
    await looked();
    expect(news).toEqual([{ kind: 'exit', code: null, said: 'it never started', fate: 'unread' }]);
  });
  it('says nothing of text for an end heard before the answer, where the program answered for is live', async () => {
    const news = await hearing('room-14'), end: RoomNews = { kind: 'exit', code: 143, said: '' };
    await hearKeeperOn(PROTOCOL)('news', { workerId: 'room-14', news: end });
    await answered(DEFAULT);
    expect(news).toEqual([end]);
  });
});

// **An open session goes on in the sandbox once another sender's input reaches its task**: its program is ended, and the
// one after it is sandboxed and alone reads that input. Real rooms on a real pool and store; the program that would hold
// their terminals is a stand-in, which records every program it was asked to start and all it was sent.
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import type { Store } from '../memory/store.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { asPersonFor, type Speaker } from '../memory/work-origin.js';
import { looked, until } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import { hearKeeperOn } from '../workers/keeper-callbacks.js';
import { PROTOCOL } from '../workers/keeper-place.js';
import * as owned from '../workers/owned.js';
import type { PoolOptions } from '../workers/pool.js';
import { moveAll, type Mover } from '../workers/sandbox-move.js';
import { opened, roomsOn, WAIT_MS, type Held } from './rooms-fixture.js';
import { screenControls } from './screen.js';

type Started = { readonly workerId: string; readonly open: boolean; readonly first: string | null; readonly keys: string[]; readonly drafts: unknown[]; ended: boolean };
/** `held`: the holder answers no start until the test says so. */
type Holder = { readonly started: Started[]; held: PromiseWithResolvers<undefined> | null };
const holder = vi.hoisted((): Holder => ({ started: [], held: null }));

// Sessions open here where their task is the user's own, as they will once their CLI's launch can.
vi.mock(import('../workers/sandbox-for.js'), async (importOriginal) => ({ ...(await importOriginal()), opensOn: (pool) => (s) => s.room !== undefined && s.taskId !== null && pool.traced?.(s.taskId) === true }));

vi.mock('../workers/keeper-link.js', async () => {
  const { z } = await import('zod');
  const opens = z.object({ workerId: z.string(), open: z.unknown().optional(), room: z.object({ first: z.string().nullable() }) }), sent = z.object({ workerId: z.string(), value: z.unknown() });
  const call = async (method: string, value: unknown): Promise<unknown> => {
    if (method === 'open') {
      const { workerId, open, room } = opens.parse(value);
      holder.started.push({ workerId, open: open !== undefined, first: room.first, keys: [], drafts: [], ended: false });
      await holder.held?.promise;
      return ok({ size: { cols: 78, rows: 40 }, live: true, open: open !== undefined, news: [{ kind: 'reading', state: 'idle', line: '' }] });
    }
    const { workerId, value: input } = sent.partial({ value: true }).parse(value), program = holder.started.findLast((p) => p.workerId === workerId && !p.ended);
    if (method === 'keys') program?.keys.push(Buffer.from(z.string().parse(input), 'base64').toString());
    if (method === 'draft') program?.drafts.push(input);
    if (method === 'close' && program !== undefined) program.ended = true;
    return ok(method === 'draft' ? true : null);
  };
  const link = { call, tell: () => undefined, close: () => undefined, finish: () => undefined, live: () => true };
  return { linkKeeper: () => Promise.resolve(ok(link)), linkOlder: () => Promise.resolve(err('no holder answers')) };
});

beforeEach(() => { holder.started.length = 0; holder.held = null; holdSettings({ '': { ownWork: 'open' } }); });
afterEach(() => { holder.held?.resolve(undefined); holdSettings({}); });

type Session = {
  readonly h: Held; readonly id: string;
  /** Input for the session, by who sends it, on the way each takes in the daemon. */
  readonly from: (speaker: Speaker | 'here') => { readonly tell: (words: string) => Result<string, string>; readonly keys: (typed: string) => Result<string, string>; readonly change: (model: string) => Promise<Result<unknown, string>> };
  /** How each program was started, in order. */
  readonly starts: () => readonly (readonly [string, string | null])[];
  readonly rows: readonly string[];
};
/** `sessions`: what goes in place of the store's record of the sessions asked for open. */
type Records = NonNullable<PoolOptions['sessions']>;
const withSession = async (then: (s: Session) => Promise<void>, sessions: (store: Store) => Partial<Records> = () => ({})): Promise<void> => {
  const movers = new Set<Mover>(), rows: string[] = [];
  const ownIn = (store: Store): ReturnType<typeof ownWorkIn> => ownWorkIn(() => store, () => undefined, moveAll(movers));
  const h = await roomsOn('allow', { held: (store) => { const own = ownIn(store); return { jail: 'seatbelt', traced: own.traced, shared: own.shared, sessions: { ...store, ...sessions(store) }, restsOn: own.restsOn, movers }; } });
  h.bus.subscribe((e) => { if (e.type === 'task.alert') rows.push(e.detail); });
  try {
    const id = await opened(h, { asPerson: asPersonFor('here') }), own = ownIn(h.store), controls = screenControls(h.rooms.screen, '');
    const from: Session['from'] = (speaker) => {
      const heard = speaker === 'here' ? <R>(_id: string, pass: () => R): R => pass() : own.heard(speaker);
      return {
        tell: (words) => heard(id, () => h.rooms.tell(id, words)),
        keys: (typed) => heard(id, () => controls.keys(id, Buffer.from(typed), { elsewhere: speaker !== 'here' })),
        change: async (model) => heard(id, () => h.rooms.carry(id, { model })),
      };
    };
    await then({ h, id, from, rows, starts: () => holder.started.map((p) => [p.open ? 'open' : 'sandboxed', p.first] as const) });
  } finally { await h.close(); }
};
const settled = (s: Session, programs: number): Promise<boolean> => until(() => holder.started.length === programs && s.h.row(s.id).lastAction.startsWith('idle'), WAIT_MS);
const AGAIN = (id: string): Result<never, string> => err(`#${id} is starting again in the sandbox: send that again in a moment`);

onHost('gives a tell from another sender to the sandboxed program alone, and says why on the row', () => withSession(async (s) => {
  s.from('here').keys('mine');
  await looked();
  expect(s.from('phone').tell('also keep the old name').ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
  expect(s.starts()).toEqual([['open', null], ['sandboxed', 'also keep the old name']]);
  expect(holder.started.map((p) => [p.keys, p.ended])).toEqual([[['mine'], true], [[], false]]);
  expect(s.rows).toContain('words came from your phone, so it goes on in the sandbox');
}));

onHost('is recorded as asked for open until what it left running is stopped, and is in the sandbox where that cannot be recorded', async () => {
  const recorded = ({ h }: Session): readonly string[] => { const read = h.store.sessionsOpened(); return read.ok ? [...read.value.keys()] : [read.error.message]; };
  await withSession(async (s) => {
    expect(recorded(s)).toEqual([s.id]);
    s.from('phone').tell('go on');
    expect(await settled(s, 2)).toBe(true);
    expect(recorded(s)).toEqual([]);
  });
  holder.started.length = 0;
  await withSession((s) => {
    expect([s.starts(), recorded(s)]).toEqual([[['sandboxed', null]], []]);
    return Promise.resolve();
  }, () => ({ sessionOpens: () => err(new Error('the disk is full')) }));
});

onHost('says that text it was sent was not delivered where it could not start again, and only then', async () => {
  const LOST = 'the text sent to it was not delivered', table = vi.spyOn(owned, 'sessionTable').mockResolvedValue(err('ps is gone'));
  try {
    for (const [send, lost] of [[(s: Session): unknown => s.from('phone').tell('use pnpm'), true], [(s: Session): unknown => s.from('phone').keys('x'), false]] as const) {
      await withSession(async (s) => {
        send(s);
        expect(await until(() => s.h.row(s.id).lastAction.includes('failed to resume'), WAIT_MS)).toBe(true);
        expect([s.h.row(s.id).lastAction.includes('ps is gone'), s.h.row(s.id).lastAction.includes(LOST)]).toEqual([true, lost]);
      });
    }
  } finally { table.mockRestore(); }
});

onHost('is no death where its program ends as a restart before the move is still finishing', () => withSession(async (s) => {
  let moved = false;
  const stop = s.h.bus.subscribe((e) => {
    if (moved || e.type !== 'task.alert' || !e.detail.startsWith('idle') || holder.started.length !== 2) return;
    moved = true;
    s.from('phone').keys('x');
    void hearKeeperOn(PROTOCOL)('news', { workerId: `room-${s.id}`, news: { kind: 'exit', code: 0, said: '' } });
  });
  try {
    expect(s.from('here').tell('go on').ok).toBe(true);
    expect(await settled(s, 3)).toBe(true);
    expect([moved, s.starts().map(([how]) => how)]).toEqual([true, ['open', 'open', 'sandboxed']]);
    expect(s.rows.filter((line) => line.includes('its CLI was closed') || line.includes('failed to resume'))).toEqual([]);
  } finally { stop(); }
}));

onHost('gives the sandboxed program the text another sender typed while the open one waited for an answer', () => withSession(async (s) => {
  await hearKeeperOn(PROTOCOL)('news', { workerId: `room-${s.id}`, news: { kind: 'reading', state: 'needs you', line: 'run ls?' } });
  expect(s.h.row(s.id).lastAction).toContain('needs you');
  expect(s.from('here').tell('use pnpm').ok).toBe(false);
  expect(s.from('phone').tell('use pnpm').ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
  expect(s.starts()).toEqual([['open', null], ['sandboxed', 'use pnpm']]);
}));

onHost('drops keys from another sender as it moves, tells that sender, and takes the next ones in the sandbox', () => withSession(async (s) => {
  expect(s.from('phone').keys('rm -rf build\r')).toEqual(AGAIN(s.id));
  expect(s.from('phone').keys('again\r')).toEqual(AGAIN(s.id));
  // The user's own are dropped with nothing said, as between any two programs.
  expect(s.from('here').keys('x')).toEqual(ok(''));
  expect(await settled(s, 2)).toBe(true);
  expect(s.from('phone').keys('ls\r')).toEqual(ok(''));
  await looked();
  expect(holder.started.map((p) => p.keys)).toEqual([[], ['ls\r']]);
  expect(s.starts()).toEqual([['open', null], ['sandboxed', null]]);
}));

onHost('starts once for all it is told while it moves, and once more for a switch asked for then', () => withSession(async (s) => {
  expect([s.from('phone').tell('one').ok, s.from('slack').tell('two').ok]).toEqual([true, true]);
  const changed = s.from('phone').change('m-2');
  expect((await changed).ok).toBe(true);
  expect(await settled(s, 3)).toBe(true);
  expect(s.starts()).toEqual([['open', null], ['sandboxed', 'one\n\ntwo'], ['sandboxed', null]]);
}));

onHost('moves before a switch another sender asks for, and switches in the sandbox', () => withSession(async (s) => {
  expect((await s.from('here').change('m-2')).ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
  const program = holder.started[1];
  expect((await s.from('phone').change('m-1')).ok).toBe(true);
  expect(s.starts().map(([how]) => how)).toEqual(['open', 'open', 'sandboxed', 'sandboxed']);
  expect([program?.keys, program?.drafts, program?.ended]).toEqual([[], [], true]);
}));

onHost('moves where the input came as it was opening again, and the words the user gave it then stay theirs', () => withSession(async (s) => {
  const waits = Promise.withResolvers<undefined>();
  holder.held = waits;
  expect(s.from('here').tell('my own words').ok).toBe(true);
  expect(await until(() => holder.started.length === 2, WAIT_MS)).toBe(true);
  expect(s.from('phone').tell('theirs').ok).toBe(true);
  holder.held = null;
  waits.resolve(undefined);
  expect(await until(() => s.starts().some(([, first]) => first === 'theirs'), WAIT_MS)).toBe(true);
  expect(s.starts().slice(0, 2)).toEqual([['open', null], ['open', 'my own words']]);
  expect(s.starts().slice(2).every(([how]) => how === 'sandboxed')).toBe(true);
  // Its first program may have ended before it read them, and nobody but the user can tell.
  expect(s.rows.filter((line) => line.includes('may not have been read'))).toEqual([expect.stringMatching(/: my own words$/u)]);
}));

onHost('is refused every call its open program still makes, and never opens again', () => withSession(async (s) => {
  const judge = (): Promise<Result<unknown, string>> => hearKeeperOn(PROTOCOL)('judge', { workerId: `room-${s.id}`, tool: 'Bash', input: { command: 'ls' } });
  expect((await judge()).ok).toBe(true);
  s.from('phone').keys('x');
  expect((await judge()).ok).toBe(false);
  expect(await settled(s, 2)).toBe(true);
  expect((await judge()).ok).toBe(true);
  expect((await s.h.rooms.signedIn(s.id)).ok).toBe(true);
  expect(s.starts().map(([how]) => how)).toEqual(['open', 'sandboxed', 'sandboxed']);
}));

onHost('goes on open for the user’s own input', () => withSession(async (s) => {
  expect(s.from('here').tell('go on').ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
  expect(s.rows.filter((line) => line.includes('may not have been read'))).toEqual([]);
  expect(s.starts()).toEqual([['open', null], ['open', 'go on']]);
}));

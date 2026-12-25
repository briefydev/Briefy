// **An open session goes on in the sandbox once another sender's input reaches its task**: its program is ended, and the
// one after it is sandboxed and alone reads that input. Real rooms on a real pool and store; the program that would hold
// their terminals is a stand-in, which records every program it was asked to start and all it was sent.
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { createBus } from '../core/events.js';
import { holdSettings, ownWorkOpens } from '../core/setting.js';
import type { Store } from '../memory/store.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { asPersonFor, type Speaker } from '../memory/work-origin.js';
import { looked, until } from '../workers/fixture.js';
import { onHost } from '../workers/jail-fixture.js';
import type { RoomNews } from '../workers/adapter.js';
import { hearKeeperOn } from '../workers/keeper-callbacks.js';
import { PROTOCOL } from '../workers/keeper-place.js';
import * as owned from '../workers/owned.js';
import type { PoolOptions } from '../workers/pool.js';
import type { opensOn } from '../workers/sandbox-for.js';
import { moveAll, type Mover } from '../workers/sandbox-move.js';
import { waiting } from './row-news.js';
import { opened, roomsOn, WAIT_MS, type Held } from './rooms-fixture.js';
import { screenControls } from './screen.js';

type Started = { readonly workerId: string; readonly open: boolean; readonly first: string | null; readonly keys: string[]; readonly drafts: unknown[]; /** Asked to end, which it may take its time over. */ closing: boolean; ended: boolean };
/** `held`: the holder answers no start until the test says so. `ends`: nor any close. `asked`: hears each start before it is answered. `refuses`: why it refuses each next start.
 *  `dies`: what each next program it answers for said as it ended. */
type Holder = { readonly started: Started[]; readonly refuses: string[]; readonly dies: string[]; held: PromiseWithResolvers<undefined> | null; ends: PromiseWithResolvers<undefined> | null; asked: () => void };
const holder = vi.hoisted((): Holder => ({ started: [], refuses: [], dies: [], held: null, ends: null, asked: () => undefined }));

// Sessions open here where their task is the user's own and the setting opens it, whatever the setting and the CLI.
vi.mock(import('../workers/sandbox-for.js'), async (importOriginal) => { const real = await importOriginal(); return { ...real, opensOn: (pool) => {
  const opens: ReturnType<typeof opensOn>['opens'] = (s) => ownWorkOpens('worker', pool.repo) && s.room !== undefined && s.taskId !== null && pool.traced?.(s.taskId) === true;
  return { ...real.opensOn(pool), opens, runsOf: (s) => ({ run: opens(s) ? { open: true } : {}, egress: pool.egress, launch: () => ({}), checks: () => ({}) }), readGit: (_s, read) => read() };
} }; });

vi.mock('../workers/keeper-link.js', async () => {
  const { z } = await import('zod');
  const opens = z.object({ workerId: z.string(), open: z.unknown().optional(), room: z.object({ first: z.string().nullable() }) }), sent = z.object({ workerId: z.string(), value: z.unknown() });
  const runs = (said: string | undefined): object => (said === undefined ? { live: true, news: [{ kind: 'reading', state: 'idle', line: '' }] } : { live: false, news: [{ kind: 'exit', code: 1, said }] });
  const closes = async (program: Started | undefined): Promise<void> => {
    if (program !== undefined) program.closing = true;
    await holder.ends?.promise;
    if (program !== undefined) program.ended = true;
  };
  const starts = async (value: unknown): Promise<unknown> => {
    const { workerId, open, room } = opens.parse(value);
    holder.started.push({ workerId, open: open !== undefined, first: room.first, keys: [], drafts: [], closing: false, ended: false });
    const why = holder.refuses.shift();
    holder.asked();
    await holder.held?.promise;
    if (why !== undefined) return err(why);
    return ok({ size: { cols: 78, rows: 40 }, open: open !== undefined, ...runs(holder.dies.shift()) });
  };
  const call = async (method: string, value: unknown): Promise<unknown> => {
    if (method === 'open') return starts(value);
    if (method === 'known') return ok(null);
    const { workerId, value: input } = sent.partial({ value: true }).parse(value), program = holder.started.findLast((p) => p.workerId === workerId && !p.ended);
    if (method === 'keys') program?.keys.push(Buffer.from(z.string().parse(input), 'base64').toString());
    if (method === 'draft') program?.drafts.push(input);
    if (method === 'close') await closes(program);
    return ok(method === 'draft' ? true : null);
  };
  const link = { call, tell: () => undefined, close: () => undefined, finish: () => undefined, live: () => true };
  return { linkKeeper: () => Promise.resolve(ok(link)), linkOlder: () => Promise.resolve(err('no holder answers')) };
});

beforeEach(() => { holder.started.length = 0; holder.refuses.length = 0; holder.dies.length = 0; holder.held = null; holder.ends = null; holder.asked = () => undefined; holdSettings({ '': { ownWork: 'open' } }); });
afterEach(() => { vi.useRealTimers(); holder.held?.resolve(undefined); holder.ends?.resolve(undefined); holdSettings({}); });

type Session = {
  readonly h: Held; readonly id: string;
  /** Input for the session, by who sends it, on the way each takes in the daemon. */
  readonly from: (speaker: Speaker | 'here') => { readonly tell: (words: string) => Result<string, string>; readonly keys: (typed: string) => Result<string, string>; readonly change: (model: string) => Promise<Result<unknown, string>> };
  /** How each program was started, in order. */
  readonly starts: () => readonly (readonly [string, string | null])[];
  readonly rows: readonly string[];
  /** What its row was told holds its start. */
  readonly held: readonly string[];
  /** The user sets their own work to the sandbox. */
  readonly sandbox: () => void;
};
/** `sessions`: what goes in place of the store's record of the sessions asked for open. */
type Records = NonNullable<PoolOptions['sessions']>;
const withSession = async (then: (s: Session) => Promise<void>, sessions: (store: Store) => Partial<Records> = () => ({}), context: NonNullable<PoolOptions['context']> = () => []): Promise<void> => {
  const movers = new Set<Mover>(), rows: string[] = [], held: string[] = [];
  const ownIn = (store: Store): ReturnType<typeof ownWorkIn> => ownWorkIn(() => store, () => undefined, moveAll(movers));
  const h = await roomsOn('allow', { held: (store) => { const own = ownIn(store); return { context, held: (id, line) => { held.push(line); waiting({ store, bus: createBus() }, id, line); }, jail: 'seatbelt', traced: own.traced, shared: own.shared, sessions: { ...store, ...sessions(store) }, restsOn: own.restsOn, movers }; } });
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
    await then({ h, id, from, rows, held, sandbox: () => { holdSettings({ '': { ownWork: 'sandbox' } }); moveAll(movers).open('', () => ''); }, starts: () => holder.started.map((p) => [p.open ? 'open' : 'sandboxed', p.first] as const) });
  } finally { await h.close(); }
};
const settled = (s: Session, programs: number): Promise<boolean> => until(() => holder.started.length === programs && s.h.row(s.id).lastAction.startsWith('idle'), WAIT_MS);
/** A session the user's setting put in the sandbox, beside what its open program left running, which cannot be stopped until `table`
 *  says otherwise. The clock is the test's to move. */
const beside = (then: (s: Session, table: { readonly looks: () => number; readonly gone: () => void }) => Promise<void>): Promise<void> => withSession(async (s) => {
  const table = vi.spyOn(owned, 'sessionTable').mockResolvedValue(err('ps is gone'));
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
  try {
    s.sandbox();
    expect(await settled(s, 2)).toBe(true);
    await then(s, { looks: () => table.mock.calls.length, gone: () => { table.mockResolvedValue(ok([])); } });
  } finally { table.mockRestore(); }
});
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

onHost('gives what other senders send to no program until the open one has ended and the sandboxed one is up', () => withSession(async (s) => {
  const ends = Promise.withResolvers<undefined>(), answers = Promise.withResolvers<undefined>();
  Object.assign(holder, { ends, held: answers });
  const programs = (): unknown => holder.started.map((p) => [p.open, p.first, p.keys, p.drafts, p.ended]);
  expect([s.from('phone').tell('use pnpm').ok, s.from('phone').keys('ls\r'), s.from('slack').tell('and keep the lockfile').ok]).toEqual([true, AGAIN(s.id), true]);
  expect(await until(() => holder.started.some((p) => p.closing), WAIT_MS)).toBe(true);
  await looked();
  expect(programs()).toEqual([[true, null, [], [], false]]);
  ends.resolve(undefined);
  expect(await until(() => holder.started.length === 2, WAIT_MS)).toBe(true);
  const words = 'use pnpm\n\nand keep the lockfile', gone = [true, null, [], [], true];
  s.from('phone').keys('ls\r');
  await looked();
  expect(programs()).toEqual([gone, [false, words, [], [], false]]);
  answers.resolve(undefined);
  expect(await settled(s, 2)).toBe(true);
  await looked();
  expect([programs(), s.starts()]).toEqual([[gone, [false, words, expect.any(Array), [], false]], [['open', null], ['sandboxed', words]]]);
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

onHost('has its branch on the row before its program starts, and is kept in the sandbox where that cannot be saved', async () => {
  for (const [saves, starts] of [[true, 'open'], [false, 'sandboxed']] as const) {
    holder.started.length = 0;
    const branches: unknown[] = [];
    let kept: Store | undefined;
    holder.asked = () => { const rows = kept?.tasks(); branches.push(rows?.ok === true ? rows.value.at(-1)?.branch : undefined); };
    await withSession((s) => {
      expect(s.starts()).toEqual([[starts, null]]);
      expect(branches).toEqual([saves ? s.h.row(s.id).branch : null]);
      return Promise.resolve();
    }, (store) => {
      kept = store;
      const update = store.updateTask.bind(store);
      if (!saves) vi.spyOn(store, 'updateTask').mockImplementation((id, patch) => (Object.keys(patch).join() === 'branch' ? err(new Error('the disk is full')) : update(id, patch)));
      return {};
    });
  }
});

onHost('says that text it was sent was not delivered where it could not start again, and only then', async () => {
  const LOST = 'the text sent to it was not delivered';
  for (const [send, lost] of [[(s: Session): unknown => s.from('phone').tell('use pnpm'), true], [(s: Session): unknown => s.from('phone').keys('x'), false]] as const) {
    let starts = 0;
    await withSession(async (s) => {
      send(s);
      expect(await until(() => s.h.row(s.id).lastAction.includes('failed to resume'), WAIT_MS)).toBe(true);
      expect([s.h.row(s.id).lastAction.includes('no context'), s.h.row(s.id).lastAction.includes(LOST), s.held]).toEqual([true, lost, []]);
    }, undefined, () => { starts = holder.started.length; if (starts > 0) throw new Error('no context'); return []; });
    expect(starts).toBe(1);
    holder.started.length = 0;
  }
});

onHost('has the text of a start that failed before any program was made on its row once, and still once after the next start', () => {
  let refuses = false;
  return withSession(async (s) => {
    const rowHas = (): void => { for (const said of ['the text sent to it was not delivered: use pnpm', 'use pnpm']) expect(last(s).split(said)).toHaveLength(2); };
    refuses = true;
    s.from('phone').tell('use pnpm');
    expect(await until(() => last(s).includes('failed to resume'), WAIT_MS)).toBe(true);
    rowHas();
    refuses = false;
    expect(s.h.rooms.attach(s.id).ok).toBe(true);
    expect(await settled(s, 2)).toBe(true);
    rowHas();
    expect(s.starts()).toEqual([['open', null], ['sandboxed', null]]);
  }, undefined, () => { if (refuses) throw new Error('no context'); return []; });
});

onHost('starts by itself once what its open program left running is stopped, with all the text it was sent meanwhile, and says what holds it', () => beside(async (s, table) => {
  expect([s.starts(), table.looks()]).toEqual([[['open', null], ['sandboxed', null]], 0]);
  expect([s.from('phone').tell('use pnpm').ok, s.from('phone').keys('ls\r')]).toEqual([true, AGAIN(s.id)]);
  expect(await until(() => s.held.length === 1, WAIT_MS)).toBe(true);
  expect(s.h.row(s.id).lastAction).toMatch(/ps is gone; the work starts once it is gone, and Briefy keeps trying$/u);
  expect(holder.started.map((p) => [p.first, p.keys, p.drafts, p.ended])).toEqual([[null, [], [], true], [null, [], [], true]]);
  expect(s.from('slack').tell('and keep the lockfile').ok).toBe(true);
  table.gone();
  vi.advanceTimersByTime(KILL.leftoverRetryMs);
  // Nothing is left to wait for, so the input after that goes straight to it.
  expect([await settled(s, 3), s.from('phone').keys('ls\r')]).toEqual([true, ok('')]);
  await looked();
  expect(holder.started.slice(2).map((p) => [p.open, p.first, p.keys])).toEqual([[false, 'use pnpm\n\nand keep the lockfile', ['ls\r']]]);
  expect([s.held.length, s.rows.filter((line) => line.includes('not delivered')), s.h.row(s.id).lastAction.startsWith('idle')]).toEqual([1, [], true]);
  expect(s.rows).toContain('words came from your phone, so this starts again: what its session left running without the sandbox is stopped first');
}));

/** A start with text for it, held by what its open program left running. */
const heldWithText = async (s: Session): Promise<void> => {
  s.from('phone').tell('use pnpm');
  expect(await until(() => s.held.length === 1, WAIT_MS)).toBe(true);
};
/** The last its row says: how it ended, where it was closed. */
const last = ({ h, id }: Session): string => { const row = h.row(id); return row.state === 'failed' ? row.summary : row.lastAction; };
const UNREAD = 'the text sent to it may not have been read: use pnpm';
const [NO_PROXY, STOPS] = ['its proxy did not listen', 'the holder is stopping'];
/** Input for a session whose next starts are refused. `late`: the first of them when the test says so, as against at once,
 *  while the session is still made ready. */
const toldAndRefused = async (s: Session, why: readonly string[], { late }: { readonly late: boolean }): Promise<PromiseWithResolvers<undefined>> => {
  holder.refuses.push(...why);
  const answers = Promise.withResolvers<undefined>();
  if (late) holder.held = answers;
  expect(s.from('phone').tell('use pnpm').ok).toBe(true);
  expect(await until(() => holder.started.length === 2, WAIT_MS)).toBe(true);
  return answers;
};
/** That, the late refusal once the session has that start's terminal. */
const refused = async (s: Session, why: readonly string[], { late }: { readonly late: boolean }): Promise<void> => {
  const answers = await toldAndRefused(s, why, { late });
  if (late) expect(await until(() => s.from('phone').keys('').ok, WAIT_MS)).toBe(true);
  holder.held = null;
  answers.resolve(undefined);
};
/** The session came back on its next program, with the text of the one before on its row once. */
const backWithText = async (s: Session, programs: number): Promise<void> => {
  expect(await settled(s, programs)).toBe(true);
  expect(last(s).split(UNREAD)).toHaveLength(2);
};
/** That, on a program that is not given the text again. */
const againWithout = async (s: Session): Promise<void> => {
  await backWithText(s, 3);
  expect(s.starts().slice(1)).toEqual([['sandboxed', 'use pnpm'], ['sandboxed', null]]);
};
const news = (s: Session, said: RoomNews): Promise<unknown> => hearKeeperOn(PROTOCOL)('news', { workerId: `room-${s.id}`, news: said });
/** Its program says it was given a prompt, and then that it is done. */
const took = async (s: Session, prompt: string): Promise<void> => {
  await news(s, { kind: 'asked', prompt });
  await news(s, { kind: 'reading', state: 'idle', line: '' });
};
onHost.each([['as it was made ready', false], ['once it was', true]])('starts again without the text of a start that was refused %s, and has it on its row until the next prompt', (_when, late) => withSession(async (s) => {
  await refused(s, [NO_PROXY], { late });
  await againWithout(s);
  await took(s, 'use pnpm');
  expect(last(s)).not.toContain(UNREAD);
}));

onHost.each([['as it was made ready', false], ['once it was', true]])('is closed where the start after one refused %s is refused too, its row holds the text, and it opens again', (_when, late) => withSession(async (s) => {
  await refused(s, [NO_PROXY, STOPS], { late });
  const line = `closed · failed to resume: ${STOPS} — ${UNREAD} — ^A a tries again`;
  expect(await until(() => last(s) === line, WAIT_MS)).toBe(true);
  await looked();
  expect([holder.started.length, last(s)]).toEqual([3, line]);
  expect(s.h.rooms.attach(s.id).ok).toBe(true);
  await backWithText(s, 4);
}));

onHost('stays closed where its CLI is paused while a start that will be refused waits for its answer', () => withSession(async (s) => {
  const answers = await toldAndRefused(s, [NO_PROXY], { late: true });
  const rested = s.h.rooms.rest(s.id);
  answers.resolve(undefined);
  expect((await rested).ok).toBe(true);
  await looked();
  expect([holder.started.length, last(s).startsWith('closed · its CLI was closed by you')]).toEqual([2, true]);
}));

onHost('starts again without the text of a start whose program had ended as the holder answered, and has it on its row', () => withSession(async (s) => {
  holder.dies.push('its config does not parse');
  await refused(s, [], { late: false });
  await againWithout(s);
}));

onHost('has on its row the text of a start whose program ended right after the holder answered', () => withSession(async (s) => {
  await refused(s, [], { late: true });
  await looked();
  await news(s, { kind: 'exit', code: 1, said: 'it crashed' });
  await backWithText(s, 3);
}));

/** A program started on text from the phone, and has not said that it read it. */
const startedOnText = async (s: Session): Promise<void> => {
  expect(s.from('phone').tell('use pnpm').ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
};
onHost.each([['another text', (s: Session): unknown => s.from('phone').tell('keep the lockfile'), 'keep the lockfile'], ['a switch', (s: Session): unknown => s.from('here').change('m-2'), null]] as const)('has on its row the text of a program that had not said it read it as %s started the next', (_what, next, first) => withSession(async (s) => {
  await startedOnText(s);
  next(s);
  await backWithText(s, 3);
  expect(s.starts().slice(1)).toEqual([['sandboxed', 'use pnpm'], ['sandboxed', first]]);
  // The text of its own start leaves the row as it is; the prompt after that does not.
  if (first !== null) await took(s, first);
  expect(last(s).split(UNREAD)).toHaveLength(2);
  await took(s, 'and now');
  expect(last(s)).not.toContain(UNREAD);
}));

onHost('has on its row the words it was opened with, where that start was refused', () => withSession(async (s) => {
  holder.refuses.push(NO_PROXY);
  const id = await opened(s.h, { first: 'use pnpm', asPerson: asPersonFor('here') });
  expect(holder.started.slice(1).map((p) => p.first)).toEqual(['use pnpm', null]);
  expect(s.h.row(id).lastAction.split(UNREAD)).toHaveLength(2);
}));

onHost('has the text of each of two starts that were refused on its row', () => withSession(async (s) => {
  await refused(s, [NO_PROXY], { late: false });
  expect(await settled(s, 3)).toBe(true);
  holder.refuses.push(NO_PROXY);
  expect(s.from('phone').tell('keep the lockfile').ok).toBe(true);
  expect(s.rows).toContain(`told: keep the lockfile · ${UNREAD}`);
  const both = `${UNREAD} · the text sent to it may not have been read: keep the lockfile`;
  expect(await until(() => last(s) === `closed · failed to resume: ${NO_PROXY} — ${both} — ^A a tries again`, WAIT_MS)).toBe(true);
}));

onHost('has on its row once the text of a program that had not said it read it as its CLI was paused', () => withSession(async (s) => {
  await startedOnText(s);
  expect((await s.h.rooms.rest(s.id)).ok).toBe(true);
  expect(last(s)).toBe(`closed · its CLI was closed by you — ${UNREAD} — ^A a opens it again on its session`);
}));

onHost('has on its row the text of a start that was refused as the daemon stopped', () => withSession(async (s) => {
  const answers = await toldAndRefused(s, [STOPS], { late: true });
  expect(await until(() => s.from('phone').keys('').ok, WAIT_MS)).toBe(true);
  const closing = s.h.close();
  answers.resolve(undefined);
  await closing;
  await looked();
  expect([holder.started.length, last(s)]).toEqual([2, UNREAD]);
}));

onHost('says no end of a start that will be refused where the user closed it meanwhile', () => withSession(async (s) => {
  const answers = await toldAndRefused(s, [NO_PROXY], { late: true }), closing = s.h.rooms.close(s.id, 'by a test');
  answers.resolve(undefined);
  await closing;
  await looked();
  expect([holder.started.length, s.rows.filter((line) => line.includes('failed to resume'))]).toEqual([2, []]);
}));

/** Nothing is looked for, started or said past `line` from here on. */
const rests = async (s: Session, table: { readonly looks: () => number }, line: string): Promise<void> => {
  const looks = table.looks();
  vi.advanceTimersByTime(2 * KILL.leftoverRetryMs);
  await looked();
  expect([table.looks(), holder.started.length, last(s)]).toEqual([looks, 2, line]);
};
const PAUSED = 'closed · its CLI was closed by you — the text sent to it was not delivered: use pnpm — ^A a opens it again on its session';
onHost.each([
  ['closed', (s: Session): Promise<unknown> => s.h.rooms.close(s.id, 'by a test'), 'killed by you: by a test', 0], ['paused', (s: Session): Promise<unknown> => s.h.rooms.rest(s.id), PAUSED, 1],
  ['left by a daemon that stops', (s: Session): Promise<unknown> => s.h.close(), 'the text sent to it was not delivered: use pnpm', 1],
] as const)('is not started, nor what holds it looked at again, once it is %s, and its row says where text was lost', (_how, end, line, lost) => beside(async (s, table) => {
  await heldWithText(s);
  await end(s);
  await looked();
  expect([last(s), s.rows.some((each) => each.includes('not delivered'))]).toEqual([line, lost === 1]);
  table.gone();
  await rests(s, table, line);
}));

onHost.each([['paused', (s: Session): Promise<unknown> => s.h.rooms.rest(s.id), PAUSED], ['closed', (s: Session): Promise<unknown> => s.h.rooms.close(s.id, 'by a test'), 'killed by you: by a test']] as const)('is not held once it is %s while the program before it still ends', (_how, end, line) => beside(async (s, table) => {
  const ends = Promise.withResolvers<undefined>(); holder.ends = ends;
  s.from('phone').tell('use pnpm');
  expect(await until(() => holder.started[1]?.closing === true, WAIT_MS)).toBe(true);
  const ended = end(s);
  ends.resolve(undefined);
  await ended;
  expect(await until(() => last(s) === line, WAIT_MS)).toBe(true);
  // The input asked for one stop of its own, which looks once its program has ended, whatever becomes of the start.
  expect(await until(() => table.looks() > 0, WAIT_MS)).toBe(true);
  await looked();
  await rests(s, table, line);
  // A pause gives the start up as it is asked for, so nothing was held and that look was the only one; a close lets the room go first.
  if (line === PAUSED) expect([s.held, table.looks()]).toEqual([[], 1]);
}));

onHost.each([
  ['told something', (s: Session) => s.from('here').tell('use pnpm'), 'use pnpm'],
  ['told something, then opened', (s: Session) => { s.from('here').tell('use pnpm'); return s.h.rooms.attach(s.id); }, 'use pnpm'],
  ['opened', (s: Session) => s.h.rooms.attach(s.id), null],
] as const)('keeps one program, and a row that is not closed, where it is %s while a pause still closes its CLI', (_how, ask, first) => withSession(async (s) => {
  const ends = Promise.withResolvers<undefined>(); holder.ends = ends;
  const rested = s.h.rooms.rest(s.id);
  expect(await s.from('here').change('m-2')).toEqual(err(`#${s.id} is closing — switch it once it is closed`));
  expect(ask(s).ok).toBe(true);
  ends.resolve(undefined);
  expect((await rested).ok).toBe(true);
  expect(await settled(s, 2)).toBe(true);
  await looked();
  expect([s.starts(), s.rows.filter((line) => line.includes('closed by you'))]).toEqual([[['open', null], ['open', first]], []]);
  expect(holder.started.map((p) => p.ended)).toEqual([true, false]);
}));

const UNMADE = (id: string): Result<never, string> => err(`#${id} was closed by you before the switch was made — open it, then switch it again`);
onHost('makes no switch that waited for a start before it, once both are given up by a pause', () => withSession(async (s) => {
  const ends = Promise.withResolvers<undefined>(); holder.ends = ends;
  expect(s.from('phone').tell('use pnpm').ok).toBe(true);
  const changed = s.from('phone').change('m-2');
  expect(await until(() => holder.started[0]?.closing === true, WAIT_MS)).toBe(true);
  await looked();
  const rested = s.h.rooms.rest(s.id);
  ends.resolve(undefined);
  expect([(await rested).ok, await changed]).toEqual([true, UNMADE(s.id)]);
  await looked();
  expect([s.starts(), last(s)]).toEqual([[['open', null]], PAUSED]);
}));

onHost('makes no switch that waited for a start that is held, once both are given up by a pause', () => beside(async (s, table) => {
  await heldWithText(s);
  const changed = s.from('phone').change('m-2');
  await looked();
  expect([(await s.h.rooms.rest(s.id)).ok, await changed]).toEqual([true, UNMADE(s.id)]);
  await looked();
  table.gone();
  await rests(s, table, PAUSED);
}));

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
  await startedOnText(s);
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

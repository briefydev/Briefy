// What an open session left running is stopped where another sender's words are recorded for its task, and nowhere else.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { ownWork, type Origin } from '../memory/work-origin.js';
import { rawSpawn, tempDir, until } from './fixture.js';
import { onHost, signalPid } from './jail-fixture.js';
import { sessionMark, sessionTable, THIS_MACHINE, type Held, type Sweeper } from './owned.js';
import { gone, markedProgram } from './session-fixture.js';
import { leftBy, leftOf, leftPushes, type LeftRunning } from './session-left.js';
import { hearKeeperOn, hearLeft, registerKeeper } from './keeper-callbacks.js';
import { PROTOCOL } from './keeper-place.js';
import { MOVED_CALL } from '../core/words.js';

afterEach(() => { vi.useRealTimers(); });

const WAIT_MS = 15_000;

/** A process detached from a program of its own that has ended, as a session's is once its program and holder are gone. It
 *  runs `code`, and is answered once that has said it is ready. */
const detached = async (mark: string | null, code = ''): Promise<number> => {
  const runs = `${code}; setInterval(() => {}, 1000); process.stdout.write('ready');`;
  const script = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(runs)}], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.once('data', () => { process.stdout.write(String(c.pid), () => process.exit()); });`;
  const starter = markedProgram(mark, script);
  let said = '';
  starter.stdout.on('data', (bytes: Buffer) => { said += bytes.toString(); });
  await new Promise((resolve) => { starter.once('close', resolve); });
  return Number(said);
};

const typed: Origin = { kind: 'typed', ref: 't1', facts: { ranAsPerson: true } };
/** `ids` as tasks of the user's own, each with a session that was asked for open, on machine `m`; and what their pool was told and
 *  asked to close. */
const ownTasks = (ids: readonly string[], m: Sweeper): { readonly own: ReturnType<typeof ownWork>; readonly pool: LeftRunning; readonly told: string[]; readonly closed: string[] } => {
  const told: string[] = [], closed: string[] = [], others = new Set<string>();
  const pool: LeftRunning = {
    restsOn: (id, on) => own.restsOn(id, on), shared: (id) => own.shared(id), sessions: opensOf(new Set(ids)),
    closed: (id) => { closed.push(id); return Promise.resolve(); }, say: (id, detail) => { told.push(`${id} ${detail}`); },
  };
  const own: ReturnType<typeof ownWork> = ownWork({
    row: (id) => (ids.includes(id) ? { origin: { ...typed, facts: { ranAsPerson: true, others: others.has(id) } }, goalId: null } : undefined), tasks: () => [],
    keep: (id) => { others.add(id); return true; }, coming: () => true, refused: () => undefined, say: () => undefined, terminal: () => undefined, filedFor: () => [], ran: () => true,
    moves: { input: () => [], left: leftBy(new Set([pool]), m) },
  });
  return { own, pool, told, closed };
};
const opensOf = (open: Set<string>): NonNullable<LeftRunning['sessions']> => ({
  sessionOpens: (id) => { open.add(id); return ok(undefined); }, sessionEnded: (id) => { open.delete(id); return ok(undefined); }, sessionsOpened: () => ok(new Set(open)),
});
/** This machine, where the time to save lasts until the test says it is `over`, and a kill is waited for. */
const machine = (): { readonly m: Sweeper; over: boolean } => {
  let killed = false;
  const at = { over: false, m: { ...THIS_MACHINE, table: sessionTable, graceMs: Infinity, lives: (pid: number) => (killed ? !gone(pid) : !at.over), kill: (pid: number, signal: NodeJS.Signals) => { killed ||= signal === 'SIGKILL'; THIS_MACHINE.kill(pid, signal); } } };
  return at;
};

onHost('is stopped whichever program started it, and named on the row, and nothing of another task or home is', async () => {
  const [one, two, eight, another, elsewhere, unmarked] = await Promise.all([detached(sessionMark('room-5')), detached(sessionMark('room-5')), detached(sessionMark('room-8')), detached(sessionMark('room-6')), detached('room-5 /another/home'), detached(null)]);
  const at = machine(), kept = [another, elsewhere, unmarked], { own, told, closed } = ownTasks(['5', '6', '8'], at.m);
  at.over = true;
  try {
    expect(own.heard('phone')('5', () => err('its card has closed')).ok).toBe(false);
    // A stop begun for the refused words would be under way before this one.
    expect(own.heard('phone')('8', () => ok('told'))).toEqual(ok('told'));
    expect(await until(() => told.length > 0, WAIT_MS)).toBe(true);
    expect([closed, gone(eight), [one, two, ...kept].filter(gone)]).toEqual([['8'], true, []]);
    expect(own.heard('phone')('5', () => ok('told'))).toEqual(ok('told'));
    expect(await until(() => told.length > 1, WAIT_MS)).toBe(true);
    expect(told[1]).toMatch(/^5 stopped 2 processes its session had left running with no sandbox: \S+$/u);
    expect([[one, two].filter(gone).length, kept.filter(gone)]).toEqual([2, []]);
  } finally { for (const pid of [one, two, eight, ...kept]) if (!gone(pid)) signalPid(pid, 'SIGKILL'); }
}, 60_000);

onHost('is asked once and given time to save, and is killed only where it runs on after that', async () => {
  const dir = await tempDir(), saved = join(dir, 'saved'), asked = join(dir, 'asked'), go = join(dir, 'go'), mark = sessionMark('room-5'), at = machine();
  // A second ask would end this one before it has saved.
  const saves = `const fs = require('node:fs'); let asks = 0; process.on('SIGTERM', () => { asks += 1; if (asks > 1) process.exit(1); fs.writeFileSync(${JSON.stringify(asked)}, ''); setInterval(() => { if (!fs.existsSync(${JSON.stringify(go)})) return; fs.writeFileSync(${JSON.stringify(saved)}, 'work'); process.exit(); }, 20); })`;
  const [saving, deaf] = await Promise.all([detached(mark, saves), detached(mark, "process.on('SIGTERM', () => {})")]), { own, told } = ownTasks(['5'], at.m);
  try {
    own.heard('phone')('5', () => ok('told'));
    expect(await until(() => existsSync(asked), WAIT_MS)).toBe(true);
    writeFileSync(go, '');
    expect(await until(() => gone(saving), WAIT_MS)).toBe(true);
    expect([readFileSync(saved, 'utf8'), gone(deaf), told]).toEqual(['work', false, []]);
    at.over = true;
    expect(await until(() => told.length > 0, WAIT_MS)).toBe(true);
    expect([gone(deaf), told]).toEqual([true, [expect.stringContaining('5 stopped 2 processes')]]);
  } finally { for (const pid of [saving, deaf]) if (!gone(pid)) signalPid(pid, 'SIGKILL'); }
}, 60_000);

const row = (pid: number, mark: string | null, name = 'node'): Held => ({ pid, ppid: 1, kb: 1, start: 100, mark, name });
const mine = row(1, sessionMark('room-5'));
type Rig = { readonly pool: LeftRunning; readonly m: Sweeper; readonly shared: Set<string>; readonly opened: Set<string>; readonly told: string[]; readonly closed: string[]; readonly sent: number[]; readonly read: () => number; readonly close: PromiseWithResolvers<undefined> };
/** A pool that holds tasks 5 and 6, each with a session that was asked for open, on a machine that runs `runs` until they are
 *  signalled and whose first `fails` looks fail. */
const rig = (runs: readonly Held[], fails = 0): Rig => {
  const told: string[] = [], closed: string[] = [], sent: number[] = [], shared = new Set(['g1', '5', '6']), opened = new Set(['5', '6']), close = Promise.withResolvers<undefined>();
  let at = 0;
  return {
    told, sent, shared, opened, closed, close, read: () => at,
    m: { table: () => Promise.resolve(at++ < fails ? err('ps is gone') : ok(runs.filter(({ pid }) => !sent.includes(pid)))), kill: (pid) => { sent.push(pid); }, graceMs: 0, self: 9 },
    pool: { restsOn: (id, on) => ['5', '6'].includes(id) && (on === id || on === 'g1'), shared: (id) => shared.has(id), sessions: opensOf(opened), closed: (id) => { closed.push(id); return close.promise; }, say: (id, detail) => { told.push(`${id} ${detail}`); } },
  };
};
/** What a stop waits after its signal, on the test's clock. */
const GRACE = 10;
const LEFT = 'its session had left running with no sandbox', FAILED = 'what a session with no sandbox left running could not be stopped: ps is gone; the work starts once it is gone', TRYING = `${FAILED}, and Briefy keeps trying`;

it('is looked for once for a piece of work, and again after a look that failed, which its row says', async () => {
  const h = rig([mine, row(2, sessionMark('room-7')), row(3, null), row(9, sessionMark('room-5'))], 1), left = leftBy(new Set([h.pool]), h.m);
  h.close.resolve(undefined);
  left('5');
  expect(await until(() => h.told.length === 1, WAIT_MS)).toBe(true);
  expect(h.told).toEqual([`5 ${FAILED}`]);
  await until(() => { left('5'); return h.told.length === 2; }, WAIT_MS);
  expect([h.told[1], h.sent]).toEqual([`5 stopped 1 process ${LEFT}: node`, [1]]);
  const reads = h.read();
  left('5');
  expect(await leftOf(h.pool, h.m).before('5')).toEqual(ok(undefined));
  expect(h.read()).toBe(reads);
});

it('is stopped in a goal that another’s task joined, once what the move closes has ended, and not in one that is still the user’s', async () => {
  const h = rig([mine, row(2, sessionMark('room-6'))]), left = leftBy(new Set([h.pool]), h.m);
  h.shared.clear();
  left('g1');
  expect(h.closed).toEqual([]);
  for (const id of ['g1', '5', '6']) h.shared.add(id);
  left('g1');
  expect(await until(() => h.closed.length === 2, WAIT_MS)).toBe(true);
  expect([h.read(), h.sent]).toEqual([0, []]);
  h.close.resolve(undefined);
  expect(await until(() => h.told.length === 2, WAIT_MS)).toBe(true);
  expect([...h.sent].sort()).toEqual([1, 2]);
});

it('is stopped before its session starts in the sandbox, and as the daemon starts, for a task another sender wrote to', async () => {
  const h = rig([mine, row(2, sessionMark('room-6'))]), left = leftOf(h.pool, h.m);
  h.close.resolve(undefined);
  h.shared.clear();
  expect([await left.before('5'), await left.before('7'), h.read()]).toEqual([ok(undefined), ok(undefined), 0]);
  for (const id of ['5', '6', '7']) h.shared.add(id);
  expect([await left.before('5'), h.sent]).toEqual([ok(undefined), [1]]);
  left.all();
  expect(await until(() => h.told.length === 2, WAIT_MS)).toBe(true);
  expect(h.sent).toEqual([1, 2]);
});

it('keeps a session from starting in the sandbox beside what could not be stopped, and no session of a task that never ran without one', async () => {
  const h = rig([mine], Infinity), left = leftOf(h.pool, h.m);
  h.close.resolve(undefined);
  h.opened.delete('6');
  expect([await left.before('6'), h.read(), h.closed]).toEqual([ok(undefined), 0, []]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const starts = left.before('5'), before = h.read();
  await vi.advanceTimersByTimeAsync(3 * KILL.leftoverRetryMs);
  expect([h.read() - before, h.told, h.sent]).toEqual([4, [`5 ${TRYING}`], []]);
  left.letBe('5');
  expect([(await starts).ok, vi.getTimerCount()]).toEqual([false, 0]);
});

it.each([['closed by the user', 'the session stays closed until you open it', '; the session stays closed until you open it'], ['ended for good', undefined, '']] as const)('says what is so of a session %s where a stop fails and no start waits for it', async (_how, after, said) => {
  const h = rig([mine], Infinity), left = leftOf(h.pool, h.m), stops = leftBy(new Set([h.pool]), h.m);
  const starts = left.start('5', () => left.before('5'));
  stops('5');
  left.letBe('5', after);
  h.close.resolve(undefined);
  expect((await starts).ok).toBe(false);
  expect(await until(() => h.told.length === 1, WAIT_MS)).toBe(true);
  expect(h.told).toEqual([`5 what a session with no sandbox left running could not be stopped: ps is gone${said}`]);
  // Its next start waits for the same again, and the row says so.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const again = left.before('5');
  await vi.advanceTimersByTimeAsync(0);
  expect(h.told[1]).toBe(`5 ${TRYING}`);
  left.letBe('5');
  expect((await again).ok).toBe(false);
});

it('starts by itself once what held it is stopped, tried for at each interval and said once', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const h = rig([mine], 2), held: string[] = [], starts = leftOf(h.pool, h.m, (id, line) => { held.push(`${id} ${line}`); }).before('5');
  h.close.resolve(undefined);
  await vi.advanceTimersByTimeAsync(KILL.leftoverRetryMs - 1);
  expect([h.read(), held]).toEqual([1, [`5 ${TRYING}`]]);
  await vi.advanceTimersByTimeAsync(1);
  expect([h.read(), h.sent]).toEqual([2, []]);
  await vi.advanceTimersByTimeAsync(KILL.leftoverRetryMs + GRACE);
  expect([await starts, h.sent, held.length, vi.getTimerCount()]).toEqual([ok(undefined), [1], 1, 0]);
  expect(h.told).toEqual([`5 stopped 1 process ${LEFT}: node`]);
});

it.each([['its own', '5'], ['every', undefined]] as const)('tries no more once %s start is given up, and holds none after the last', async (_whose, given) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const h = rig([mine], Infinity), left = leftOf(h.pool, h.m);
  h.close.resolve(undefined);
  const starts = left.start('5', async () => [await left.before('5'), await left.before('5')]);
  await vi.advanceTimersByTimeAsync(0);
  const reads = h.read();
  left.letBe('6');
  await vi.advanceTimersByTimeAsync(KILL.leftoverRetryMs);
  expect(h.read()).toBe(reads + 1);
  left.letBe(given);
  // Neither look of that start goes on, the one it had not come to included.
  expect((await starts).map((each) => each.ok)).toEqual([false, false]);
  await vi.advanceTimersByTimeAsync(2 * KILL.leftoverRetryMs);
  expect([h.read(), vi.getTimerCount()]).toEqual([reads + 1, 0]);
  if (given === undefined) expect((await left.before('5')).ok).toBe(false);
});

it('is not looked for while another sender’s words are only on their way', async () => {
  let reads = 0;
  const m: Sweeper = { table: () => { reads += 1; return Promise.resolve(ok([])); }, kill: () => undefined, graceMs: 0, self: 9 }, { own, pool, told, closed } = ownTasks(['5'], m), taken = Promise.withResolvers<Result<string, string>>();
  const passed = own.heard('phone')('5', () => taken.promise);
  expect([own.traced('5'), await leftOf(pool, m).before('5'), reads, closed]).toEqual([false, ok(undefined), 0, []]);
  taken.resolve(ok('told'));
  await passed;
  expect(await until(() => reads > 0, WAIT_MS)).toBe(true);
  expect([closed, told]).toEqual([['5'], []]);
});

it('has the program that is still open closed as the daemon starts, though nothing could be looked for', async () => {
  const h = rig([mine], Infinity);
  h.close.resolve(undefined);
  h.shared.delete('6');
  leftOf(h.pool, h.m).all();
  expect(await until(() => h.told.length === 1, WAIT_MS)).toBe(true);
  expect([h.closed, h.told]).toEqual([['5'], [`5 ${FAILED}`]]);
});

it('names a few of the programs it stopped', async () => {
  const mark = sessionMark('room-5'), names = ['node', 'vim', 'tmux', 'node', 'make', 'bun', 'cargo', 'go'], h = rig(names.map((name, at) => row(20 + at, mark, `${name} --key=value`)));
  h.close.resolve(undefined);
  await leftOf(h.pool, h.m).before('5');
  expect(h.told).toEqual([`5 stopped 8 processes ${LEFT}: node, vim, tmux, make, bun and 2 more`]);
});

it('is looked for by its mark where the record of sessions cannot be read, and a task that never had one starts', async () => {
  const h = rig([mine]), left = leftOf({ ...h.pool, sessions: { ...opensOf(h.opened), sessionsOpened: () => err(new Error('the disk is full')) } }, h.m);
  h.close.resolve(undefined);
  expect([await left.before('6'), h.sent, h.told]).toEqual([ok(undefined), [], []]);
  expect([await left.before('5'), h.sent, h.told]).toEqual([ok(undefined), [1], [`5 stopped 1 process ${LEFT}: node`]]);
});

it('waits where the program that is still open could not be closed, and is tried again', async () => {
  const h = rig([mine]), closes = [() => Promise.reject(new Error('no answer')), () => Promise.resolve()], left = leftOf({ ...h.pool, closed: () => closes.shift()?.() ?? Promise.resolve() }, h.m);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const starts = left.before('5');
  await vi.advanceTimersByTimeAsync(0);
  expect([h.read(), h.told]).toEqual([0, [`5 ${TRYING.replace('ps is gone', 'no answer')}`]]);
  await vi.advanceTimersByTimeAsync(KILL.leftoverRetryMs + GRACE);
  expect([await starts, h.sent]).toEqual([ok(undefined), [1]]);
});

it('lets a session be asked for with no sandbox only once that is recorded', () => {
  const h = rig([]), sessions = opensOf(h.opened);
  h.opened.clear();
  expect([leftOf(h.pool, h.m).asks('5'), [...h.opened], leftOf(h.pool, h.m).asks(null)]).toEqual([true, ['5'], false]);
  expect(leftOf({ ...h.pool, sessions: undefined }, h.m).asks('5')).toBe(false);
  expect(h.told).toEqual([]);
  expect(leftOf({ ...h.pool, sessions: { ...sessions, sessionOpens: () => err(new Error('the disk is full')) } }, h.m).asks('5')).toBe(false);
  expect(h.told).toEqual(['5 this session is in the sandbox: that it was asked for without one could not be recorded']);
});

const PUSH = { at: '/repo', remote: 'origin', url: 'https://host.test/a.git', refs: ['refs/heads/a 1 refs/heads/a 0'], whole: true, exact: 'its digest', allowed: null };
it('has its pushes asked about under its task, and refused once that is no longer the user’s own or where no pool knows it', async () => {
  const { pool, shared } = rig([]), asked: string[] = [], late = Promise.withResolvers<null>();
  shared.clear();
  const unheard = hearLeft(leftPushes(pool, (taskId) => () => { asked.push(taskId); return asked.length > 1 ? late.promise : Promise.resolve(null); }));
  const push = (workerId: string): Promise<Result<unknown, string>> => hearKeeperOn(PROTOCOL)('push', { workerId, push: PUSH });
  try {
    expect(await push('room-5')).toEqual(ok(null));
    // A yes that comes once the task has moved lets nothing go.
    const waiting = push('room-5');
    shared.add('5');
    late.resolve(null);
    expect([await waiting, await push('room-5')]).toEqual([ok(MOVED_CALL), ok(MOVED_CALL)]);
    expect((await push('room-7')).ok).toBe(false);
    expect(asked).toEqual(['5', '5']);
    // The task's room may run again, in the sandbox, where none of its own pushes ask.
    shared.clear();
    const kept = registerKeeper({ ...rawSpawn({ cwd: '/repo', onPermission: () => Promise.resolve('deny') }), workerId: 'room-5' }, { session: 's', resume: false, cli: { file: '', version: '', note: '' }, token: null, told: () => undefined });
    try { expect([await push('room-5'), asked.length]).toEqual([ok(null), 3]); } finally { kept.unregister(); }
  } finally { unheard(); }
  expect((await push('room-5')).ok).toBe(false);
});

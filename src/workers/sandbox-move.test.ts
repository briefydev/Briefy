import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { holdSettings } from '../core/setting.js';
import { toolHome } from '../core/paths.js';
import { MOVED_CALL } from '../core/words.js';
import { capabilityNamed } from '../evals/kit.js';
import { openPool } from '../harness/rooms-fixture.js';
import type { Origin } from '../memory/work-origin.js';
import type { Decision, SpawnOptions } from './adapter.js';
import type { Leased, PoolOptions } from './pool.js';
import { NO_RULES, until } from './fixture.js';
import { reachFor } from './pool-shared.js';
import { jailFor, unjailed } from './jail.js';
import * as owned from './owned.js';
import { hasLeft, joinedBy, moveAll, moverOf, sessionsOn, startOf, unlessLeft, type Mover } from './sandbox-move.js';
import { launchWith, terminalWith } from './terminal-env-fixture.js';

afterEach(() => { holdSettings({}); });

const LOOK = { tool: 'Bash', input: { command: 'ls' }, what: 'run: ls', blastRadius: 'the worktree', reversible: true };

it('leaves up the card of a worker that gave its process back to wait for the answer, and starts nothing else for it', async () => {
  const start = startOf({ open: true, backend: 'seatbelt' }), answer = Promise.withResolvers<Decision>(), signals: (AbortSignal | undefined)[] = [], closed: string[] = [];
  const { onPermission } = start.ask({ onPermission: (_req, signal) => { signals.push(signal); return answer.promise; }, onAsk: () => Promise.resolve('') });
  const lease: Leased = {
    ...start.leaves, open: true, worktree: { path: '/r', repo: '/r', branch: 'feat/x', base: '' }, jail: unjailed(), taskId: '1', adapter: 'codex', mode: 'implement', model: null, warm: false, port: 0,
    worker: { id: 'w', capability: capabilityNamed('codex', 'plan'), interrupt: () => Promise.resolve(), close: () => Promise.resolve(), async *send() { /* never sent to */ } },
  };
  const waiting = onPermission(LOOK);
  moverOf({ repo: '/r', active: new Set([lease]), ending: new Set(), traced: () => false, shared: () => true, sessions: undefined, ends: () => Promise.resolve(), restsOn: () => true, parked: () => true, close: (l) => { closed.push(l.worker.id); }, closed: () => Promise.resolve(), bus: createBus() }).open();
  expect([signals[0]?.aborted, closed, start.forbid(() => null)('Bash', {})]).toEqual([false, [], MOVED_CALL]);
  answer.resolve('allow');
  expect(await waiting).toBe('allow');
});

it('names the tool home to a check by the check’s own sandbox, not by its worker’s', () => {
  const start = startOf({ open: true, backend: 'seatbelt' }), checks = start.jail((backend) => jailFor({ backend, worktree: '/w', writable: [], net: 'none', home: '/w', denied: [], guarded: [], vendor: [], scratch: '/scratch' }), { terminal: undefined, asYou: launchWith() }).forChecks();
  const named = (): readonly string[] => checks.wrap('/bin/true', []).args.filter((arg) => /^(?:GOPATH|XDG_CACHE_HOME)=/u.test(arg));
  expect(named()).toEqual([]);
  start.leaves.leaves?.abort();
  expect(named()).toEqual([`GOPATH=${join(toolHome(), 'go')}`, 'XDG_CACHE_HOME=/scratch/cache']);
});

it('changes nothing of a sandboxed start', () => {
  const start = startOf({ open: false, backend: 'seatbelt' }), channels: Pick<SpawnOptions, 'onPermission' | 'onAsk'> = { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }, forbid = (): null => null, jail = unjailed();
  expect([start.run, start.leaves, start.ask(channels) === channels, start.gate(channels) === channels, start.forbid(forbid) === forbid, start.jail(() => jail, {}) === jail]).toEqual([{}, {}, true, true, true, true]);
});

it('offers a run outside the sandbox where the work is known to run in one: for a session, by what its holder answered', async () => {
  const ran: string[] = [], outside = (command: string): Promise<Result<string, string>> => { ran.push(command); return Promise.resolve(ok('ran')); };
  const session = { environment: undefined, records: () => true, ran: () => undefined, joins: false, again: () => undefined, confirm: () => undefined, answered: () => undefined };
  const reach = ({ boxed }: Pick<ReturnType<typeof startOf>, 'boxed'>) => reachFor({ boxed }, { outside, toolBridge: { register: () => { throw new Error('no tools are asked for here'); } }, browser: { session: () => Promise.resolve(null), goals: () => null, device: () => null, gate: () => null } });
  const offered = (start: ReturnType<typeof startOf>): boolean => reach(start).browser?.outside !== undefined;
  expect([offered(startOf({ open: false, backend: 'seatbelt' })), offered(startOf({ open: true, backend: 'seatbelt' }))]).toEqual([true, false]);
  for (const [open, given] of [[true, false], [false, true]] as const) {
    // The same session is asked before its holder has answered and after.
    const start = startOf({ open: true, backend: 'seatbelt', session }), { browser } = reach(start);
    expect(browser?.outside).toBeUndefined();
    start.session.open?.runs?.(open);
    expect(browser?.outside !== undefined).toBe(given);
    await browser?.outside?.('swift build');
  }
  expect(ran).toEqual(['swift build']);
});

type Mine = Pick<Parameters<typeof moverOf>[0], 'sessions' | 'restsOn'> & { readonly open: boolean };
/** A session, asked for open unless it is said not to be, and the pool's own move over it. */
const session = ({ open, sessions, restsOn }: Mine = { open: true, sessions: undefined, restsOn: () => true }): { readonly start: ReturnType<typeof startOf>; readonly lease: Leased; readonly mover: Mover; readonly did: string[] } => {
  const did: string[] = [], bus = createBus();
  const start = startOf({ open, backend: 'seatbelt', session: sessionsOn({ terminalOf: undefined, asks: () => true, mover: () => mover, answering: () => undefined })({ spawn: { told: ({ kind }) => { did.push(kind); return undefined; } } }, '1', { branch: 'feat/x', joins: false }) });
  const lease: Leased = {
    ...start.leaves, worktree: { path: '/r', repo: '/r', branch: 'feat/x', base: '' }, taskId: '1', adapter: 'claude-code', mode: 'implement', model: null, warm: false, port: 0,
    jail: start.jail((backend) => ({ ...unjailed(), backend, forChecks: () => ({ ...unjailed(), backend, wrap: () => ({ file: backend, args: [] }) }) }), {}),
    worker: { id: 'room-1', capability: capabilityNamed('claude-code', 'plan'), interrupt: () => Promise.resolve(), close: () => Promise.resolve(), async *send() { /* never sent to */ } },
  };
  bus.subscribe((e) => { if (e.type === 'task.alert') did.push(e.detail); });
  const mover = moverOf({ repo: '/r', active: new Set([lease]), ending: new Set(), traced: () => false, shared: () => true, sessions, ends: () => Promise.resolve(), restsOn, parked: () => false, close: () => { did.push('closed'); }, closed: () => Promise.resolve(), bus });
  return { start, lease, mover, did };
};

it('starts a session again that its holder says is open, where its work is no longer known to be the user’s, and runs its checks in the sandbox from then on', () => {
  holdSettings({ '': { ownWork: 'open' } });
  const { start, lease, did } = session(), checks = lease.jail.forChecks(), runsIn = (): string => checks.wrap('ls', []).file;
  // It counts as sandboxed until its holder has said how it runs, and is sent the sandbox it has otherwise.
  expect([start.run, lease.jail.backend, runsIn(), did]).toEqual([{}, 'seatbelt', 'seatbelt', []]);
  start.session.open?.runs?.(true);
  expect(did).toEqual(['move', 'this work could not be confirmed as yours, so it goes on in the sandbox']);
  expect([hasLeft(lease), runsIn()]).toEqual([true, 'seatbelt']);
});

it('starts a session again once the user sets the sandbox, with that as the reason', () => {
  holdSettings({ '': { ownWork: 'sandbox' } });
  const { start, lease, mover, did } = session();
  // Whether its holder has answered yet or not.
  moveAll(new Set([mover])).open('', () => '');
  start.session.open?.runs?.(true);
  expect([hasLeft(lease), did]).toEqual([true, ['move', 'your tasks now run in the sandbox (/settings own-work), so this goes on there']]);
});

it.each([
  { which: 'as it runs', opened: { terminal: terminalWith(), asYou: launchWith() }, open: 'off' },
  { which: 'as it runs where its terminal is not known', opened: { terminal: undefined, asYou: launchWith() }, open: 'off' },
  { which: 'in the sandbox where nothing asks at a push of theirs', opened: { terminal: terminalWith() }, open: 'seatbelt' },
])('runs the checks of a session that is open $which, and in the sandbox once it leaves', ({ opened, open: backend }) => {
  const kept = backend === 'off' ? opened : undefined, open = startOf({ open: true, backend: 'seatbelt', session: { environment: undefined, records: () => true, ran: () => undefined, joins: false, again: () => undefined, confirm: () => undefined, answered: () => undefined } });
  const checks = open.jail((backend) => ({ ...unjailed(), forChecks: () => ({ ...unjailed(), backend }) }), opened).forChecks(), stands = (): readonly unknown[] => [checks.backend, checks.opened, checks.wrap('ls', []).opened];
  expect(stands()).toEqual(['seatbelt', undefined, undefined]);
  open.session.open?.runs?.(true);
  expect(stands()).toEqual([backend, kept, kept]);
  open.leaves.leaves?.abort();
  expect(stands()).toEqual(['seatbelt', undefined, undefined]);
});

it('keeps how a session runs as its holder says it, open where it was asked for nowhere, and sandboxed at once where that it is asked for could not be recorded', () => {
  const ran: string[] = [], asked = ({ records }: { readonly records: boolean }): ReturnType<typeof startOf> => startOf({ open: true, backend: 'seatbelt', session: { environment: undefined, records: () => records, ran: (as) => { ran.push(as); }, joins: true, again: () => undefined, confirm: () => undefined, answered: () => undefined } });
  const { open } = asked({ records: true }).session;
  expect([ran, open?.joins]).toEqual([[], true]);
  open?.runs?.(true);
  open?.runs?.(false);
  open?.unsent?.();
  expect(ran).toEqual(['open', 'sandboxed', 'open']);
  expect([asked({ records: false }).session.open, ran.at(-1)]).toEqual([undefined, 'sandboxed']);
});

it('leaves alone a session its holder kept in the sandbox', () => {
  const { start, lease, mover, did } = session();
  start.session.open?.runs?.(false);
  expect([mover.open(), hasLeft(lease), did]).toEqual([[], false, []]);
});

/** The record of the sessions asked for with no sandbox, as `read` answers it. */
const recorded = (read: ReturnType<NonNullable<PoolOptions['sessions']>['sessionsOpened']>): NonNullable<PoolOptions['sessions']> => ({ sessionOpens: () => ok(undefined), sessionEnded: () => ok(undefined), sessionsOpened: () => read });

it.each([
  ['its own task, which had an open session', ok(new Set(['1'])), '1', true], ['work its task rests on', ok(new Set(['1'])), 'g1', true], ['its own task, where the record cannot be read', err(new Error('the disk is full')), '1', true],
  ['its own task, which had none', ok(new Set<string>()), '1', false], ['work its task does not rest on', ok(new Set(['1'])), '2', false],
] as const)('starts a sandboxed session again for input to %s, and never without input', (_what, read, on, again) => {
  const { lease, mover, did } = session({ open: false, sessions: recorded(read), restsOn: (_id, other) => ['1', 'g1'].includes(other) }), moves = moveAll(new Set([mover]));
  expect([moves.open(on, () => 'moved'), hasLeft(lease), did]).toEqual([[], false, []]);
  expect([moves.input(on, (id, how) => `${id} ${how}`), hasLeft(lease), did]).toEqual(again ? [['1'], true, ['move', '1 again']] : [[], false, []]);
  // Once is enough: a program that left takes no more input.
  expect(moves.input(on, () => 'moved')).toEqual([]);
});

it('starts a worker of a task that had an open session again for input from another sender, once what that left running is stopped', async () => {
  const table = vi.spyOn(owned, 'sessionTable').mockResolvedValue(err('ps is gone')), movers = new Set<Mover>(), held: string[] = [];
  let sent = false;
  const p = await openPool({ movers, traced: () => false, shared: () => sent, restsOn: (id, on) => id === on, held: (id) => { held.push(id); }, sessions: recorded(ok(new Set(['1']))) });
  try {
    const [lease, other] = [await p.start('1'), await p.start('2')];
    expect([lease.open, moveAll(movers).open('1', () => 'moved'), moveAll(movers).input('1', () => 'moved')]).toEqual([undefined, [], ['1']]);
    expect([hasLeft(lease), hasLeft(other), table.mock.calls.length]).toEqual([true, false, 0]);
    sent = true;
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
    const next = p.pool.rotate(lease, null);
    expect(await until(() => held.length === 1, 10_000)).toBe(true);
    expect([p.spawned.length, table.mock.calls.length, p.closed]).toEqual([2, 1, [lease.worker.id]]);
    table.mockResolvedValue(ok([]));
    vi.advanceTimersByTime(KILL.leftoverRetryMs);
    expect([(await next).ok, p.spawned.length]).toEqual([true, 3]);
  } finally { vi.useRealTimers(); table.mockRestore(); await p.pool.close(); }
});

it('starts nothing, and looks for nothing, for a task given up while the worker before still ends', async () => {
  const table = vi.spyOn(owned, 'sessionTable').mockResolvedValue(err('ps is gone')), held: string[] = [], opened = new Set<string>();
  const p = await openPool({ traced: () => false, shared: () => true, restsOn: (id, on) => id === on, held: (id) => { held.push(id); }, sessions: recorded(ok(opened)) });
  try {
    const lease = await p.start('1'), next = p.pool.rotate(lease, null);
    opened.add('1');
    p.pool.left.letBe('1');
    expect([(await next).ok, held, p.spawned.length, table.mock.calls.length]).toEqual([false, [], 1, 0]);
  } finally { table.mockRestore(); await p.pool.close(); }
});

it('stops waiting on work of a worker that leaves', async () => {
  const { leaves } = startOf({ open: true, backend: 'seatbelt' }), waited = unlessLeft(leaves, () => new Promise(() => undefined));
  leaves.leaves?.abort();
  await expect(waited).resolves.toBeUndefined();
});

it('refuses a worker that left the answer kept for it from before it parked', async () => {
  const answer = Promise.withResolvers<Decision>(), parked: string[] = [], bus = createBus();
  bus.subscribe((e) => { if (e.type === 'worker.parked') parked.push(e.workerId); });
  const p = await openPool({ bus, parkAfterMs: 1, onPermission: () => answer.promise });
  try {
    const lease = await p.start('1');
    void p.spawned[0]?.onPermission(LOOK);
    expect(await until(() => parked.length === 1, 10_000)).toBe(true);
    answer.resolve('allow');
    const back = await p.pool.parked(lease)?.resume();
    expect(back?.ok === true && back.value.lease.open).toBe(true);
    p.own.clear();
    expect(p.move()).toEqual(['1']);
    expect(await p.spawned[1]?.onPermission(LOOK)).toEqual({ refused: MOVED_CALL });
  } finally { await p.pool.close(); }
});

/** Two repositories' pools under one move, and each row it tells. */
const twoPools = async (bus: ReturnType<typeof createBus>) => {
  const movers = new Set<Mover>(), shown: string[] = [];
  bus.subscribe((e) => { if (e.type === 'task.alert') shown.push(`${e.taskId} ${e.detail}`); });
  const first = await openPool({ movers, bus }), second = await openPool({ movers, bus });
  return { first, second, shown, close: async () => { await first.pool.close(); await second.pool.close(); } };
};

it('writes a spare’s checkout the rules of the task that claims it, and one made for a task that task’s', async () => {
  for (const spares of [1, 0]) {
    const p = await openPool({ size: () => spares, rules: (taskId) => ({ ...NO_RULES, rules: `- told ${taskId ?? 'a spare'}` }) });
    try {
      if (spares > 0) { await p.pool.warm(); expect(p.pool.spares('codex')).toBe(1); }
      const lease = await p.start('7'), written = await readFile(join(lease.worktree.path, 'AGENTS.md'), 'utf8');
      expect([lease.open, written.includes('- told 7'), written.includes('a spare')]).toEqual([true, true, false]);
    } finally { await p.pool.close(); }
  }
});

it('says of a task that joined a goal whether it is somebody else’s, or the user’s own filed where their work ran in the sandbox', () => {
  const said = (origin: Origin): string => joinedBy('g1', { id: '3', origin })();
  expect(said({ kind: 'issue', ref: '5' })).toBe('#3 joined g1 and is not yours alone, so this goes on in the sandbox too');
  expect(said({ kind: 'typed', ref: 't2', facts: { ranAsPerson: true } })).toBe('#3 joined g1 and was filed while your own work ran in the sandbox, so this goes on in the sandbox too');
});

it('closes every open worker of every pool though a row cannot be saved, and shows that row all the same', async () => {
  let seq = 0;
  const bus = createBus((e) => {
    if (e.type === 'task.alert' && e.taskId === '1') throw new Error('the disk is full');
    return (seq += 1);
  });
  const { first, second, shown, close } = await twoPools(bus);
  try {
    const leases = [await first.start('1'), await first.start('2'), await second.start('3')], closed = (): readonly string[] => [...first.closed, ...second.closed];
    shown.length = 0;
    first.own.clear();
    second.own.clear();
    expect(first.move()).toEqual(['1', '2', '3']);
    expect([leases.map(hasLeft), shown]).toEqual([[true, true, true], ['1 #1 moved', '2 #2 moved', '3 #3 moved']]);
    // A close reads the process table before it reaches the worker.
    expect(await until(() => closed().length === leases.length, 10_000)).toBe(true);
    expect(new Set(closed())).toEqual(new Set(leases.map((l) => l.worker.id)));
  } finally { await close(); }
});

it('closes the worker of the user’s own task once they set the sandbox, with that as the reason, and none where a project keeps its own', async () => {
  const { first, second, shown, close } = await twoPools(createBus());
  try {
    const leases = [await first.start('1'), await second.start('2')];
    expect([first.move(), leases.map(hasLeft)]).toEqual([[], [false, false]]);
    holdSettings({ '': { ownWork: 'sandbox' }, [second.repo]: { ownWork: 'open' } });
    shown.length = 0;
    first.move();
    expect([leases.map(hasLeft), shown]).toEqual([[true, false], ['1 your tasks now run in the sandbox (/settings own-work), so this goes on there']]);
    const next = await first.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/own-again' });
    expect(next.ok ? next.value.open : next.error).toBeUndefined();
  } finally { await close(); }
});

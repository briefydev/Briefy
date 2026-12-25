import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { holdSettings } from '../core/setting.js';
import { capabilityNamed } from '../evals/kit.js';
import { openPool } from '../harness/rooms-fixture.js';
import type { Origin } from '../memory/work-origin.js';
import type { Decision, SpawnOptions } from './adapter.js';
import type { Leased } from './pool.js';
import { NO_RULES, until } from './fixture.js';
import { unjailed } from './jail.js';
import { MOVED_CALL, hasLeft, joinedBy, moverOf, startOf, unlessLeft, type Mover } from './sandbox-move.js';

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

it('changes nothing of a sandboxed start', () => {
  const start = startOf({ open: false, backend: 'seatbelt' }), channels: Pick<SpawnOptions, 'onPermission' | 'onAsk'> = { onPermission: () => Promise.resolve('allow'), onAsk: () => Promise.resolve('') }, forbid = (): null => null, jail = unjailed();
  expect([start.run, start.leaves, start.ask(channels) === channels, start.gate(channels) === channels, start.forbid(forbid) === forbid, start.jail(() => jail) === jail]).toEqual([{}, {}, true, true, true, true]);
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
    first.move();
    expect([leases.map(hasLeft), shown]).toEqual([[true, false], ['1 your tasks now run in the sandbox (/settings own-work), so this goes on there']]);
    const next = await first.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/own-again' });
    expect(next.ok ? next.value.open : next.error).toBeUndefined();
  } finally { await close(); }
});

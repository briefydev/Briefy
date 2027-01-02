// The gate files each waiting task in its rank, or a fix every other task waits on sits `2nd for a slot` while two new
// builds take the slots it wants. Read off the row as the semaphore sees it — a heal, a review, a fix, a build
// — with the user's `/first` over all of them, and each row says the rank it waits in.
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { doorBlock, doorsFull } from '../workers/env.js';
import { createSemaphore } from '../core/semaphore.js';
import { bootHarness, filedTask, freshStore, gateOverLedger, NO_QUOTA, recording } from './fixture.js';
import type { AssignTask } from './assign.js';
import { createGate, type DoorLook, type Gate, type GateOptions } from './gate.js';
import { createFleet } from './limits.js';
import { holdSettings } from '../core/setting.js';
import { err, ok } from '../core/result.js';
import { queuedPaused, leg } from './legs.js';
import { legProgress } from './task-fixture.js';
import { capabilityNamed } from '../evals/kit.js';
import { unjailed } from '../workers/jail.js';
import { NO_CONTROLS, type WorkerEvent, type SendOptions } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import { ownerPaused } from './park.js';
import { admission, memoryBudget } from '../core/pressure.js';
import { QUOTA } from '../core/budgets.js';
import { taskIn } from '../memory/store.js';
import { boardRowOf } from './board-list.js';
import { callObserved, openCall, reservationIdentity } from './spend-reservation-fixture.js';
import { closedUnknown } from './spend-reservations.js';
import { withTaskOwner } from '../memory/task-owner.js';
import { fakeDone } from './completion-fixture.js';
import { requestTaskStop, resumeTaskRow } from './task-stop.js';
import { keepAwake } from './awake.js';

const REPO = '/a';

/** What a look at the block finds (`env.ts lookDoors`): who holds it, or null for a door free. Each look is one that
 *  stands, as one of the last second does, so a start asks no wait of it — unless `pending` is a look under way. */
const looks: { found: string | null; made: number; pending: Promise<void> | null } = { found: null, made: 0, pending: null };
/** The block every gate here reads: the look's word and the listeners' (`doorBlock`), never the machine's own. */
const DOORS: DoorLook = {
  look: () => {
    looks.made += 1;
    doorBlock('look', looks.found);
    return looks.pending;
  },
  full: doorsFull,
};

/** A task asking for a slot, as the runner files it. */
const asked = (taskId: string): AssignTask => ({ taskId, mode: 'implement' });
/** Task 1's lease on a raw-openai worker in `/r`, as a supervised leg is handed it: each case supplies who the worker
 *  is and what its turn does. */
const leasedOne = (worker: Pick<Leased['worker'], 'id' | 'capability' | 'send'>): Leased => ({
  adapter: 'raw-openai', model: null, taskId: '1', mode: 'implement', port: 0, warm: false,
  jail: unjailed(), worktree: { repo: '/r', path: '/r', branch: 'feat/work', base: '' },
  worker: { close: () => Promise.resolve(), interrupt: () => Promise.resolve(), ...worker },
});

type OneSlot = { readonly gate: Gate; readonly slots: ReturnType<typeof createSemaphore>; readonly store: ReturnType<typeof freshStore>; readonly seen: ReturnType<typeof recording>; readonly said: (id: string) => readonly string[] };

/** One slot and a gate over it whose rows a test reads off the bus, on the quota and the ranking the test names — or
 *  `workers` slots, this repo's held to `here`, on a machine whose memory holds `fit` workers where it is named. */
const oneSlot = (o: { readonly quota?: GateOptions['quota']; readonly rank?: GateOptions['assign']['rank']; readonly workers?: number; readonly here?: number; readonly fit?: number } = {}): OneSlot => {
  const fleet = createFleet({ global: () => ({ workers: o.workers ?? 1 }), machine: { totalBytes: 2 ** 34, cores: 32 } });
  if (o.here !== undefined) fleet.attach(REPO, { here: o.here });
  const { fit } = o;
  const slots = createSemaphore(fit === undefined ? fleet.caps : { ...fleet.caps, memory: { budget: () => fit, cost: () => 1 } });
  const seen = recording();
  const store = freshStore();
  const gate = createGate({ store, bus: seen.bus, slots, quota: o.quota ?? NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, assign: { rank: o.rank ?? (() => []) }, doors: DOORS });
  const said = (id: string): readonly string[] => seen.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : []));
  return { gate, slots, store, seen, said };
};

/** Work that only ever bills money: what the day's ceiling holds. */
const BILLED: GateOptions['assign']['rank'] = () => [{ adapter: 'raw-openai', model: null, billed: true }];

/** A gate on `store` for billed work at a `/budget day` of `dayUsd`, over a fleet of one worker. */
const billedAt = (store: OneSlot['store'], dayUsd: number): { readonly gate: Gate; readonly dayUsd: number } => {
  holdSettings({ '': { dayUsd } });
  const fleet = createFleet({ global: () => ({ workers: 1 }), machine: { totalBytes: 2 ** 34, cores: 32 } });
  fleet.attach(REPO, {});
  const gate = createGate({ store, bus: recording().bus, slots: createSemaphore(fleet.caps), quota: NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, assign: { rank: BILLED }, doors: DOORS });
  return { gate, dayUsd: fleet.of(REPO).dayUsd };
};

/** One slot, held, and a gate over it. */
const held = async (): Promise<OneSlot> => {
  const one = oneSlot();
  await one.slots.take('running', REPO);
  return one;
};

/** The one slot held, and a build waiting for it. */
const buildWaiting = async (): Promise<OneSlot & { readonly build: string; readonly wait: Promise<void> }> => {
  const one = await held();
  const build = filedTask(one, 'add a settings screen');
  return { ...one, build, wait: one.gate.slotFor(asked(build)) };
};

/** Every waiter let through one freed slot at a time, in the order they started. */
const released = async (gate: Gate, waits: readonly (readonly [string, Promise<void>])[], holder = 'running'): Promise<readonly string[]> => {
  const order: string[] = [];
  for (const [id, wait] of waits) void wait.then(() => order.push(id));
  // One slot freed per waiter, and never more: a release that started none ends the loop short of them all. The task
  // held first frees first, then each one let through.
  for (let freed = 0; freed < waits.length && order.length === freed; freed += 1) {
    gate.freeSlot(order.at(-1) ?? holder);
    await Promise.resolve();
    await Promise.resolve();
  }
  return order;
};

describe('a freed slot, by rank', () => {
  it('returns capacity when spend changes while a worker waits for a slot', async () => {
    const h = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] });
    h.store.ensureTask('1', 'waiting worker', 'implement');
    await h.slots.take('running', REPO);
    try {
      expect(h.gate.overToday(asked('1'))).toBe('');
      const waiting = h.gate.slotFor(asked('1'));
      const refused = expect(waiting).rejects.toThrow('day’s ceiling');
      h.store.addUsage({ taskId: null, workerId: 'billed', path: 'worker', role: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 100 });
      h.slots.release(REPO, 'running');
      await refused;
      expect(h.slots.state().taken).toBe(0);
    } finally { h.store.close(); }
  });

  it('holds admission when the ledger reader fails', () => {
    const h = oneSlot();
    const spy = vi.spyOn(h.store, 'usage').mockReturnValue(err(new Error('usage storage unavailable')));
    try {
      expect(h.gate.overToday(asked('1'))).toContain('spend allowance unavailable: usage storage unavailable');
      expect(h.slots.state().taken).toBe(0);
      expect(h.seen.seen.filter((event) => event.type === 'supervisor.decided')).toEqual([]);
    } finally { spy.mockRestore(); h.store.close(); }
  });

  it('reserves the day’s key tokens per dispatch, and nothing for work on plans alone', () => {
    const keyed = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] }), plan = oneSlot({ rank: () => [{ adapter: 'codex', model: null }] });
    const open = (h: OneSlot): readonly string[] => { const rows = h.store.spendReservations(); if (!rows.ok) throw rows.error; return rows.value.map((r) => r.taskId); };
    try {
      keyed.store.addUsage({ taskId: null, workerId: 'raw-openai-1', path: 'worker', role: '', input: 7_800_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      const first = { ...reservationIdentity(keyed.store, '1'), adapter: 'raw-openai', billed: true };
      const second = { ...reservationIdentity(keyed.store, '2'), adapter: 'raw-openai', billed: true };
      expect(keyed.gate.reserveToday(asked('1'), first.workerId, first)).toBe('');
      expect(keyed.gate.reserveToday(asked('2'), second.workerId, second)).toContain('200k of them held by work not yet settled');
      expect(open(keyed)).toEqual(['1']);
      // A call still open under it when its leg ends keeps the claim on the store's record, never said: no row or reply carries it.
      expect(keyed.store.beginSpendDispatch(first).ok).toBe(true);
      const call = openCall(keyed.store, first);
      keyed.gate.settleSpend('1', first);
      expect(open(keyed)).toEqual(['1']);
      expect(keyed.seen.seen.filter((e) => e.type === 'task.alert')).toEqual([]);
      callObserved(keyed.store, call, 'single-observed-fetch');
      expect(keyed.store.endInvocation(call, { outcome: 'success' }).ok).toBe(true);
      keyed.gate.settleSpend('1', first);
      keyed.gate.settleSpend('1', first);
      expect(open(keyed)).toEqual([]);
      expect(keyed.gate.reserveToday(asked('2'), second.workerId, second)).toBe('');
      expect(open(keyed)).toEqual(['2']);
      // A plan bills nothing, so its work is never held and claims nothing (S115; 2026-12-15).
      const planned = { ...reservationIdentity(plan.store, '1'), adapter: 'codex', billed: false, proof: 'ledger' as const };
      expect(plan.gate.reserveToday(asked('1'), 'codex-1', planned)).toBe('');
      expect(open(plan)).toEqual([]);
    } finally { keyed.store.close(); plan.store.close(); }
  });

  it('holds the day’s key tokens for Codex on a key as for any work on a key, and leaves Codex on the plan alone', () => {
    const h = oneSlot({ rank: () => [{ adapter: 'codex', model: null, billed: true }] });
    const leg = (taskId: string) => ({ ...reservationIdentity(h.store, taskId), workerId: `codex-${taskId}`, adapter: 'codex', billed: true, proof: 'ledger' as const });
    const ran = (d: ReturnType<typeof leg>, o: { readonly input: number; readonly costUsd: number }): void => {
      expect(h.store.addUsage({ taskId: d.taskId, workerId: d.workerId, path: 'worker', role: '', output: 0, cacheRead: 0, cacheWrite: 0, dispatchId: d.dispatchId, ...o }).ok).toBe(true);
      h.gate.settleSpend(d.taskId, d);
    };
    try {
      const first = leg('1'), second = leg('2'), third = leg('3');
      expect(h.gate.reserveToday(asked('1'), first.workerId, first)).toBe('');
      ran(first, { input: 7_800_000, costUsd: 0 });
      expect(h.gate.reserveToday(asked('2'), second.workerId, second)).toBe('');
      // The leg at work holds what the day has left, so the next one waits.
      expect(h.gate.reserveToday(asked('3'), third.workerId, third)).toContain('200k of them held by work not yet settled');
      ran(second, { input: 0, costUsd: 100 });
      expect(h.gate.overToday(asked('3'))).toContain('$100.00 spent in the last 24 hours, of a $50 daily ceiling');
      const planned = { ...third, billed: false };
      expect(h.gate.reserveToday(asked('3'), planned.workerId, planned)).toBe('');
      const open = h.store.spendReservations();
      expect(open.ok && open.value).toEqual([]);
    } finally { h.store.close(); }
  });

  it('passes the exact granted invocation binding through the supervised leg', async () => {
    const h = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] });
    const identity = reservationIdentity(h.store, '1');
    const received: SendOptions[] = [];
    const lease = leasedOne({
      id: identity.workerId, capability: capabilityNamed('raw-openai', 'api'),
      async *send(...args): AsyncGenerator<WorkerEvent> {
        const options = args[3];
        if (options !== undefined) received.push(options);
        yield await Promise.resolve({ type: 'error', message: 'fixture stops before model dispatch' });
      },
    });
    try {
      await withTaskOwner(h.store, '1', async () => {
        await leg({ store: h.store, bus: h.seen.bus, spendAllowed: (p, dispatch) => h.gate.reserveToday(asked(p.taskId), p.lease.worker.id, dispatch) }, legProgress('1', lease), { input: 'work', onAlert: () => undefined });
        return ok(undefined);
      });
      expect(received).toHaveLength(1);
      expect(received[0]?.invocation?.start).toMatchObject({ taskId: '1', workerId: identity.workerId, requestHash: identity.requestHash });
      const open = h.store.spendReservations();
      expect(open.ok && open.value.length).toBe(1);
      expect(open.ok && open.value[0]?.dispatchId).toBe(received[0]?.invocation?.start.dispatchId);
    } finally { h.store.close(); }
  });

  // Walk 8, item 31: `/tell` to a working task changes its request (`completionRequest`), and the checkpoint asked next
  // kept the basis from before it, so its claim was refused as a changed authority and the task paused.
  it('admits a checkpoint asked after a tell, paid for under the request as it stands', async () => {
    const h = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null }] });
    const sent: string[] = [];
    const lease = leasedOne({
      // A plan route that reports its usage: one that reports none is never claimed for, and never met this.
      id: reservationIdentity(h.store, '1').workerId, capability: { ...capabilityNamed('raw-openai', 'plan'), controls: { ...NO_CONTROLS, usage: 'after-turn' } },
      async *send(input): AsyncGenerator<WorkerEvent> { sent.push(input); yield await Promise.resolve({ type: 'text', text: 'working' }); },
    });
    const env: Parameters<typeof leg>[0] = { store: h.store, bus: h.seen.bus, spendAllowed: (p, dispatch) => h.gate.reserveToday(asked(p.taskId), p.lease.worker.id, dispatch), spendSettled: (p, dispatch) => { h.gate.settleSpend(p.taskId, dispatch); } };
    try {
      await withTaskOwner(h.store, '1', async () => {
        const first = await leg(env, legProgress('1', lease), { input: 'work', onAlert: () => undefined });
        expect(h.store.writeRowEvent({ kind: 'task', id: '1', patch: {} }, { type: 'task.told', taskId: '1', text: 'keep it short', repo: '/r', at: Date.now() }, h.seen.bus.inject).ok).toBe(true);
        const checkpoint = await leg(env, first.on, { input: 'checkpoint now', checkpoint: true, onAlert: () => undefined });
        expect(checkpoint.admission).toBeUndefined();
        // Paid for under the new request; the turn itself still stands on the one it was working to.
        expect(checkpoint.request).toBe(first.request);
        return ok(undefined);
      });
      expect(sent).toHaveLength(2);
    } finally { h.store.close(); }
  });

  // The lift the hold offered was the ceiling and a dollar: $51 against $10000 spent, which held the work again.
  it('holds daily spend on billed work, and the lift it offers lets that work on', () => {
    const { gate, store, seen } = oneSlot({ rank: BILLED });
    try {
      store.addUsage({ taskId: null, workerId: 'billed', path: 'worker', role: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 10_000 });
      const reason = gate.overToday(asked('1'));
      expect(reason).toBe('— held by the day’s ceiling: $10000.00 spent in the last 24 hours, of a $50 daily ceiling, on work that bills money (“/budget day 10001” raises it, or /resume once a day has passed)');
      expect(seen.seen.filter((e) => e.type === 'supervisor.decided')).toMatchObject([{ taskId: '1', outcome: 'parked', lift: '/budget day 10001' }]);
      onTestFinished(() => { holdSettings({}); });
      const lifted = billedAt(store, 10_001);
      expect([lifted.dayUsd, lifted.gate.overToday(asked('1'))]).toEqual([10_001, '']);
    } finally { store.close(); }
  });

  /** The day held on billed work by its claims: a store whose gate reads it at a `/budget day` the case sets, with a
   *  leg's claim granted for each of `open`. `reserve`: what the gate at `dayUsd` says to a task's leg, or its `call`. */
  const claimsDay = (open: readonly string[]) => {
    const { store } = oneSlot({ rank: BILLED });
    onTestFinished(() => { holdSettings({}); store.close(); });
    const gateAt = (dayUsd: number): Gate => billedAt(store, dayUsd).gate;
    const reserve = (dayUsd: number, taskId: string, call?: number): string => {
      const dispatch = { ...reservationIdentity(store, taskId), adapter: 'raw-openai', billed: true, ...(call === undefined ? {} : { call }) };
      return gateAt(dayUsd).reserveToday(asked(taskId), dispatch.workerId, dispatch);
    };
    const spent = (tokens: number): void => { expect(store.addUsage({ taskId: null, workerId: 'raw-openai-9', path: 'worker', role: '', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }).ok).toBe(true); };
    expect(open.map((taskId) => reserve(50, taskId))).toEqual(open.map(() => ''));
    return { store, gateAt, reserve, spent };
  };

  // A day its unsettled claims filled offered the ceiling and a dollar, which still left no room for the claim asked.
  it('holds a day its unsettled claims fill, and the lift it offers lets that work on', () => {
    const { store, reserve, spent } = claimsDay(['1', '2']);
    // Filled to its line, the day is held, counting the claims open beside it, in the words every pause says it in.
    spent(7_500_000);
    expect(reserve(50, '3')).toBe('— held by the day’s ceiling: 8000k tokens on a key in the last 24 hours, 500k of them held by work not yet settled, of a 8000k daily ceiling, on work that bills money (“/budget day 52” raises it, or /resume once a day has passed)');
    // Past its line, it is refused before the claim, counting them the same.
    spent(400_000);
    expect(reserve(50, '3')).toBe('— held by the day’s ceiling: 8400k tokens on a key in the last 24 hours, 500k of them held by work not yet settled, of a 8000k daily ceiling, on work that bills money (“/budget day 55” raises it, or /resume once a day has passed)');
    // The ceiling and a dollar still holds it; the lift offered lets the leg on with its whole slice.
    expect([reserve(51, '3'), reserve(52, '3')].map((held) => held.includes('“/budget day 55” raises it'))).toEqual([true, true]);
    expect(reserve(55, '3')).toBe('');
    expect(store.spendReservations()).toMatchObject(ok(expect.arrayContaining([expect.objectContaining({ taskId: '3', tokens: 250_000 })])));
  });

  // Spent alone past the line, the first hold a task met counted no claim, so its lift paused the task again at its claim.
  it('counts the unsettled claims in the hold a task meets before it claims, so its lift lets the task on', () => {
    const day = claimsDay(['1', '2']);
    day.spent(8_100_000);
    expect(day.gateAt(50).overToday(asked('3'))).toBe('— held by the day’s ceiling: 8600k tokens on a key in the last 24 hours, 500k of them held by work not yet settled, of a 8000k daily ceiling, on work that bills money (“/budget day 56” raises it, or /resume once a day has passed)');
    expect(day.reserve(53, '3')).toContain('“/budget day 56” raises it');
    expect([day.gateAt(56).overToday(asked('3')), day.reserve(56, '3')]).toEqual(['', '']);
  });

  // At its line exactly, the day let a task past the pause it meets first and refused its claim, in other words.
  it('holds a task at the day’s line before it claims as its claim would, and the one lift offered lets both on', () => {
    const day = claimsDay(['1', '2']);
    day.spent(7_500_000);
    const held = '— held by the day’s ceiling: 8000k tokens on a key in the last 24 hours, 500k of them held by work not yet settled, of a 8000k daily ceiling, on work that bills money (“/budget day 52” raises it, or /resume once a day has passed)';
    expect([day.gateAt(50).overToday(asked('3')), day.reserve(50, '3')]).toEqual([held, held]);
    expect([day.gateAt(52).overToday(asked('3')), day.reserve(52, '3')]).toEqual(['', '']);
  });

  // The lift a spawn offered fitted one token, so on a route that bounds each call the leg's first call paused it again.
  it('offers at the first pause a lift the leg’s first call fits in too', () => {
    const day = claimsDay([]);
    day.spent(8_100_000);
    expect(day.gateAt(50).overToday(asked('5'))).toContain('8100k tokens on a key in the last 24 hours, of a 8000k daily ceiling, on work that bills money (“/budget day 53” raises it');
    expect([day.gateAt(53).overToday(asked('5')), day.reserve(53, '5'), day.reserve(53, '5', 150_000)]).toEqual(['', '', '']);
  });

  // A leg on a raw route that ended with no call opened left its claim open, and its task's next leg waited for a restart;
  // then closed it as unknown, so the day counted a slice no call spent.
  it('settles the claim of a leg that ended with no call opened at nothing, so the task’s next leg claims', () => {
    const day = claimsDay([]), gate = day.gateAt(50);
    const first = { ...reservationIdentity(day.store, '4'), adapter: 'raw-openai', billed: true }, next = { ...first, dispatchId: 'dispatch-4-next' };
    expect(gate.reserveToday(asked('4'), first.workerId, first)).toBe('');
    gate.settleSpend('4', first);
    expect([gate.reserveToday(asked('4'), next.workerId, next), closedUnknown(day.store, first), day.store.unknownReservations()]).toEqual(['', false, ok([])]);
  });

  // A call refused by the day offered no more than a leg's lift, which a call larger than a token never fits.
  it('offers a call the day refuses a lift its whole size fits, its own leg’s claim aside', () => {
    const { reserve, spent } = claimsDay(['1']);
    spent(7_700_000);
    expect(reserve(50, '1', 400_000)).toContain('7700k tokens on a key in the last 24 hours, and a call of up to 400k, of a 8000k daily ceiling, on work that bills money (“/budget day 51” raises it');
    expect(reserve(51, '1', 400_000)).toBe('');
  });

  /** A review's findings sent back into a task's own session, as the runner asks for its slot (`tell-card.ts`). */
  const repairing = (gate: Gate, id: string): Promise<void> => gate.slotFor(asked(id), 'review', undefined, { kept: true });

  it('lets a stream of review repairs hold a first build back for a bounded count of slots', async () => {
    const { gate, store, build, wait } = await buildWaiting();
    const waits: (readonly [string, Promise<void>])[] = [[build, wait]];
    for (let n = 0; n < 12; n += 1) {
      const id = filedTask({ store }, `add screen ${String(n)}`);
      waits.push([id, repairing(gate, id)]);
    }
    expect((await released(gate, waits)).indexOf(build)).toBe(4);
  });

  it('puts a task the user names first ahead of a review, and refuses one that is not waiting', async () => {
    const { gate, store, said } = await held();
    const review = filedTask({ store }, 'review task #3', { reviewOf: '3' });
    const build = filedTask({ store }, 'add a settings screen');
    const waits = [review, build].map((id) => [id, gate.slotFor(asked(id))] as const);
    expect(said(build).at(-1)).toBe('queued · build · 2nd for a slot · 1 of 1 running');
    expect(gate.first(build)).toEqual({ ok: true, value: `task #${build} goes ahead of every waiter and starts when the next slot frees; nothing running is stopped for it` });
    // The row moves as the queue did, and the review it passed says so too.
    expect(said(build).at(-1)).toBe('queued · put first by you · next for a slot · 1 of 1 running');
    expect(said(review).at(-1)).toBe('queued · review · 2nd for a slot · 1 of 1 running');
    expect(gate.first('running').ok).toBe(false);
    expect(await released(gate, waits)).toEqual([build, review]);
    // Started, it is no longer waiting: /first has nothing to move.
    expect(gate.first(build).ok).toBe(false);
  });

  it.each(['invalid recorded task state: future-state', 'task changed during its update'])('refreshes later waiters and slot counts after a refused row: %s', async (reason) => {
    const { gate, slots, store, seen, said } = await held();
    const earlier = filedTask({ store }, 'add a settings screen');
    const later = filedTask({ store }, 'add a profile screen');
    const waits = [earlier, later].map((id) => gate.slotFor(asked(id)));
    const before = taskIn(store, earlier)?.lastAction;
    const update = store.updateTask.bind(store);
    const saved = vi.spyOn(store, 'updateTask').mockImplementation((id, patch) => id === earlier ? err(new Error(reason)) : update(id, patch));
    try {
      const start = seen.seen.length;
      expect(gate.first(later).ok).toBe(true);
      expect(taskIn(store, earlier)?.lastAction).toBe(before);
      expect(said(earlier).at(-1)).toBe(`could not save work state: ${reason}`);
      const line = 'queued · put first by you · next for a slot · 1 of 1 running';
      expect(taskIn(store, later)?.lastAction).toBe(line);
      expect(said(later).at(-1)).toBe(line);
      expect(seen.seen.slice(start).filter((e) => e.type === 'wip.changed')).toMatchObject([{ type: 'wip.changed', ...slots.state() }]);
    } finally {
      saved.mockRestore();
      for (const id of [earlier, later]) gate.cancel(id);
      await Promise.allSettled(waits);
      gate.freeSlot('running');
      store.close();
    }
  });

  it('says once that a waiting row could not be saved, however often its limits are asked about', async () => {
    let shut = false;
    const quota = { ...NO_QUOTA, backoff: () => (shut ? { ms: 5, line: 'waiting for codex-native until 14:01' } : { ms: 0, line: '' }) };
    const { gate, slots, store, said } = oneSlot({ quota, rank: () => [{ adapter: 'codex-native', model: null }] });
    await gate.slotFor(asked(filedTask({ store }, 'add a settings screen')));
    const id = filedTask({ store }, 'add a help screen');
    const wait = gate.slotFor(asked(id));
    const saved = vi.spyOn(store, 'updateTask').mockReturnValue(err(new Error('the disk is full')));
    shut = true;
    for (let i = 0; i < 3; i += 1) slots.admit();
    expect(said(id)).toEqual(['queued · build · next for a slot · 1 of 1 running', 'could not save work state: the disk is full']);
    saved.mockRestore();
    gate.cancel(id);
    await expect(wait).rejects.toThrow();
  });

  it('asks where each waiting task would go a set number of times, however many wait, and writes no row while the limits stand', async () => {
    const looked = async (count: number): Promise<{ readonly moved: number; readonly clock: number; readonly rows: readonly number[] }> => {
      const rank = vi.fn<GateOptions['assign']['rank']>(() => [{ adapter: 'codex-native', model: null }]), { gate, slots, store } = oneSlot({ rank });
      await slots.take('running', REPO);
      const ids = Array.from({ length: count }, (_, i) => filedTask({ store }, `piece ${String(i)}`)), waits = ids.map((id) => gate.slotFor(asked(id)));
      const written = vi.spyOn(store, 'updateTask');
      const asks = (act: () => unknown): readonly [number, number] => { rank.mockClear(); written.mockClear(); act(); return [rank.mock.calls.length, written.mock.calls.length]; };
      const [moved, rows] = asks(() => gate.hold(ids[0] ?? '', 'you paused it')), [clock, stood] = asks(slots.admit);
      for (const id of ids) gate.cancel(id);
      await Promise.allSettled(waits);
      return { moved, clock, rows: [rows, stood] };
    };
    const [ten, twenty, thirty] = [await looked(10), await looked(20), await looked(30)];
    expect([ten.rows, twenty.rows, thirty.rows]).toEqual([[10, 0], [20, 0], [30, 0]]);
    // Ten more waiting cost the same whether ten or twenty waited before them.
    expect([thirty.moved - twenty.moved, thirty.clock - twenty.clock]).toEqual([twenty.moved - ten.moved, twenty.clock - ten.clock]);
  });

  it.each(['paused', 'blocked', 'done', 'failed', 'dropped', 'merged'])('does not reopen a waiter that changed to %s while restamping its siblings', async (state) => {
    const { gate, store, seen } = await held();
    const earlier = filedTask({ store }, 'fake earlier work');
    const later = filedTask({ store }, 'fake later work');
    const waits = [earlier, later].map((id) => gate.slotFor(asked(id)));
    try {
      expect((state === 'done' ? fakeDone(store, earlier, { summary: 'settled elsewhere' }) : store.updateTask(earlier, { state, summary: 'settled elsewhere' })).ok).toBe(true);
      const before = store.task(earlier);
      const start = seen.seen.length;
      expect(gate.first(later).ok).toBe(true);
      expect(store.task(earlier)).toEqual(before);
      expect(taskIn(store, later)?.lastAction).toContain('put first by you');
      expect(seen.seen.slice(start).filter((e) => e.type === 'wip.changed')).toHaveLength(1);
    } finally {
      gate.cancel(earlier);
      gate.cancel(later);
      await Promise.allSettled(waits);
      gate.freeSlot('running');
      store.close();
    }
  });
});

// S197: pausing a goal's running tasks freed their slots, and its own queued tasks (#619-#621) took them within minutes.
describe('a paused goal and a paused queued task (S197)', () => {
  it('holds a queued task of a goal you paused where it stands, and gives the slot to unrelated work', async () => {
    const { gate, store, said } = await held();
    const added = store.addGoal('ship the login', '');
    if (!added.ok) throw added.error;
    const gid = added.value;
    store.updateGoal(gid, { state: 'awaiting', summary: ownerPaused(gid), heldBy: 'user' });
    // The goal's task is filed first, so the queue's own order alone would start it first.
    const goalTask = filedTask({ store }, 'add the login route', { goalId: gid });
    const unrelated = filedTask({ store }, 'add a settings screen');
    const goalWait = gate.slotFor(asked(goalTask));
    const unrelatedWait = gate.slotFor(asked(unrelated));
    expect(said(goalTask).at(-1)).toBe(`queued · held: goal ${gid} paused`);
    const row = taskIn(store, goalTask);
    expect(row === undefined ? null : boardRowOf(row, undefined).wait).toEqual({ kind: 'held', on: '', wake: 'task.resumed' });
    expect(await released(gate, [[goalTask, goalWait], [unrelated, unrelatedWait]])).toEqual([unrelated]);
    // `/resume gN` lifts the hold: the next free slot is the goal task's.
    const order: string[] = [];
    void goalWait.then(() => order.push(goalTask));
    expect(store.updateGoal(gid, { state: 'running', summary: 'resumed by you', heldBy: '' }).ok).toBe(true);
    expect(gate.hold(goalTask, '')).toBe(true);
    gate.freeSlot(unrelated);
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual([goalTask]);
  });

  it('returns a granted slot when the goal was paused before its continuation ran (#3644)', async () => {
    const { gate, slots, store } = await held();
    const goal = store.addGoal('ship the login', '');
    if (!goal.ok) throw goal.error;
    const id = filedTask({ store }, 'add the login route', { goalId: goal.value });
    let started = false;
    const wait = gate.slotFor(asked(id)).then(() => { started = true; });
    // Grant synchronously, then pause before the promise continuation runs.
    gate.freeSlot('running');
    store.updateGoal(goal.value, { state: 'awaiting', summary: ownerPaused(goal.value), heldBy: 'user' });
    gate.hold(id, `goal ${goal.value} paused`);
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(false);
    expect(slots.state()).toMatchObject({ taken: 0, waiting: 1 });
    expect(store.updateGoal(goal.value, { state: 'running', summary: 'resumed by you', heldBy: '' }).ok).toBe(true);
    expect(gate.hold(id, '')).toBe(true);
    await wait;
    expect(started).toBe(true);
    gate.freeSlot(id);
  });

  it('pauses a task waiting for a slot, so it never takes one, and leaves a task not waiting to its worker', async () => {
    const { gate, build, wait } = await buildWaiting();
    expect(gate.pause(build, 'by you')).toEqual(ok(queuedPaused(build)));
    await expect(wait).rejects.toThrow('paused by you; /resume to continue');
    expect(gate.pause(build, 'by you')).toBeNull();
    expect(gate.pause('running', 'by you')).toBeNull();
  });
});

// Dependable part 16 (2026-10-29): every door LISTENed, and a new worker's door was one every jail could reach. A start
// now waits on a full block, saying who holds it, and is refused with them rather than waiting for ever.
describe('a full block of doors', () => {
  const HOLDERS = 'pid 412 ×200, pid 77 ×56';
  afterEach(() => {
    doorBlock('daemon', null);
    looks.found = null;
    looks.pending = null;
    doorBlock('look', null);
    vi.useRealTimers();
  });
  /** A gate on fake time while the daemon says the block is full, and a build filed to start on it. */
  const blocked = async (): Promise<Awaited<ReturnType<typeof held>> & { readonly id: string }> => {
    const h = await held();
    vi.useFakeTimers();
    looks.made = 0;
    doorBlock('daemon', HOLDERS);
    return { ...h, id: filedTask({ store: h.store }, 'add a settings screen') };
  };

  it('refuses admission when saving the door wait fails, even with a free worker slot', async () => {
    const { gate, slots, store, said, id } = await blocked();
    gate.freeSlot('running');
    const reason = new Error('invalid recorded task state: future-state');
    const save = vi.spyOn(store, 'updateTask').mockReturnValue(err(reason));
    const take = vi.spyOn(slots, 'take');
    try {
      await expect(gate.slotFor(asked(id))).rejects.toBe(reason);
      expect(take).not.toHaveBeenCalled();
      expect(slots.state()).toMatchObject({ taken: 0, waiting: 0 });
      expect(said(id)).toEqual([`could not save work state: ${reason.message}`]);
      expect(doorsFull()).toBe(HOLDERS);
      expect(gate.cancel(id)).toBe(false);
    } finally {
      save.mockRestore();
      take.mockRestore();
      gate.freeSlot(id);
      store.close();
    }
  });

  it('holds a start with the holders on its row and board, asking no slot, until a door frees', async () => {
    const { gate, store, seen, said, id } = await blocked();
    const wait = gate.slotFor(asked(id));
    const line = `queued · waits for a door · all taken, held by ${HOLDERS}`;
    const door = { kind: 'capacity', on: 'door', wake: 'clock' };
    const row = taskIn(store, id);
    const typed = seen.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.wait] : []));
    expect([said(id), typed, row?.state, row === undefined ? null : boardRowOf(row, undefined).wait, gate.first(id).ok]).toEqual([[line], [door], 'queued', door, false]);
    doorBlock('daemon', null);
    await vi.advanceTimersByTimeAsync(1000);
    expect(said(id)).toEqual([line, 'starting', 'queued · build · next for a slot · 1 of 1 running']);
    gate.freeSlot('running');
    await wait;
  });

  // The review of task #2859: a task killed or paused while it waited for a door was started anyway once one freed. The
  // review #3103: one killed or paused while the block was looked at found no wait to end, and went on to its slot.
  it.each([
    ['waits for a door', false],
    ['is looking at the block', true],
  ] as const)('ends a start killed or paused while it %s, and starts neither task when a door frees', async (_, looking) => {
    const { gate, store, said, id } = await blocked();
    let lookBack = (): void => undefined;
    if (looking) {
      doorBlock('daemon', null);
      looks.pending = new Promise<void>((resolve) => { lookBack = resolve; });
    }
    const other = filedTask({ store }, 'add a login screen');
    const killed = expect(gate.slotFor(asked(id))).rejects.toThrow('killed by you: stopped before it started');
    const paused = expect(gate.slotFor(asked(other))).rejects.toThrow('paused by you; /resume to continue');
    expect([gate.cancel(id), gate.pause(other, 'by you')]).toEqual([true, ok(queuedPaused(other))]);
    lookBack();
    await killed;
    await paused;
    doorBlock('daemon', null);
    await vi.advanceTimersByTimeAsync(1000);
    const lines = looking ? [] : [`queued · waits for a door · all taken, held by ${HOLDERS}`];
    expect([said(id), said(other), gate.cancel(id), gate.pause(other, 'by you')]).toEqual([lines, lines, false, null]);
  });

  it('holds a start for as long as the block does, naming who holds it, and starts it when a door frees', async () => {
    const { gate, store, id } = await blocked();
    const started = gate.slotFor(asked(id));
    await vi.advanceTimersByTimeAsync(900_000);
    expect(taskIn(store, id)?.state).toBe('queued');
    gate.freeSlot('running');
    doorBlock('daemon', null);
    await vi.advanceTimersByTimeAsync(1000);
    await started;
  });

  // The review of task #2859: a start was held only while a listener of the daemon's waited on the block. One arriving
  // before any had walked it, or after each gave up its wait at 30 s, read the block free and took a slot.
  it('holds a start on a full block no listener waits on, as the look finds it, until a look finds one free', async () => {
    const { gate, store, said, id } = await blocked();
    doorBlock('daemon', null);
    looks.found = HOLDERS;
    const started = gate.slotFor(asked(id));
    const line = `queued · waits for a door · all taken, held by ${HOLDERS}`;
    await vi.advanceTimersByTimeAsync(299_000);
    // Looked at as it asked, then once each second it waited.
    expect([said(id), taskIn(store, id)?.state, looks.made]).toEqual([[line], 'queued', 300]);
    gate.freeSlot('running');
    looks.found = null;
    await vi.advanceTimersByTimeAsync(1000);
    await started;
  });

  it('admits a start in the tick it asks while a look finds a door free', async () => {
    const { gate, said, id } = await blocked();
    doorBlock('daemon', null);
    const wait = gate.slotFor(asked(id));
    expect([said(id), looks.made]).toEqual([['queued · build · next for a slot · 1 of 1 running'], 1]);
    gate.freeSlot('running');
    await wait;
  });

  // The review #3103: the harness's own gate read the machine's real block, so a harness test waited on, or walked, the
  // doors of whatever else ran on the host.
  it('admits a start on the harness gate in the tick it asks, whatever holds the machine’s block', async () => {
    doorBlock('daemon', HOLDERS);
    const h = bootHarness();
    expect(h.store.ensureTask('9', 'admitted task', 'implement').ok).toBe(true);
    const wait = gateOverLedger(h, { usd: 0, dayUsd: 50 }).slotFor(asked('9'));
    const alerts = h.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === '9' ? [e.detail] : []));
    const taken = h.seen.flatMap((e) => (e.type === 'wip.changed' ? [e.taken] : []));
    expect([alerts, taken]).toEqual([[], [1]]);
    await wait;
  });
});

// A queue at the person's own bound: the outcome names the bound, not a kill, and a start that had its place
// still queues past it.
describe('a start past the queue’s bound', () => {
  it('ends with the bound’s words, while a resumed or a carried start still queues', async () => {
    const fleet = createFleet({ global: () => ({ workers: 1, queued: 1 }), machine: { totalBytes: 2 ** 34, cores: 32 } });
    const slots = createSemaphore(fleet.caps);
    const store = freshStore();
    const gate = createGate({ store, bus: recording().bus, slots, quota: NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, assign: { rank: () => [] }, doors: DOORS });
    await slots.take('running', REPO);
    const [waiting, refused, resumed, carried] = ['add a settings screen', 'add a help screen', 'add an about screen', 'add a login screen'].map((line) => filedTask({ store }, line));
    void gate.slotFor(asked(waiting ?? ''));
    await expect(gate.slotFor(asked(refused ?? ''))).rejects.toThrow(`the slot queue is full: task #${refused ?? ''} was not queued behind 1 start already waiting`);
    void gate.slotFor(asked(resumed ?? ''), undefined, undefined, { kept: true });
    void gate.slotFor(asked(carried ?? ''), 'build', undefined, { kept: true });
    await Promise.resolve();
    expect([slots.state().waiting, slots.positionOf(carried ?? '')]).toEqual([3, 3]);
  });
});

describe('what actually holds a queued row', () => {
  it.each([
    ['memory', 'memory budget in use'],
    ['count', '4 of 4 running'],
    ['plan', 'slowed: plan 50% used'],
    ['count with low memory', '4 of 4 running'],
    ['plan with low memory', 'slowed: plan 50% used'],
  ] as const)('stores and emits the %s hold', async (hold, reason) => {
    const MB = 1_048_576;
    const memory = hold.endsWith('low memory') ? 0.05 : null;
    // Half the five hours spent with all of them to go: half of nine, four.
    const plan = { adapter: 'plan-cli', status: 'allowed', utilization: 0.5, resetsAt: QUOTA.windowMs, window: 'five_hour', heardAt: 0 } as const;
    const fleet = createFleet({
      global: () => ({ workers: hold.startsWith('count') ? 4 : 9 }),
      machine: { totalBytes: 16_384 * MB, cores: 32 },
      budget: (ceiling) => hold === 'memory' ? 900 * MB : memoryBudget(ceiling, memory) ?? ceiling,
      pressure: (cap) => admission(cap, { quota: hold.startsWith('plan') ? [plan] : [], now: 0, memory }),
    });
    fleet.weigh('worker', 200 * MB);
    const slots = createSemaphore(fleet.caps);
    const store = freshStore();
    const seen = recording();
    const gate = createGate({ store, bus: seen.bus, slots, quota: NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, slowed: fleet.slowed, assign: { rank: () => [] }, doors: DOORS });
    for (let i = 0; i < 4; i += 1) await slots.take(`r${String(i)}`, REPO);
    const id = filedTask({ store }, 'waiting work');
    const wait = gate.slotFor(asked(id));
    const line = `queued · build · next for a slot · ${reason}`;
    const alerts = seen.seen.flatMap((e) => e.type === 'task.alert' && e.taskId === id ? [e.detail] : []);
    expect([taskIn(store, id)?.lastAction, alerts]).toEqual([line, [line]]);
    // E4: the type rides beside the words, on the alert where it is set and on the board row read back off the kept row.
    const on = hold === 'memory' ? 'memory' : 'slot';
    const typed = seen.seen.flatMap((e) => e.type === 'task.alert' && e.taskId === id ? [e.wait] : []);
    const row = taskIn(store, id);
    expect([typed, row === undefined ? null : boardRowOf(row, undefined).wait]).toEqual([[{ kind: 'capacity', on, wake: 'wip.changed' }], { kind: 'capacity', on, wake: 'wip.changed' }]);
    gate.freeSlot('r0');
    await wait;
    expect(taskIn(store, id)?.lastAction).toBe('starting');
  });
});

// A review waited 18 minutes for a worker's place while new builds took them: reviews have places of their own, which
// a repo's own count of workers never holds, and each lane's count is said where the places are.
describe('review places of their own', () => {
  /** Two places a lane, this repo's workers held to one, one worker running here. */
  const repoFull = async (): Promise<OneSlot> => {
    const one = oneSlot({ workers: 2, here: 1 });
    await one.gate.slotFor(asked(filedTask(one, 'add a settings screen')));
    return one;
  };
  const reviewing = (gate: Gate, id: string): Promise<void> => gate.slotFor({ taskId: id, mode: 'review' });

  it('starts a review with its repo’s workers at their own limit, and bounds reviews by their own count', async () => {
    const { gate, slots, store, said } = await repoFull();
    const build = filedTask({ store }, 'add a profile screen');
    const waiting = gate.slotFor(asked(build));
    const review = (of: string): string => filedTask({ store }, `review task #${of}`, { reviewOf: of });
    const r1 = review('1'), r2 = review('2'), r3 = review('3');
    await reviewing(gate, r1);
    await reviewing(gate, r2);
    const third = reviewing(gate, r3);
    expect([said(build).at(-1), said(r3).at(-1)]).toEqual(['queued · build · 1 of 1 running here', 'queued · review · next for a slot · 2 of 2 reviews running']);
    expect([slots.state(), slots.reviews()]).toEqual([{ taken: 1, waiting: 1, limit: 2 }, { taken: 2, waiting: 1, limit: 2 }]);
    // A freed review place goes to the review waiting, never to the build its repo's limit holds.
    gate.freeSlot(r1);
    await third;
    expect([taskIn(store, r3)?.lastAction, taskIn(store, build)?.state]).toEqual(['starting', 'queued']);
    gate.cancel(build);
    await expect(waiting).rejects.toThrow();
  });
});

describe('a task whose worker is parked on a card', () => {
  /** One slot, two repositories: `parked` started in the first, and `other` asks for the slot from the second. */
  const twoRepos = async (o: { readonly fit?: number } = {}): Promise<{ readonly one: OneSlot; readonly parked: string; readonly beside: Gate; readonly other: string; readonly started: Promise<void> }> => {
    const one = oneSlot(o);
    const parked = filedTask(one, 'add a settings screen');
    await one.gate.slotFor(asked(parked));
    one.store.updateTask(parked, { state: 'running' });
    const store = freshStore();
    // Its id is its own, as ids are across the repositories of one daemon.
    filedTask({ store }, 'an earlier task');
    const other = filedTask({ store }, 'add a help screen');
    const fleet = createFleet({ global: () => ({ workers: 1 }), machine: { totalBytes: 2 ** 34, cores: 32 } });
    const beside = createGate({ store, bus: recording().bus, slots: one.slots, quota: NO_QUOTA, repo: '/b', limits: () => fleet.of('/b'), holds: fleet.holds, assign: { rank: () => [] }, doors: DOORS });
    return { one, parked, beside, other, started: beside.slotFor(asked(other)) };
  };
  const park = (one: OneSlot, taskId: string): void => { one.seen.bus.emit({ type: 'worker.parked', taskId, workerId: 'w1' }); };
  /** The answered task runs and the build still waits: it starts once that task has ended. */
  const buildGoesLast = async (one: OneSlot, answered: string, build: { readonly id: string; readonly started: Promise<void> }): Promise<void> => {
    expect(one.slots.state()).toMatchObject({ taken: 1, waiting: 1 });
    one.gate.freeSlot(answered);
    await build.started;
    one.gate.freeSlot(build.id);
  };

  it('gives its slot to a waiting task of another repository, and takes one again at once when it is answered, every slot busy', async () => {
    const { one, parked, beside, other, started } = await twoRepos();
    expect(one.slots.state()).toMatchObject({ taken: 1, waiting: 1 });
    park(one, parked);
    await started;
    expect(one.slots.state()).toMatchObject({ taken: 1, waiting: 0 });
    // A new build waits, then its answer is in: it goes on at once, one over the count, behind nothing.
    const build = filedTask(one, 'add an about screen');
    const behind = one.gate.slotFor(asked(build));
    await one.gate.slotAgain(parked);
    expect(one.slots.state()).toMatchObject({ taken: 2, waiting: 1 });
    expect(one.said(parked).filter((line) => line.startsWith('queued'))).toEqual([]);
    // The one over is not refilled: the build starts once the count is back under the limit.
    beside.freeSlot(other);
    await buildGoesLast(one, parked, { id: build, started: behind });
    expect(one.slots.state()).toMatchObject({ taken: 0, waiting: 0 });
  });

  /** The other repository's task runs in the parked one's slot, on a machine whose memory holds one worker. */
  const shortOfMemory = async (): Promise<Awaited<ReturnType<typeof twoRepos>>> => {
    const repos = await twoRepos({ fit: 1 });
    park(repos.one, repos.parked);
    await repos.started;
    return repos;
  };

  it('says what it waits for where the machine’s memory cannot hold it yet, and goes on ahead of a waiting build', async () => {
    const { one, parked, beside, other } = await shortOfMemory();
    const build = filedTask(one, 'add an about screen');
    const behind = one.gate.slotFor(asked(build));
    const again = one.gate.slotAgain(parked);
    expect(taskIn(one.store, parked)).toMatchObject({ state: 'running', lastAction: 'queued · next for a slot · memory budget in use' });
    beside.freeSlot(other);
    await again;
    await buildGoesLast(one, parked, { id: build, started: behind });
  });

  it('frees nothing of another task when it ends without its slot, stopped while the machine holds it', async () => {
    const { one, parked, beside, other } = await shortOfMemory();
    const again = one.gate.slotAgain(parked);
    one.gate.cancel(parked);
    await expect(again).rejects.toThrow();
    one.gate.freeSlot(parked);
    expect(one.slots.state()).toMatchObject({ taken: 1, waiting: 0 });
    beside.freeSlot(other);
    expect(one.slots.state()).toMatchObject({ taken: 0, waiting: 0 });
  });
});

describe('a vendor window shut on started work (vendor-out, 2026-11-03)', () => {
  it('gives the slot back for the wait, names the vendor on a queued row, and takes a slot again at the reset', async () => {
    // The week ran out: the started tasks held every session while only waiting, and the rest sat `5th for a slot`.
    const out = 'waiting for codex-native until 14:01';
    let shut = false;
    const quota = { ...NO_QUOTA, backoff: () => (shut ? { ms: 5, line: out } : { ms: 0, line: '' }) };
    const { gate, slots, store } = oneSlot({ quota, rank: () => [{ adapter: 'codex-native', model: null }] });
    const started = filedTask({ store }, 'add a settings screen');
    const next = filedTask({ store }, 'add a help screen');
    await gate.slotFor(asked(started));
    const queued = gate.slotFor(asked(next));
    shut = true;
    const waited = gate.waitOutQuota(started, ['codex-native']);
    // The started task's slot went back to the queue: the next task took it, and the started row waits on the vendor.
    await queued;
    expect(slots.state().taken).toBe(1);
    expect(taskIn(store, started)?.lastAction).toBe(out);
    expect(taskIn(store, started)?.state).toBe('queued');
    // A task queued behind the shut window names it, not its place.
    const third = filedTask({ store }, 'add an about screen');
    const behind = gate.slotFor(asked(third));
    expect(taskIn(store, third)?.lastAction).toBe(out);
    gate.freeSlot(next);
    await behind;
    gate.freeSlot(third);
    shut = false;
    await waited;
    // The reset: one slot taken again, and given back once at the end, never twice.
    expect(slots.state().taken).toBe(1);
    gate.freeSlot(started);
    expect(slots.state().taken).toBe(0);
  });

  // The row says `resumes 14:01` only where the vendor named the hour, and that promised start is what holds the machine,
  // the daemon and the folder through the wait (`awake.ts`): a backoff of ours says a wait, and promises no hour.
  it.each([['the vendor named holds the machine', true], ['is our own backoff holds nothing', false]] as const)('says a wait whose reset %s', async (_, named) => {
    let shut = true;
    const quota = { ...NO_QUOTA, backoff: () => (shut ? { ms: 5, line: 'quota: waiting 60 min', reset: named ? Date.now() + 3_600_000 : null } : { ms: 0, line: '' }) };
    const { gate, store, seen } = oneSlot({ quota });
    const awake = keepAwake({ bus: seen.bus, store, hold: () => () => undefined, bridge: () => undefined, after: () => () => undefined });
    const id = filedTask({ store }, 'add a settings screen');
    await gate.slotFor(asked(id));
    const waited = gate.waitOutQuota(id, ['codex-native']);
    // Said once, as the wait begins: the type beside the words, with the time a restart and a goal read back either way.
    const waits = seen.seen.flatMap((e) => (e.type === 'task.alert' && e.wait?.kind === 'quota' ? [[e.wait.on, typeof e.wait.until]] : []));
    expect([awake.holding(), waits]).toEqual([named, [[named ? 'reset' : '', 'number']]]);
    shut = false;
    await waited;
    gate.freeSlot(id);
    awake.stop();
  });

  it.each(['review', 'build'] as const)('takes a slot again in the rank it started in: %s', async (rank) => {
    let shut = true;
    const quota = { ...NO_QUOTA, backoff: () => ({ ms: shut ? 5 : 0, line: shut ? 'waiting for codex-native until 14:01' : '' }) };
    const { gate, slots, store } = oneSlot({ quota });
    const [work, next, behind] = ['add a settings screen', 'add a help screen', 'add an about screen'].map((line) => filedTask({ store }, line));
    if (work === undefined || next === undefined || behind === undefined) throw new Error('not filed');
    await gate.slotFor(asked(work), rank, undefined, { kept: true });
    const waited = gate.waitOutQuota(work, ['codex-native']);
    await gate.slotFor(asked(next));
    const queued = gate.slotFor(asked(behind));
    shut = false;
    await vi.waitFor(() => { expect(slots.rankOf(work)).toBe(rank); });
    const order = await released(gate, [[behind, queued], [work, waited]], next);
    expect(order).toEqual(rank === 'review' ? [work, behind] : [behind, work]);
  });
});


it.each(['before admission', 'while waiting', 'after grant'] as const)('starts no stopped work %s and releases its allowance', async (order) => {
  const s = oneSlot();
  const id = filedTask(s, 'work that must stay stopped');
  const row = taskIn(s.store, id);
  if (row === undefined) throw new Error('task missing');
  const stop = (): void => { expect(requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now', 'user').ok).toBe(true); };
  const dispatch = vi.fn();
  try {
    if (order === 'before admission') stop();
    else await s.slots.take('running', REPO);
    const start = s.gate.slotFor(asked(id)).then(dispatch);
    const refused = expect(start).rejects.toThrow('stopped by you');
    if (order === 'after grant') s.gate.freeSlot('running');
    if (order !== 'before admission') stop();
    if (order === 'while waiting') s.gate.freeSlot('running');
    await refused;
    expect(dispatch).not.toHaveBeenCalled();
    const next = filedTask(s, 'ordinary work');
    await s.gate.slotFor(asked(next));
    s.gate.freeSlot(next);
  } finally { s.store.close(); }
});

it('starts nothing after a failed stop commit', async () => {
  const s = oneSlot();
  const id = filedTask(s, 'hold on failed stop');
  const row = taskIn(s.store, id);
  if (row === undefined) throw new Error('task missing');
  const write = vi.spyOn(s.store, 'writeRowEvent').mockReturnValue(err(new Error('disk full')));
  try {
    expect(requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now', 'user').ok).toBe(false);
    const dispatch = vi.fn();
    await expect(s.gate.slotFor(asked(id)).then(dispatch)).rejects.toThrow('stop could not be saved');
    expect(dispatch).not.toHaveBeenCalled();
  } finally { write.mockRestore(); s.store.close(); }
});


it('does not revive an earlier allowance after an explicit resume clears its stop', async () => {
  const s = oneSlot();
  const id = filedTask(s, 'old waiting work');
  const row = taskIn(s.store, id);
  if (row === undefined) throw new Error('task missing');
  try {
    await s.slots.take('running', REPO);
    const dispatch = vi.fn();
    const old = s.gate.slotFor(asked(id)).then(dispatch);
    const denied = expect(old).rejects.toThrow('stop authority changed');
    requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now', 'user');
    expect(resumeTaskRow({ store: s.store, bus: s.seen.bus }, id, 1).ok).toBe(true);
    s.gate.freeSlot('running');
    await denied;
    expect(dispatch).not.toHaveBeenCalled();
    await s.gate.slotFor(asked(id));
    s.gate.freeSlot(id);
  } finally { s.store.close(); }
});

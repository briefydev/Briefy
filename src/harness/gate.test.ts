// The gate files each waiting task in its rank (S58): the load fix every other task waited on sat `2nd for a slot` while
// two new builds took the slots it wanted. Read off the row as the semaphore sees it — a heal, a review, a fix, a build
// — with the owner's `/first` over all of them, and each row says the rank it waits in.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { doorBlock, doorsFull } from '../workers/env.js';
import { createSemaphore } from '../core/semaphore.js';
import { bootHarness, filedTask, freshStore, gateOverLedger, NO_QUOTA, recording } from './fixture.js';
import type { AssignTask } from './assign.js';
import { createGate, type DoorLook, type Gate, type GateOptions } from './gate.js';
import { createFleet } from './limits.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { err, ok } from '../core/result.js';
import { queuedPaused, leg } from './legs.js';
import { legProgress } from './task-fixture.js';
import { capabilityNamed } from '../evals/kit.js';
import { unjailed } from '../workers/jail.js';
import { NO_CONTROLS, type WorkerEvent, type SendOptions } from '../workers/adapter.js';
import type { Leased } from '../workers/pool.js';
import { ownerPaused } from './park.js';
import { admittedRequest, REQUEST_HELD } from './request-room.js';
import { BUDGET, KILL } from '../core/budgets.js';
import type { SpendDispatch } from './spend.js';
import { admission, memoryBudget } from '../core/pressure.js';
import { taskIn, type SpendIdentity } from '../memory/store.js';
import { boardRowOf } from './board-list.js';
import { reservationIdentity, closedProducer } from './spend-reservation-fixture.js';
import { withTaskOwner } from '../memory/task-owner.js';
import { fakeDone } from './completion-fixture.js';
import { requestTaskStop, resumeTaskRow } from './task-stop.js';
import { nativeObservation } from '../workers/native-usage-fixture.js';
import { NATIVE_USAGE_UNREPORTED } from '../core/native-usage.js';
import { requestSpend } from './request-spend.js';
import { requestRoomNow } from './spend-reservations.js';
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
const nativeDispatch = (store: OneSlot['store'], taskId: string, dispatchId: string) => ({
  ...reservationIdentity(store, taskId), workerId: `codex-native-${dispatchId}`, dispatchId, adapter: 'codex-native', billed: false, proof: 'ledger' as const,
});
const nativeReview = (store: OneSlot['store'], taskId: string, dispatchId: string) => {
  store.ensureTask(taskId, 'review the change', 'review');
  store.updateTask(taskId, { reviewOf: '1' });
  return nativeDispatch(store, taskId, dispatchId);
};

type OneSlot = { readonly gate: Gate; readonly slots: ReturnType<typeof createSemaphore>; readonly store: ReturnType<typeof freshStore>; readonly seen: ReturnType<typeof recording>; readonly said: (id: string) => readonly string[] };

/** One slot and a gate over it whose rows a test reads off the bus, on the quota and the ranking the test names. */
const oneSlot = (o: { readonly quota?: GateOptions['quota']; readonly rank?: GateOptions['assign']['rank'] } = {}): OneSlot => {
  const fleet = createFleet({ global: () => ({ workers: 1 }), machine: { totalBytes: 2 ** 34, cores: 32 } });
  const slots = createSemaphore(fleet.caps);
  const seen = recording();
  const store = freshStore();
  const gate = createGate({ store, bus: seen.bus, slots, quota: o.quota ?? NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, assign: { rank: o.rank ?? (() => []) }, doors: DOORS });
  const said = (id: string): readonly string[] => seen.seen.flatMap((e) => (e.type === 'task.alert' && e.taskId === id ? [e.detail] : []));
  return { gate, slots, store, seen, said };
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

  it.each(['ledger', 'native issues'] as const)('holds admission when the %s reader fails', (read) => {
    const h = oneSlot();
    const spy = read === 'ledger' ? vi.spyOn(h.store, 'usage') : vi.spyOn(h.store, 'nativeUsageIssues');
    spy.mockReturnValue(err(new Error('usage storage unavailable')));
    try {
      expect(h.gate.overToday(asked('1'))).toContain('spend allowance unavailable: usage storage unavailable');
      expect(h.slots.state().taken).toBe(0);
      expect(h.seen.seen.filter((event) => event.type === 'supervisor.decided')).toEqual([]);
    } finally { spy.mockRestore(); h.store.close(); }
  });

  it('reserves the day’s key tokens per dispatch, and one leg’s slice of its request for work on plans alone', () => {
    const keyed = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] }), plan = oneSlot({ rank: () => [{ adapter: 'codex', model: null }] });
    const open = (h: OneSlot): readonly string[] => { const rows = h.store.spendReservations(); if (!rows.ok) throw rows.error; return rows.value.map((r) => r.taskId); };
    try {
      keyed.store.addUsage({ taskId: null, workerId: 'raw-openai-1', path: 'worker', role: '', input: 7_000_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      const first = { ...reservationIdentity(keyed.store, '1'), adapter: 'raw-openai', billed: true };
      const second = { ...reservationIdentity(keyed.store, '2'), adapter: 'raw-openai', billed: true };
      expect(keyed.gate.reserveToday(asked('1'), first.workerId, first)).toBe('');
      expect(keyed.gate.reserveToday(asked('2'), second.workerId, second)).toContain('1000000 reserved');
      expect(open(keyed)).toEqual(['1']);
      keyed.gate.settleSpend('1', first);
      expect(open(keyed)).toEqual(['1']);
      // An unsettled claim stays on the store's record and is never said: no row or reply carries it (the 17-job matrix).
      expect(keyed.seen.seen.filter((e) => e.type === 'task.alert')).toEqual([]);
      closedProducer(keyed.store, first);
      keyed.gate.settleSpend('1', first);
      keyed.gate.settleSpend('1', first);
      expect(open(keyed)).toEqual([]);
      expect(keyed.gate.reserveToday(asked('2'), second.workerId, second)).toBe('');
      expect(open(keyed)).toEqual(['2']);
      // A plan's work meets no day's token line (S115), but every route is charged to its request (decision 18).
      const planned = { ...reservationIdentity(plan.store, '1'), adapter: 'codex', billed: false, proof: 'ledger' as const };
      expect(plan.gate.reserveToday(asked('1'), 'codex-1', planned)).toBe('');
      expect(open(plan)).toEqual(['1']);
    } finally { keyed.store.close(); plan.store.close(); }
  });

  it.each(['missing', 'resumed'] as const)('starts one review after %s native counts, retains unknown claims, and still stops at the request limit', (gap) => {
    const h = oneSlot({ rank: () => [{ adapter: 'codex-native', model: null }] });
    const first = nativeDispatch(h.store, '1', 'first'), second = nativeDispatch(h.store, '1', 'second');
    const book = (dispatch: typeof first, observation: ReturnType<typeof nativeObservation>): void => {
      expect(h.store.recordNativeUsage({ dispatchId: dispatch.dispatchId, observation, attribution: { taskId: dispatch.taskId, workerId: dispatch.workerId, path: 'worker', role: 'builder' } }).ok).toBe(true);
    };
    try {
      expect(h.gate.reserveToday(asked('1'), first.workerId, first)).toBe('');
      book(first, nativeObservation(100, gap === 'missing' ? { total: null, last: null, reason: NATIVE_USAGE_UNREPORTED } : {}));
      h.gate.settleSpend('1', first);
      expect(h.gate.reserveToday(asked('1'), second.workerId, second)).toBe('');
      book(second, nativeObservation(300, { turnId: 'turn-2', before: null, fresh: false, ...(gap === 'missing' ? { total: null, last: null, reason: NATIVE_USAGE_UNREPORTED } : {}) }));
      if (gap === 'missing') book(second, nativeObservation(300, { turnId: 'turn-3', before: null, fresh: false }));
      h.gate.settleSpend('1', second); h.gate.settleSpend('1', second);
      const unknown = h.store.unknownReservations();
      expect(unknown.ok && unknown.value.map((r) => [r.tokens, r.unknown])).toEqual(Array.from({ length: gap === 'missing' ? 2 : 1 }, () => [250_000, true]));
      expect(h.store.spendReservations()).toEqual(ok([]));
      const review = nativeReview(h.store, '2', 'review');
      const task = { taskId: '2', mode: 'review' as const };
      expect(h.gate.reserveToday(task, review.workerId, review)).toBe('');
      expect(h.gate.reserveToday(task, review.workerId, review)).toBe('');
      expect(h.store.spendReservations()).toMatchObject({ value: [{ taskId: '2', dispatchId: 'review', tokens: 250_000 }] });
      const parent = admittedRequest(h.store, '1', DEFAULT_LIMITS), child = admittedRequest(h.store, '2', DEFAULT_LIMITS);
      expect(child).toEqual(parent);
      if (!parent.ok) throw parent.error;
      expect(parent.value.allowance).toBe(BUDGET.perTaskRequestTokens);
      const spent = requestSpend(h.store, parent.value.request), room = requestRoomNow(h.store, '2');
      if (!spent.ok) throw spent.error;
      expect(spent.value.unknown).toContain('native usage crosses an unproven turn boundary');
      expect(h.seen.seen.filter((e) => e.type === 'task.paused' || e.type === 'supervisor.decided')).toEqual([]);
      if (!room.ok) throw room.error;
      expect(room.value.room).toBe(BUDGET.perTaskRequestTokens - (gap === 'missing' ? 750_000 : 500_055));
      h.store.addUsage({ taskId: '1', workerId: 'codex-native-known', path: 'worker', role: 'builder', input: room.value.room, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      const next = nativeReview(h.store, '3', 'next-review');
      const held = h.gate.reserveToday({ taskId: '3', mode: 'review' }, next.workerId, next);
      expect(held).toContain(REQUEST_HELD); expect(held).toContain('its work is kept');
      expect(held).not.toContain('spend allowance unavailable');
      expect(h.store.spendReservations()).toMatchObject({ value: [{ taskId: '2', dispatchId: 'review' }] });
      expect(h.store.unknownReservations()).toEqual(unknown);
      expect(h.seen.seen.filter((e) => e.type === 'supervisor.decided')).toHaveLength(1);
      expect(h.seen.seen.filter((e) => e.type === 'question.asked')).toHaveLength(0);
    } finally { h.store.close(); }
  });

  // A goal's own token room is retired (2026-11-16): a goal is one request, and its request's room holds its siblings.
  it('holds a sibling its request’s open claim leaves no room for by its request, not by the day', () => {
    const h = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] });
    const goal = h.store.addGoal('keyed planned work', 'owner');
    if (!goal.ok) throw goal.error;
    const member = (taskId: string): SpendIdentity & SpendDispatch => {
      h.store.ensureTask(taskId, 'keyed work', 'implement');
      h.store.updateTask(taskId, { goalId: goal.value });
      return { ...reservationIdentity(h.store, taskId), adapter: 'raw-openai', billed: true };
    };
    const left = BUDGET.perGoalRequestTokens - KILL.maxTaskTokens;
    try {
      member('3');
      expect(admittedRequest(h.store, '3', DEFAULT_LIMITS).ok).toBe(true);
      // Spent on a plan, so the key's day does not count it; the goal's request does.
      h.store.addUsage({ taskId: '3', workerId: 'codex-1', path: 'worker', role: '', input: left, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      const first = member('1'), second = member('2');
      expect(h.gate.reserveToday(asked('1'), first.workerId, first)).toBe('');
      const held = h.gate.reserveToday(asked('2'), second.workerId, second);
      expect(held).toContain(REQUEST_HELD);
      expect(held).not.toContain('day’s ceiling');
      expect(h.seen.seen.filter((event) => event.type === 'supervisor.decided').map((e) => e.outcome)).toEqual(['parked']);
      const rows = h.store.spendReservations();
      expect(rows.ok && rows.value.map((r) => r.taskId)).toEqual(['1']);
    } finally { h.store.close(); }
  });

  it('passes the exact granted invocation binding through the supervised leg', async () => {
    const h = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] });
    const identity = reservationIdentity(h.store, '1');
    const received: SendOptions[] = [];
    const lease: Leased = {
      adapter: 'raw-openai', model: null, taskId: '1', mode: 'implement', port: 0, warm: false,
      jail: unjailed(), worktree: { repo: '/r', path: '/r', branch: 'feat/work', base: '' },
      worker: {
        id: identity.workerId, capability: capabilityNamed('raw-openai', 'api'),
        close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
        async *send(...args): AsyncGenerator<WorkerEvent> {
          const options = args[3];
          if (options !== undefined) received.push(options);
          yield await Promise.resolve({ type: 'error', message: 'fixture stops before model dispatch' });
        },
      },
    };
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
    const lease: Leased = {
      adapter: 'raw-openai', model: null, taskId: '1', mode: 'implement', port: 0, warm: false,
      jail: unjailed(), worktree: { repo: '/r', path: '/r', branch: 'feat/work', base: '' },
      worker: {
        // A plan route that reports its usage: one that reports none is never claimed for, and never met this.
        id: reservationIdentity(h.store, '1').workerId, capability: { ...capabilityNamed('raw-openai', 'plan'), controls: { ...NO_CONTROLS, usage: 'after-turn' } },
        close: () => Promise.resolve(), interrupt: () => Promise.resolve(),
        async *send(input): AsyncGenerator<WorkerEvent> { sent.push(input); yield await Promise.resolve({ type: 'text', text: 'working' }); },
      },
    };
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

  it('holds daily spend on billed work', () => {
    const { gate, store, seen } = oneSlot({ rank: () => [{ adapter: 'raw-openai', model: null, billed: true }] });
    try {
      store.addUsage({ taskId: null, workerId: 'billed', path: 'worker', role: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 10_000 });
      const reason = gate.overToday(asked('1'));
      expect(reason).toBe('— held by the day’s ceiling: $10000.00 spent today, of a $50 daily ceiling, on work that bills money (“spend up to $51 a day” raises it, or /resume once a day has passed)');
      expect(seen.seen.filter((e) => e.type === 'supervisor.decided')).toMatchObject([{ taskId: '1', outcome: 'parked', lift: 'spend up to $51 a day' }]);
    } finally { store.close(); }
  });

  it.each([
    'Fix main: it is red at abc12345 (after "x"). Make it green again',
    'Task: Fix main: it is red at abc12345\nConstraint: fix only the failure',
    '## Task\n- Fix feat/goal: it is red at abc12345\n## Done when\n- the branch is green',
  ])('starts the later-filed repair before reviews and ordinary work: %s', async (brief) => {
    const { gate, store, said } = await held();
    // Filed worst first, so the queue's own order alone would start the build first.
    const build = filedTask({ store }, 'add a settings screen');
    const fix = filedTask({ store }, 'Fix what the review of task #3 found. Blockers:\n- a.ts:1 wrong');
    const review = filedTask({ store }, 'review task #3', { reviewOf: '3' });
    const heal = filedTask({ store }, brief);
    const waits = [build, fix, review, heal].map((id) => [id, gate.slotFor(asked(id))] as const);
    expect(said(heal).at(-1)).toBe('queued · fixes a red branch · next for a slot · 1 of 1 running');
    expect(said(fix).at(-1)).toBe('queued · review · 2nd for a slot · 1 of 1 running');
    expect(said(review).at(-1)).toBe('queued · review · 3rd for a slot · 1 of 1 running');
    expect(said(build).at(-1)).toBe('queued · build · 4th for a slot · 1 of 1 running');
    expect(await released(gate, waits)).toEqual([heal, fix, review, build]);
  });

  /** A review's findings sent back into a task's own session, as the runner asks for its slot (`tell-card.ts`). */
  const repairing = (gate: Gate, id: string): Promise<void> => gate.slotFor(asked(id), 'review', undefined, { kept: true });

  it('keeps a heal’s own rank when a review sends it back to its session', async () => {
    const { gate, store, said } = await held();
    const review = filedTask({ store }, 'review task #3', { reviewOf: '3' });
    const heal = filedTask({ store }, 'Fix main: it is red at abc12345 (after "x"). Make it green again');
    const waits = [[review, gate.slotFor(asked(review))], [heal, repairing(gate, heal)]] as const;
    expect(said(heal).at(-1)).toBe('queued · fixes a red branch · next for a slot · 1 of 1 running');
    expect(await released(gate, waits)).toEqual([heal, review]);
  });

  it('lets a stream of review repairs hold a first build back for a bounded count of slots', async () => {
    const { gate, store, build, wait } = await buildWaiting();
    const waits: (readonly [string, Promise<void>])[] = [[build, wait]];
    for (let n = 0; n < 12; n += 1) {
      const id = filedTask({ store }, `add screen ${String(n)}`);
      waits.push([id, repairing(gate, id)]);
    }
    expect((await released(gate, waits)).indexOf(build)).toBe(4);
  });

  it('puts a task the owner names first ahead of a heal, and refuses one that is not waiting', async () => {
    const { gate, store, said } = await held();
    const heal = filedTask({ store }, 'Fix main: it is red at abc12345 (after "x"). Make it green again');
    const build = filedTask({ store }, 'add a settings screen');
    const waits = [heal, build].map((id) => [id, gate.slotFor(asked(id))] as const);
    expect(said(build).at(-1)).toBe('queued · build · 2nd for a slot · 1 of 1 running');
    expect(gate.first(build)).toEqual({ ok: true, value: `task #${build} goes ahead of every waiter and starts when the next slot frees; nothing running is stopped for it` });
    // The row moves as the queue did, and the heal it passed says so too.
    expect(said(build).at(-1)).toBe('queued · put first by you · next for a slot · 1 of 1 running');
    expect(said(heal).at(-1)).toBe('queued · fixes a red branch · 2nd for a slot · 1 of 1 running');
    expect(gate.first('running').ok).toBe(false);
    expect(await released(gate, waits)).toEqual([build, heal]);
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
    store.updateGoal(gid, { state: 'awaiting', summary: ownerPaused(gid) });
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
    store.updateGoal(gid, { state: 'running', summary: 'resumed by you' });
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
    store.updateGoal(goal.value, { state: 'awaiting', summary: ownerPaused(goal.value) });
    gate.hold(id, `goal ${goal.value} paused`);
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(false);
    expect(slots.state()).toMatchObject({ taken: 0, waiting: 1 });
    store.updateGoal(goal.value, { state: 'running', summary: 'resumed by you' });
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

  it('refuses a start the block holds for five minutes, naming who holds it', async () => {
    const { gate, store, id } = await blocked();
    const refused = expect(gate.slotFor(asked(id))).rejects.toThrow(`no door to start on: all of Briefy's doors stayed taken for five minutes, held by ${HOLDERS}`);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(taskIn(store, id)?.state).toBe('queued');
    await vi.advanceTimersByTimeAsync(1000);
    await refused;
  });

  // The review of task #2859: a start was held only while a listener of the daemon's waited on the block. One arriving
  // before any had walked it, or after each gave up its wait at 30 s, read the block free and took a slot.
  it('holds a start on a full block no listener waits on, as the look finds it, and refuses it after five minutes', async () => {
    const { gate, store, said, id } = await blocked();
    doorBlock('daemon', null);
    looks.found = HOLDERS;
    const refused = expect(gate.slotFor(asked(id))).rejects.toThrow(`no door to start on: all of Briefy's doors stayed taken for five minutes, held by ${HOLDERS}`);
    const line = `queued · waits for a door · all taken, held by ${HOLDERS}`;
    await vi.advanceTimersByTimeAsync(299_000);
    // Looked at as it asked, then once each second it waited.
    expect([said(id), taskIn(store, id)?.state, looks.made]).toEqual([[line], 'queued', 300]);
    await vi.advanceTimersByTimeAsync(1000);
    await refused;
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

// A start that weighs more than the machine's whole byte budget is refused rather than queued for ever, and its outcome
// says so — not that the owner killed it.
describe('a start too big for the machine', () => {
  it('ends with what it needs against what the machine shares', async () => {
    const fleet = createFleet({ global: () => ({ workers: 2 }), machine: { totalBytes: 2 ** 30, cores: 8 }, budget: (ceiling) => ceiling });
    fleet.weigh('heavy', 801 * 1_048_576);
    const store = freshStore();
    const gate = createGate({ store, bus: recording().bus, slots: createSemaphore(fleet.caps), quota: NO_QUOTA, repo: REPO, limits: () => fleet.of(REPO), holds: fleet.holds, assign: { rank: () => [] }, doors: DOORS });
    const build = filedTask({ store }, 'add a settings screen');
    await expect(gate.slotFor(asked(build))).rejects.toThrow(`too big for this machine: task #${build} needs 801 MB for its worker, more than the 512 MB every worker and check here shares`);
  });
});

// The same refusal for a queue at its bound: the outcome names the bound, not a kill, and a start that had its place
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
    ['load', 'slowed: load 2.0 a core'],
    ['count with low memory', '4 of 4 running'],
    ['load with low memory', 'slowed: load 2.0 a core'],
  ] as const)('stores and emits the %s hold', async (hold, reason) => {
    const MB = 1_048_576;
    const memory = hold.endsWith('low memory') ? 0.05 : null;
    const fleet = createFleet({
      global: () => ({ workers: hold.startsWith('count') ? 4 : 9 }),
      machine: { totalBytes: 16_384 * MB, cores: 32 },
      budget: (ceiling) => hold === 'memory' ? 900 * MB : memoryBudget(ceiling, memory) ?? ceiling,
      pressure: (cap) => admission(cap, { quota: [], now: 0, memory, load: { avg: hold.startsWith('load') ? 64 : 0, cores: 32 } }),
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
  const stop = (): void => { expect(requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now').ok).toBe(true); };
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
    expect(requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now').ok).toBe(false);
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
    requestTaskStop({ store: s.store, bus: s.seen.bus }, row, 'stop now');
    expect(resumeTaskRow({ store: s.store, bus: s.seen.bus }, id, 1).ok).toBe(true);
    s.gate.freeSlot('running');
    await denied;
    expect(dispatch).not.toHaveBeenCalled();
    await s.gate.slotFor(asked(id));
    s.gate.freeSlot(id);
  } finally { s.store.close(); }
});

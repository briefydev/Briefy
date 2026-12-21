import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { freshStore } from './fixture.js';
import { BUDGET } from '../core/budgets.js';
import { err, ok } from '../core/result.js';
import { reservationIdentity, closedProducer } from './spend-reservation-fixture.js';
import { closedUnknown, reconcileReservations, reserveDayTokens, settleReservation } from './spend-reservations.js';
import { PRIOR_OPEN } from '../memory/spend-reservations.js';
import type { Store, SpendIdentity } from '../memory/store.js';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';

const reserve = (store: Store): SpendIdentity => {
  const identity = reservationIdentity(store, '1');
  const saved = reserveDayTokens(store, identity, BUDGET.perDayUsd, Date.now());
  if (!saved.ok || saved.value.id === null) throw new Error('fixture reservation refused');
  return identity;
};
const invocation = (store: Store, identity: SpendIdentity): string => {
  const task = store.task(identity.taskId);
  if (!task.ok || task.value === null) throw new Error('fixture task missing');
  const parent = store.ensureWorkRequest({ kind: 'task', id: task.value.id, at: task.value.at }, { repo: '/a', input: task.value.brief });
  if (!parent.ok) throw parent.error;
  const id = randomUUID();
  const started = store.beginInvocation({ id, parent: parent.value, ...identity, model: 'gpt-5', path: 'worker', role: 'builder', goalId: null });
  if (!started.ok || !started.value.inserted) throw new Error('fixture invocation refused');
  return id;
};
const observed = (store: Store, id: string, coverage: 'single-observed-fetch' | undefined): void => {
  const saved = store.observeInvocation(id, { usage: { input: 100, output: 20, cacheRead: 0, cacheWrite: 0 }, completeness: 'complete', terminal: true, ...(coverage === undefined ? {} : { coverage }) });
  if (!saved.ok) throw saved.error;
};

const withReservation = (check: (store: Store, identity: SpendIdentity) => void): void => {
  const store = freshStore();
  try { check(store, reserve(store)); } finally { store.close(); }
};
const observedDispatch = (store: Store, identity: SpendIdentity, coverage: 'single-observed-fetch' | undefined): string => {
  expect(store.beginSpendDispatch(identity).ok).toBe(true);
  const id = invocation(store, identity);
  observed(store, id, coverage);
  return id;
};

describe('reservation settlement source proof', () => {
  it.each([undefined, 'single-observed-fetch'] as const)('requires observed attempt coverage (%s)', (coverage) => {
    withReservation((store, identity) => {
      const id = observedDispatch(store, identity, coverage);
      expect(store.endInvocation(id, { outcome: 'success' }).ok).toBe(true);
      expect(store.endSpendDispatch(identity).ok).toBe(true);
      // Without its coverage the call proves nothing, and nothing more will come: unknown, never refunded.
      expect([settleReservation(store, identity), closedUnknown(store, identity)]).toEqual([true, coverage === undefined]);
    });
  });

  // One cut-off call on a key held its task for good: the claim never closed, so every retry and /resume was refused.
  it('closes a claim whose call was cut off as unknown, and the next leg goes on; a call still open waits for its end', () => {
    withReservation((store, identity) => {
      const next = { ...identity, dispatchId: 'dispatch-1-next' };
      expect(store.beginSpendDispatch(identity).ok).toBe(true);
      const cut = invocation(store, identity);
      expect([store.endSpendDispatch(identity).ok, settleReservation(store, identity)]).toEqual([true, false]);
      expect(reserveDayTokens(store, next, BUDGET.perDayUsd, Date.now())).toEqual(ok({ held: PRIOR_OPEN, id: null }));
      expect(store.endInvocation(cut, { outcome: 'error' }).ok).toBe(true);
      expect(reserveDayTokens(store, next, BUDGET.perDayUsd, Date.now())).toMatchObject({ ok: true, value: { held: '' } });
      expect(closedUnknown(store, identity)).toBe(true);
      const open = store.spendReservations();
      expect(open.ok && open.value.map((row) => row.dispatchId)).toEqual([next.dispatchId]);
    });
  });

  it('closes a claim a restart finds with a call still open as unknown, and leaves the call as it was', async () => {
    const path = join(await tempDir(), 'claimed.sqlite'), before = freshStore(path), identity = reserve(before);
    expect(before.beginSpendDispatch(identity).ok).toBe(true);
    const id = invocation(before, identity);
    before.close();
    const store = freshStore(path), said: string[] = [];
    try {
      expect(reconcileReservations(store, (line) => { said.push(line); })).toHaveLength(1);
      expect(store.invocation(id)).toMatchObject({ ok: true, value: { consumerOutcome: null, usageState: 'pending' } });
      expect([store.spendReservations(), closedUnknown(store, identity)]).toEqual([ok([]), true]);
      expect([store.usage({ taskId: identity.taskId }), said]).toEqual([ok([]), []]);
    } finally { store.close(); }
  });

  it('retains a known terminal response until consumer closure is durable', () => {
    withReservation((store, identity) => {
      const id = observedDispatch(store, identity, 'single-observed-fetch');
      expect(store.endSpendDispatch(identity).ok).toBe(true);
      expect(settleReservation(store, identity)).toBe(false);
      expect(store.endInvocation(id, { outcome: 'success' }).ok).toBe(true);
      expect(settleReservation(store, identity)).toBe(true);
    });
  });

  it('does not hide a pending sibling behind one complete response', () => {
    withReservation((store, identity) => {
      const first = observedDispatch(store, identity, 'single-observed-fetch');
      expect(store.endInvocation(first, { outcome: 'success' }).ok).toBe(true);
      invocation(store, identity);
      expect(store.endSpendDispatch(identity).ok).toBe(true);
      expect([settleReservation(store, identity), reconcileReservations(store).length, closedUnknown(store, identity)]).toEqual([false, 1, true]);
    });
  });

  it('fences late invocations after exact dispatch closure', () => {
    withReservation((store, identity) => {
      closedProducer(store, identity);
      expect(() => invocation(store, identity)).toThrow('fixture invocation refused');
      expect(settleReservation(store, identity)).toBe(true);
    });
  });

  it('does not grant admission inside an uncommitted outer transaction', () => {
    const store = freshStore();
    try {
      const identity = reservationIdentity(store, '1');
      const outer = store.transaction(() => reserveDayTokens(store, identity, BUDGET.perDayUsd, Date.now()));
      expect(outer.ok).toBe(false);
      const open = store.spendReservations();
      expect(open.ok && open.value).toEqual([]);
    } finally { store.close(); }
  });

  it('retains the claim when its exact source cannot be read', () => {
    withReservation((store, identity) => {
      closedProducer(store, identity);
      vi.spyOn(store, 'invocationsForDispatch').mockReturnValue(err(new Error('source unavailable')));
      expect(settleReservation(store, identity)).toBe(false);
      const open = store.spendReservations();
      expect(open.ok && open.value.length).toBe(1);
    });
  });
});

// A day's balance over a sibling's claim that has spent part of itself: the proven usage is the ledger's, and only the
// rest of the claim is still reserved, so neither half is counted twice.
describe('a day’s balance over a sibling’s partly spent claim', () => {
  it('counts complete usage once, as spend, and only the rest of the claim as reserved', () => {
    const store = freshStore();
    try {
      const asked = (identity: SpendIdentity) => reserveDayTokens(store, identity, BUDGET.perDayUsd, Date.now());
      const b = reservationIdentity(store, 'b'), a = reservationIdentity(store, 'a');
      // The day has 300,000 left: b claims one slice of 250,000, and proves 100 of it.
      expect(store.addUsage({ taskId: null, workerId: 'raw-openai-1', path: 'worker', role: '', input: BUDGET.perDayTokens - 300_000, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }).ok).toBe(true);
      expect(asked(b)).toMatchObject({ ok: true, value: { held: '' } });
      const used = observedDispatch(store, b, 'single-observed-fetch');
      expect(store.endInvocation(used, { outcome: 'success' }).ok).toBe(true);
      const spent = store.usage({ taskId: 'b' }), booked = spent.ok ? spent.value.reduce((n, row) => n + row.input, 0) : -1;
      expect(asked(a)).toMatchObject({ ok: true, value: { held: '' } });
      const open = store.spendReservations();
      expect([booked, open.ok && open.value.map((r) => [r.taskId, r.tokens])]).toEqual([100, [['b', 250_000], ['a', 50_000]]]);
    } finally { store.close(); }
  });
});

// A route whose own process books its usage (a CLI's): its claim is settled by the rows its leg booked under its dispatch
// (v66), or closed as unknown when none came back. Unknown is kept in the day, never refunded, and it frees
// the task's next leg (the manager's ruling on the owner's #162 decision, 2026-11-16).
describe('a claim the ledger settles', () => {
  /** One leg's slice on a key (2026-12-13: a leg claimed all 3M, and its siblings never started), and a day with room for
   *  one and part of another. */
  const SLICE = 250_000, LEFT = 330_000;
  /** A leg of task `taskId`, on a key's route that books its own usage. */
  const ledgerLeg = (store: Store, taskId: string, dispatchId = `dispatch-${taskId}`): SpendIdentity & { readonly proof: 'ledger' } => ({ ...reservationIdentity(store, taskId), dispatchId, proof: 'ledger' });
  const granted = (store: Store, ask: SpendIdentity & { readonly proof: 'ledger' }): number | string => {
    const saved = reserveDayTokens(store, ask, BUDGET.perDayUsd, Date.now());
    if (!saved.ok) throw saved.error;
    if (saved.value.held !== '') return saved.value.held;
    const open = store.spendReservations();
    return open.ok ? open.value.find((row) => row.dispatchId === ask.dispatchId)?.tokens ?? 0 : 0;
  };
  const booked = (store: Store, ask: SpendIdentity, input: number): void => {
    expect(store.addUsage({ taskId: ask.taskId, workerId: ask.workerId, path: 'worker', role: 'builder', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, dispatchId: ask.dispatchId }).ok).toBe(true);
  };
  const isOpen = (store: Store): readonly string[] => { const open = store.spendReservations(); return open.ok ? open.value.map((row) => row.dispatchId) : ['unreadable']; };
  /** Each case on a store of its own, from task 1's first leg, which is granted one slice. */
  const fromFirstLeg = (check: (store: Store, first: SpendIdentity & { readonly proof: 'ledger' }) => void): void => {
    const store = freshStore();
    try {
      const first = ledgerLeg(store, '1');
      expect(store.addUsage({ taskId: null, workerId: first.workerId, path: 'worker', role: '', input: BUDGET.perDayTokens - LEFT, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }).ok).toBe(true);
      expect(granted(store, first)).toBe(SLICE);
      check(store, first);
    } finally { store.close(); }
  };
  /** What another task is granted now, or why it is held. */
  const sibling = (store: Store): number | string => granted(store, ledgerLeg(store, '2'));

  it('settles by the rows its leg booked, releasing the rest, and lets the task’s next leg reserve', () => { fromFirstLeg((store, first) => {
    booked(store, first, 100_000);
    expect(settleReservation(store, first)).toBe(true);
    expect([isOpen(store), closedUnknown(store, first)]).toEqual([[], false]);
    // The day's room less the 100k its leg booked; the claim's unused 150k is released, being proven unspent.
    expect(sibling(store)).toBe(LEFT - 100_000);
  }); });

  it('closes as unknown when no usage came back: the next leg reserves, and the day still counts it', () => { fromFirstLeg((store, first) => {
    expect(settleReservation(store, first)).toBe(true);
    expect([isOpen(store), closedUnknown(store, first)]).toEqual([[], true]);
    // Its next leg is not held on the lost one; it is granted what the day has left beside the unknown 250k.
    expect(granted(store, ledgerLeg(store, '1', 'dispatch-1-again'))).toBe(LEFT - SLICE);
    expect(sibling(store)).toContain('330000 reserved by unresolved dispatches');
  }); });

  it('counts a row booked late under an unknown claim once, lowering the claim by what the ledger now holds', () => { fromFirstLeg((store, first) => {
    expect(settleReservation(store, first)).toBe(true);
    booked(store, first, 100_000);
    // 100k in the ledger and 150k still unknown: the day has 80k left, where counting the late row twice would leave none.
    expect(sibling(store)).toBe(LEFT - SLICE);
  }); });

  it('closes a claim a restart finds open as unknown, booked rows or not, and keeps the rest of it counted', () => { fromFirstLeg((store, first) => {
    const invoked = reservationIdentity(store, '3');
    expect(reserveDayTokens(store, invoked, BUDGET.perDayUsd, Date.now())).toMatchObject({ ok: true, value: { held: '' } });
    booked(store, first, 50_000);
    for (let boot = 0; boot < 2; boot += 1) expect(reconcileReservations(store).length).toBe(boot === 0 ? 2 : 0);
    // Both are unknown, as no stopped process proves them: the ledger claim's 200k still counted beside the 80k the
    // invocation claim held, so another task finds none.
    expect([isOpen(store), closedUnknown(store, first), closedUnknown(store, invoked)]).toEqual([[], true, true]);
    expect(sibling(store)).toContain('280000 reserved by unresolved dispatches');
  }); });
});

// One request, one budget (`request-room.ts`, `spend-reservations.ts requestRoom`; the plan's "Budget and context" and
// decisions 18-20, 2026-11-16): every task of a request draws on its one allowance, on every route, atomically across
// connections and across a restart; at its line no leg starts, said once per level, and a "carry on" raises it once.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { BUDGET, KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { fileChild, fileParentGoal } from './accounting-parent.js';
import { answering, freshStore, recordedHarness, settled, type TestHarness } from './fixture.js';
import { filedUnderRequest as filedUnder, typedLine as lineOf } from './request-fixture.js';
import { admittedRequest, atRequestLimit, REQUEST_HELD } from './request-room.js';
import { reconcileReservations, reserveDayTokens } from './spend-reservations.js';
import { reservationIdentity } from './spend-reservation-fixture.js';

const LIMITS: { readonly taskRequestTokens: number; readonly goalRequestTokens: number } = { taskRequestTokens: BUDGET.perTaskRequestTokens, goalRequestTokens: BUDGET.perGoalRequestTokens };
/** One plan leg's slice of its request (`spend-reservations.ts LEG_SLICE`). */
const SLICE = KILL.maxTaskTokens / KILL.maxLegs;
const fail = (why: unknown): never => { throw new Error(String(why)); };
const must = <T>(r: Result<T, unknown>): T => (r.ok ? r.value : fail(r.error));
const spent = (store: Store, taskId: string, input: number): void => {
  must(store.addUsage({ taskId, workerId: 'codex-1', path: 'worker', role: 'builder', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 }));
};
/** A plan leg of `taskId`, asked as the gate asks: its request established and its allowance fixed first. */
const leg = (store: Store, taskId: string, limits: typeof LIMITS = LIMITS): { readonly held: string; readonly by?: string } => {
  must(admittedRequest(store, taskId, limits));
  return must(reserveDayTokens(store, { ...reservationIdentity(store, taskId), workerId: 'codex-1', proof: 'ledger', plan: true }, BUDGET.perDayUsd, Date.now()));
};
const inStore = <T>(run: (store: Store) => T): T => { const store = freshStore(); try { return run(store); } finally { store.close(); } };
/** A request's line reached `times` times at one level, its answers landed: the cards raised and the decisions logged. */
const reachedLine = async (h: TestHarness, raise: () => string, times: number): Promise<{ readonly cards: number; readonly decided: readonly string[] }> => {
  for (let at = 0; at < times; at += 1) expect(raise()).toContain(REQUEST_HELD);
  await settled();
  return { cards: h.seen.filter((e) => e.type === 'question.asked').length, decided: h.seen.filter((e) => e.type === 'supervisor.decided').map((e) => e.outcome) };
};

describe('a request’s one allowance', () => {
  it('charges a review and its fix to the root’s request, one slice a leg, and leaves another request alone', () => { inStore((store) => {
    const root = filedUnder(store, lineOf(store, 'line-1'));
    const review = must(fileChild(store, { id: root }, () => store.addTask('review it', 'review')));
    const fix = must(fileChild(store, { id: review }, () => store.addTask('fix it', 'implement')));
    const again = must(fileChild(store, { id: fix }, () => store.addTask('fix it again', 'implement')));
    // The root spent all but two slices of its request: the review takes one, the fix the last, and nothing is left.
    spent(store, root, BUDGET.perTaskRequestTokens - 2 * SLICE);
    expect([leg(store, review), leg(store, fix), leg(store, again)].map((r) => r.by ?? r.held)).toEqual(['', '', 'request']);
    expect(leg(store, filedUnder(store, lineOf(store, 'line-2')))).toMatchObject({ held: '' });
  }); });

  // The plan's "Preserve room for verification and delivery" (`BUDGET.deliveryReserveTokens`).
  it('keeps its delivery reserve from a worker leg and gives it to a review', () => { inStore((store) => {
    const request = lineOf(store, 'line-1'), root = filedUnder(store, request), build = filedUnder(store, request);
    const review = must(fileChild(store, { id: root }, () => store.addTask('review it', 'review')));
    // Its work spent all but half the reserve: no worker leg starts, and the review takes what is left.
    spent(store, root, BUDGET.perTaskRequestTokens - BUDGET.deliveryReserveTokens / 2);
    const worker = leg(store, build);
    expect([worker.by, worker.held.endsWith('kept for its review and delivery')]).toEqual(['request', true]);
    expect(leg(store, review).held).toBe('');
  }); });

  it('fixes a goal’s request at a goal’s allowance and a lone task’s at a task’s, once, whatever the limits say later', () => { inStore((store) => {
    const goal = must(fileParentGoal(store, { line: 'planned work', owner: 'owner', parent: lineOf(store, 'line-1') }));
    const part = must(fileChild(store, { id: goal }, () => store.addTask('a part', 'implement')));
    const lone = filedUnder(store, lineOf(store, 'line-2'));
    expect(must(admittedRequest(store, part, LIMITS))).toMatchObject({ allowance: BUDGET.perGoalRequestTokens, step: BUDGET.perGoalRequestTokens });
    expect(must(admittedRequest(store, lone, LIMITS))).toMatchObject({ allowance: BUDGET.perTaskRequestTokens });
    expect(must(admittedRequest(store, lone, { ...LIMITS, taskRequestTokens: SLICE }))).toMatchObject({ allowance: BUDGET.perTaskRequestTokens });
  }); });

  it('gives work filed before requests were bound the request of the work it answers to, or one of its own', () => { inStore((store) => {
    const root = filedUnder(store, lineOf(store, 'line-1'));
    const review = must(store.addTask('an older review', 'review'));
    must(store.updateTask(review, { reviewOf: root }));
    const older = must(store.addTask('an older root', 'implement'));
    const rooted = must(admittedRequest(store, root, LIMITS)).request;
    expect(must(admittedRequest(store, review, LIMITS)).request).toEqual(rooted);
    expect(must(admittedRequest(store, older, LIMITS)).request).toMatchObject({ origin: 'legacy-work' });
  }); });

  it('starts no leg on a request it cannot read, and makes no claim', () => { inStore((store) => {
    const root = filedUnder(store, lineOf(store, 'line-1'));
    const read = vi.spyOn(store, 'workRequest').mockReturnValue(err(new Error('request unreadable')));
    expect(admittedRequest(store, root, LIMITS)).toEqual(err(new Error('request unreadable')));
    read.mockRestore();
    expect(store.spendReservations()).toEqual(ok([]));
  }); });

  it('lets exactly one of two connections take a request’s last slice', async () => {
    const path = join(await tempDir(), 'store.db'), setup = freshStore(path);
    const ids: string[] = [];
    try {
      const request = lineOf(setup, 'line-1');
      ids.push(filedUnder(setup, request), filedUnder(setup, request));
      // A third task of the request spent all but its last slice: neither racer is near its own task's cap.
      spent(setup, filedUnder(setup, request), BUDGET.perTaskRequestTokens - SLICE);
    } finally { setup.close(); }
    const first = freshStore(path), second = freshStore(path);
    try {
      expect([leg(first, ids[0] ?? ''), leg(second, ids[1] ?? '')].map((r) => r.by ?? r.held)).toEqual(['', 'request']);
    } finally { first.close(); second.close(); }
  });

  it('keeps a claim open before a restart in the request’s room after it, and after the restart closes it as unknown', async () => {
    const small = { ...LIMITS, taskRequestTokens: 2 * SLICE };
    const path = join(await tempDir(), 'store.db'), before = freshStore(path);
    const ids: string[] = [];
    try {
      const request = lineOf(before, 'line-1');
      ids.push(filedUnder(before, request), filedUnder(before, request), filedUnder(before, request));
      expect(leg(before, ids[0] ?? '', small)).toMatchObject({ held: '' });
    } finally { before.close(); }
    const after = freshStore(path);
    try {
      expect(leg(after, ids[1] ?? '', small)).toMatchObject({ held: '' });
      expect(reconcileReservations(after)).toHaveLength(2);
      expect(leg(after, ids[2] ?? '', small)).toMatchObject({ by: 'request' });
    } finally { after.close(); }
  });

  it('says its line once per level, asks once where somebody is asked, and a yes raises it one step and carries its work on', async () => {
    const h = answering(recordedHarness(), 'y');
    const request = lineOf(h.store, 'line-1'), held = filedUnder(h.store, request), resumed: string[] = [];
    const at = must(admittedRequest(h.store, held, LIMITS));
    must(h.store.updateTask(held, { state: 'paused', fromStates: ['queued'], summary: `paused — ${REQUEST_HELD}: spent; /resume to continue` }));
    const deps = { store: h.store, bus: h.bus, asker: h.asker, resumeHeld: (taskId: string) => { resumed.push(taskId); } };
    expect(await reachedLine(h, () => atRequestLimit(deps, { ...at, taskId: held, over: 'all of it' }), 2)).toEqual({ cards: 1, decided: ['parked', 'allowed'] });
    expect([must(h.store.requestAllowance(request)), resumed]).toEqual([at.allowance + at.step, [held]]);
    // The next level is said afresh; where nobody is asked, it is said and nothing more.
    const next = { ...at, allowance: at.allowance + at.step, taskId: held, over: 'all of it again' };
    expect(await reachedLine(h, () => atRequestLimit({ ...deps, nobodyAsked: () => true }, next), 1)).toEqual({ cards: 1, decided: ['parked', 'allowed', 'parked'] });
    h.store.close();
  });
});

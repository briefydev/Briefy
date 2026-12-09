import { EXCLUSIVE_INPUT_WORKERS } from '../workers/adapter.js';
// **What a task cost, off the ledger** (the 2026-09-22 drive, row 6). The drive's own numbers are the cases here:
// task #1 spent `$0.7841` on its tester and `$0.2442` on the builder that followed it, and every screen said
// `$0.24` — the last worker's share. The ledger could always answer it; nothing asked.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Store } from '../memory/store.js';
import { freshStore } from './fixture.js';
import { costText, usageText } from './front-self.js';
import { dayStart, legForMode, measuredSamples, overBudget, dayAllowance, allowanceUnavailable, reserveDayTokens, settleReservation, spentOnTask, spentToday, spentTokens, taskCost, taskWatch, TESTER_LEG, REVIEW_LEG, usageOf } from './spend.js';
import { usageLines, type UsageTotals } from './spend-usage.js';
import { NATIVE_USAGE_BASELINE, NATIVE_USAGE_BOUNDARY, NATIVE_USAGE_UNREPORTED } from '../core/native-usage.js';
import { BUDGET, KILL } from '../core/budgets.js';
import { err, mapErr, ok } from '../core/result.js';
import { cachedInputRatio } from '../providers/models.js';
import type { Client } from '../ui/client.js';
import { openedView } from '../ui/opened-wire.js';
import { reportOf } from './results.js';
import { CAP_HANDOFF } from './watch.js';
import { nativeObservation, nativeTokens } from '../workers/native-usage-fixture.js';
import { reservationIdentity, closedProducer } from './spend-reservation-fixture.js';
import { fakeDone } from './completion-fixture.js';
import { chargeToFinder } from './heal-charge.js';
import { requestLines } from './request-spend.js';
import { humanTokens } from './front-format.js';

const overDay = (store: Store, dayUsd: number, now: number, plan?: readonly string[]): string => {
  const allowance = dayAllowance(store, dayUsd, now, plan);
  return allowance.ok ? allowance.value : allowanceUnavailable(allowance.error);
};

/** A task, and the rows filed *about* it by mode — a review, a fix, or both, as `review.ts` files them. */
const filedWith = (store: Store, modes: readonly ('review' | 'implement')[]): { readonly id: string; readonly about: readonly string[] } => {
  const filed = store.addTask('a task', 'implement');
  if (!filed.ok) throw filed.error;
  const about = modes.map((mode) => {
    const row = store.addTask(mode === 'review' ? 'review of it' : 'fix what the review found', mode);
    if (!row.ok) throw row.error;
    store.updateTask(row.value, { reviewOf: filed.value });
    return row.value;
  });
  return { id: filed.value, about };
};

/** One ledger row, as `legs-usage.ts relayUsage` writes one: the task, the session that spent it, and which leg it was. */
const billed = (store: Store, o: { readonly taskId: string | null; readonly workerId: string; readonly role: string; readonly costUsd: number; readonly input?: number }): void => {
  const row = store.addUsage({ taskId: o.taskId, workerId: o.workerId, path: 'worker', role: o.role, input: o.input ?? 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: o.costUsd });
  if (!row.ok) throw row.error;
};

/** A fresh store on a clock frozen at `start`, closed and the clock given back however `body` ends. */
const onClock = (start: number, body: (store: Store) => void): void => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const store = freshStore();
  try {
    vi.setSystemTime(start);
    body(store);
  } finally {
    store.close();
    vi.useRealTimers();
  }
};

describe('what a task cost', () => {
  it('refuses a resume past the leg cap, after a cap hand-over, and past the lifetime token cap', () => {
    const store = freshStore();
    const { id } = filedWith(store, []);
    const row = { id, legs: KILL.maxLegs + 1, summary: '', tokensSpent: 0 };
    const options = { store, limits: () => ({ legs: KILL.maxLegs }) };
    try {
      expect(overBudget(options, row)).toContain('over its budget');
      const handedOn = { ...row, summary: CAP_HANDOFF };
      expect(overBudget(options, handedOn)).toContain(CAP_HANDOFF);
      billed(store, { taskId: id, workerId: 'builder', role: 'builder', costUsd: 0, input: KILL.maxTaskTokens });
      expect(overBudget(options, { ...row, legs: 0 })).toContain(`${String(KILL.maxTaskTokens)} of its ${String(KILL.maxTaskTokens)} weighted tokens`);
    } finally { store.close(); }
  });

  it('sums every leg of the task — the drive’s #1, tester then builder', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'w-3', role: TESTER_LEG, costUsd: 0.7841 });
    billed(store, { taskId: '1', workerId: 'w-5', role: legForMode('implement'), costUsd: 0.2442 });
    const spent = spentOnTask(store, '1');
    expect(spent.costUsd).toBeCloseTo(1.0283);
    // The split, in the order the work happened: the tester wrote the bar before the builder cleared it.
    expect(spent.shares).toEqual([
      { role: 'tester', costUsd: 0.7841 },
      { role: 'builder', costUsd: 0.2442 },
    ]);
    store.close();
  });

  it('counts a leg’s several calls as one share, and no other task’s money as this task’s', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'w-5', role: 'builder', costUsd: 0.2 });
    billed(store, { taskId: '1', workerId: 'w-5', role: 'builder', costUsd: 0.3 });
    billed(store, { taskId: '2', workerId: 'w-7', role: 'builder', costUsd: 9 });
    // The front's own turns belong to no task at all and must never land on one.
    billed(store, { taskId: null, workerId: 'front', role: '', costUsd: 5 });
    expect(spentOnTask(store, '1')).toEqual({ costUsd: 0.5, shares: [{ role: 'builder', costUsd: 0.5 }] });
    store.close();
  });

  it('bills a one-call review to the task it read, and names it', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'w-5', role: 'builder', costUsd: 0.24 });
    // `review-call.ts` has no worker row of its own; booked as a bare aside its cost reached no task and no report.
    billed(store, { taskId: '1', workerId: 'aside', role: REVIEW_LEG, costUsd: 0.06 });
    const spent = spentOnTask(store, '1');
    expect(spent.costUsd).toBeCloseTo(0.3);
    expect(spent.shares.map((s) => s.role)).toEqual(['builder', 'review']);
    store.close();
  });

  it('names a row with no leg rather than leaving a number unlabelled', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'w-1', role: '', costUsd: 0.4 });
    expect(spentOnTask(store, '1').shares).toEqual([{ role: 'worker', costUsd: 0.4 }]);
    store.close();
  });

  it('a task nothing priced costs nothing and splits into nothing', () => {
    const store = freshStore();
    expect(spentOnTask(store, '9')).toEqual({ costUsd: 0, shares: [] });
    store.close();
  });
});

describe('what a review of it cost, on its own row', () => {
  it('names each review filed on the task without folding it into the task’s own total', () => {
    const store = freshStore();
    const { id, about } = filedWith(store, ['review']);
    const review = about[0] ?? '';
    billed(store, { taskId: id, workerId: 'w-1', role: 'tester', costUsd: 0.71 });
    billed(store, { taskId: id, workerId: 'w-2', role: 'builder', costUsd: 0.32 });
    billed(store, { taskId: review, workerId: 'w-3', role: legForMode('review'), costUsd: 0.94 });
    const cost = taskCost(store, id);
    // The task's own money, and the review's said beside it — the same dollar on two rows would be a lie twice.
    expect(cost.costUsd).toBeCloseTo(1.03);
    expect(cost.shares).toEqual([
      { role: 'tester', costUsd: 0.71 },
      { role: 'builder', costUsd: 0.32 },
    ]);
    expect(cost.reviews).toEqual([{ taskId: review, costUsd: 0.94 }]);
    // And the review's own row answers for its own money, with its own word for the leg.
    expect(taskCost(store, review)).toMatchObject({ costUsd: 0.94, shares: [{ role: 'review', costUsd: 0.94 }], reviews: [] });
    store.close();
  });

  // Found by reading the drive's own store: `/report 6` named task **#8** — the *fix* the verdict filed — as a
  // review of #6, because a fix carries the same `reviewOf` pointer as a review does (`review.ts fixFor` files it
  // as `implement` against the row it fixes). The mode is what tells them apart.
  it('names the review of a task and not the fix filed on it', () => {
    const store = freshStore();
    const { id, about } = filedWith(store, ['review', 'implement']);
    const [review, fix] = about;
    billed(store, { taskId: id, workerId: 'w-1', role: 'builder', costUsd: 0.24 });
    billed(store, { taskId: review ?? '', workerId: 'w-2', role: 'review', costUsd: 0.8 });
    billed(store, { taskId: fix ?? '', workerId: 'w-3', role: 'builder', costUsd: 1.08 });
    expect(taskCost(store, id).reviews).toEqual([{ taskId: review, costUsd: 0.8 }]);
    store.close();
  });
});

// Task row 75: the goal and day lines summed every token whole — the bug the task kill had fixed on 2026-09-16. A
// healthy goal "spent" 13.8M, Codex's cache was counted twice, and the day's line parked three tasks on 2026-09-25.
describe('what a goal and a day spent, in tokens', () => {
  const used = (store: Store, taskId: string, u: { readonly input: number; readonly cacheRead: number; readonly cacheWrite?: number; readonly output?: number; readonly workerId?: string; readonly path?: string }): void => {
    const row = store.addUsage({ taskId, workerId: u.workerId ?? 'raw-openai-1', path: u.path ?? 'worker', role: '', input: u.input, output: u.output ?? 0, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite ?? 0, costUsd: 0 });
    if (!row.ok) throw row.error;
  };

  it('reads a row as the task kill reads a leg: the input side once, a cache read at what it is billed', () => {
    const store = freshStore();
    const ratio = cachedInputRatio(null);
    // One vendor's input is the uncached part, its cache read beside it.
    used(store, 'apart', { input: 1_000, cacheRead: 100_000, cacheWrite: 2_000, output: 500 });
    // The other's input already holds what it read from cache: counted once, not twice.
    used(store, 'inside', { input: 100_000, cacheRead: 90_000 });
    expect(spentTokens(store, { taskId: 'apart' })).toBeCloseTo(2_000 + 100_000 * ratio);
    expect(spentTokens(store, { taskId: 'inside' })).toBeCloseTo(10_000 + 90_000 * ratio);
    store.close();
  });

  it('lets a busy day through, and still stops a runaway one', () => {
    const store = freshStore();
    // The dearest goal on the owner's ledger: 13.8M tokens counted whole, nearly all of them cache reads.
    used(store, 'g', { input: 30_000, cacheRead: 12_000_000, cacheWrite: 700_000 });
    used(store, 'loop', { input: 4_000_001, cacheRead: 0 });
    expect(overDay(store, BUDGET.perDayUsd, Date.now())).toBe('');
    used(store, 'loop', { input: BUDGET.perDayTokens, cacheRead: 0 });
    expect(overDay(store, BUDGET.perDayUsd, Date.now())).toContain('tokens on a key today, of a 8000k daily ceiling');
    store.close();
  });

  it('scales the day’s token ceiling with its dollar ceiling, so $150 a day holds 24M tokens', () => {
    const store = freshStore();
    used(store, 'busy', { input: BUDGET.perDayTokens + 1, cacheRead: 0 });
    const raised = (BUDGET.perDayUsd * 3);
    expect(overDay(store, raised, Date.now())).toBe('');
    used(store, 'busy', { input: BUDGET.perDayTokens * 2, cacheRead: 0 });
    expect(overDay(store, raised, Date.now())).toContain('tokens on a key today, of a 24000k daily ceiling');
    store.close();
  });

  // R20 review of S115: the key's token line summed every row, so a day of free plan tokens — the worker's, the chat's
  // and the supervisor's — held the first task a role then pointed at a key put up, under the dollar rule's line.
  it('holds work that can bill a key on the key’s own tokens, never on a plan’s', () => {
    const store = freshStore();
    const dayAfter = (input: number, on: { readonly workerId?: string; readonly path?: string }): string => {
      used(store, 'today', { input, cacheRead: 0, ...on });
      return overDay(store, BUDGET.perDayUsd, Date.now());
    };
    used(store, '313', { input: BUDGET.perDayTokens * 4, cacheRead: 0, workerId: 'codex-1' });
    expect(dayAfter(BUDGET.perDayTokens, { workerId: 'front', path: 'codex-thread:gpt-5' })).toBe('');
    // A key's own tokens still meet the line, its chat's beside its workers'.
    expect(dayAfter(BUDGET.perDayTokens / 2, {})).toBe('');
    expect(dayAfter(BUDGET.perDayTokens / 2 + 1, { workerId: 'front', path: 'openai-api:gpt-5' })).toBe('8000k tokens on a key today, of a 8000k daily ceiling');
    store.close();
  });
});

// 2026-10-14: the chat said $148.80 of the day's $150 was spent while the gate held $55.00 — its line summed every
// row ever and sat beside the day's ceiling. Today is one reading, the gate's; all time is said beside it as such.
describe('what today spent, beside all time', () => {
  const START = Date.UTC(2026, 9, 13, 12);
  const A_DAY_AND_A_MINUTE = 86_460_000;

  it('counts a row older than 24 hours in all time and not in today', () => {
    onClock(START, (store) => {
      billed(store, { taskId: null, workerId: 'front', role: '', costUsd: 1 });
      const now = START + A_DAY_AND_A_MINUTE;
      vi.setSystemTime(now);
      billed(store, { taskId: null, workerId: 'front', role: '', costUsd: 0.25 });
      expect(spentToday(store, now)).toBeCloseTo(0.25);
      expect(costText({ store }, now).startsWith('today (last 24 h): $0.25 priced · all time: $1.25 priced · ')).toBe(true);
    });
  });

  // First-time walk, 2026-11-28: "23k tokens over 15 turns" counted the new tokens in and out alone, while one worker
  // re-read 221k from its cache: the cache is said beside them, and a cache never reported is said as that.
  it('says the cache beside the tokens in and out, and a cache nobody reported as unknown', () => {
    onClock(START, (store) => {
      store.addUsage({ taskId: null, workerId: 'w', path: 'worker', role: 'builder', input: 1000, output: 500, cacheRead: 221_000, cacheWrite: 17_000, costUsd: 0 });
      expect(costText({ store })).toContain('2k tokens in and out, plus 238k read from or written to the cache, over 1 turn');
      store.addUsage({ taskId: null, workerId: 'w', path: 'worker', role: 'builder', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0, cacheKnown: false });
      expect(costText({ store })).toContain('(some turns did not report theirs), over 2 turns');
    });
  });
});

// The 2026-10-16 usage accounting: a task's tokens by kind and by the model that served each call, its tool calls
// and cache hits — every row kept under the task however its leg ended, and the day's line read over the same day.
describe('what a task and a day used, by kind and model', () => {
  const START = Date.UTC(2026, 9, 15, 9);
  const A_DAY_AND_A_MINUTE = 86_460_000;

  /** One ledger row from a worker, as `legs-usage.ts relayUsage` books it: the model that served it and its tool calls. */
  const served = (store: Store, o: { readonly taskId: string | null; readonly workerId: string; readonly model: string; readonly input: number; readonly cacheRead?: number; readonly toolCalls?: number | null }): void => {
    const row = store.addUsage({ taskId: o.taskId, workerId: o.workerId, path: 'worker', role: 'builder', input: o.input, output: 10, cacheRead: o.cacheRead ?? 0, cacheWrite: 0, costUsd: 0, model: o.model, toolCalls: o.toolCalls ?? null });
    if (!row.ok) throw row.error;
  };

  const used = (store: Store, filter: { readonly taskId?: string; readonly since?: number }): UsageTotals => {
    const u = usageOf(store, filter);
    if (!u.ok) throw u.error;
    return u.value;
  };

  it('keeps a failed leg, its retry and a cancelled leg under the task, each billed to the model that served it', () => {
    const store = freshStore();
    const filed = store.addTask('a task', 'implement');
    if (!filed.ok) throw filed.error;
    const id = filed.value;
    served(store, { taskId: id, workerId: 'agent-1', model: 'opus', input: 1000, toolCalls: 3 });
    store.updateTask(id, { state: 'failed' });
    served(store, { taskId: id, workerId: 'agent-2', model: 'sonnet', input: 400, cacheRead: 300, toolCalls: 0 });
    served(store, { taskId: id, workerId: 'agent-3', model: 'opus', input: 200 });
    store.updateTask(id, { state: 'killed' });
    served(store, { taskId: 'other', workerId: 'agent-4', model: 'opus', input: 9999 });
    const cost = taskCost(store, id);
    expect('failed' in cost.usage).toBe(false);
    if ('failed' in cost.usage) return;
    expect(cost.usage.turns).toBe(3);
    expect(cost.usage.tokens).toEqual({ input: 1600, output: 30, cacheRead: 300, cacheWrite: 0 });
    expect(cost.usage.byModel.map((m) => [m.model, m.input, m.turns])).toEqual([['opus', 1200, 2], ['sonnet', 400, 1]]);
    // The cancelled leg's tool calls were never counted: said apart from the retry's counted zero.
    expect(cost.usage.toolCalls).toEqual({ count: 3, measured: 2, rows: 3 });
    expect(cost.usage.cache).toEqual({ read: 300, inputSide: 1600, hitTurns: 1 });
    store.close();
  });

  // S158: the report screen said the task's usage under its cost, and the chat's `/report N` said none of it.
  it('says the same usage lines on the chat’s /report N as on the report screen', async () => {
    const store = freshStore();
    const report = JSON.stringify({ kind: 'report', summary: 'Added subtract.', confidence: 0.9, changes: [], decisions: [], findings: [], lessons: [], open_questions: [], done_when: [] });
    const said = async (id: string): Promise<{ readonly chat: readonly string[]; readonly screen: readonly string[] }> => {
      expect(fakeDone(store, id, { report }).ok).toBe(true);
      // The daemon's own answers to the two calls the screen makes (`handlers.ts`).
      const daemon: Pick<Client, 'call'> = { call: (method: string) => Promise.resolve(method === 'task.cost' ? ok(taskCost(store, id)) : method === 'board.list' ? mapErr(store.tasks(), (e) => e.message) : err(`unknown method: ${method}`)) };
      const view = await openedView(daemon, { kind: 'report', arg: id, at: 0 }, () => ({ now: 0 }));
      const chat = reportOf(store, id);
      // A report of nothing else ends on its usage: the lines under the heading are the whole section.
      return { chat: (chat.ok ? chat.value : chat.error).split('\nusage:\n')[1]?.split('\n') ?? [], screen: view?.kind === 'report' ? view.report.cost.usage : [] };
    };
    const indented = (lines: readonly string[]): readonly string[] => lines.map((l) => `  ${l}`);
    const filed = [store.addTask('a task', 'implement'), store.addTask('an unspent task', 'implement'), store.addTask('a tab you drive', 'implement')];
    const [used, unspent, driven] = filed.map((f) => (f.ok ? f.value : ''));
    // A tab you drive is your own CLI's and books no row (walk 6, 2026-11-29): its report says why, not "none".
    store.updateTask(driven ?? '', { room: 'session-1' });
    served(store, { taskId: used ?? '', workerId: 'agent-1', model: 'opus', input: 1000, cacheRead: 400, toolCalls: 3 });
    served(store, { taskId: used ?? '', workerId: 'agent-2', model: 'sonnet', input: 200 });
    const spent = await said(used ?? '');
    expect(spent.screen).toContain('3 tool calls over the 1 of 2 turns that counted them — 1 not measured');
    expect(spent.chat).toEqual(indented(spent.screen));
    for (const [id, line] of [[unspent, 'no usage recorded'], [driven, 'not counted — Briefy does not meter a tab you drive']] as const) {
      const none = await said(id ?? '');
      expect(none.screen).toEqual([line]);
      expect(none.chat).toEqual(indented(none.screen));
    }
    store.close();
  });

  it('says a ledger it could not read on the task, never a total of nothing', () => {
    const store = freshStore();
    store.close();
    const cost = taskCost(store, '1');
    expect('failed' in cost.usage && cost.usage.failed).toBeTruthy();
  });

  it('reconciles the day’s line with every task’s rows and the untasked ones over the same day, and leaves out yesterday', () => {
    onClock(START, (store) => {
      served(store, { taskId: 'a', workerId: 'agent-1', model: 'opus', input: 5000, toolCalls: 1 });
      const now = START + A_DAY_AND_A_MINUTE;
      vi.setSystemTime(now);
      served(store, { taskId: 'a', workerId: 'agent-1', model: 'opus', input: 100, toolCalls: 2 });
      served(store, { taskId: 'b', workerId: 'codex-1', model: 'gpt', input: 200, cacheRead: 150, toolCalls: 4 });
      served(store, { taskId: null, workerId: 'front', model: 'haiku', input: 30 });
      const since = dayStart(now);
      const day = used(store, { since });
      const parts = [used(store, { taskId: 'a', since }), used(store, { taskId: 'b', since })];
      const all = store.usage({ since });
      const untasked = all.ok ? all.value.filter((r) => r.taskId === null) : [];
      expect(day.turns).toBe(parts.reduce((n, u) => n + u.turns, 0) + untasked.length);
      expect(day.tokens.input).toBe(parts.reduce((n, u) => n + u.tokens.input, 0) + untasked.reduce((n, r) => n + r.input, 0));
      expect(day.tokens.input).toBe(330);
      expect(day.toolCalls).toEqual({ count: 6, measured: 2, rows: 3 });
      // The task's own total still holds yesterday's row: the day is a filter on the ledger, never a second one.
      expect(used(store, { taskId: 'a' }).tokens.input).toBe(5100);
      const text = usageText({ store }, now).split('\n');
      expect(text[0]).toBe(`usage today (last 24 h): ${usageLines(day)[0] ?? ''}`);
      expect(text).toContain(`  ${usageLines(day)[1] ?? ''}`);
      expect(usageText({ store }, now)).toBe(usageText({ store }, now));
    });
  });

  it('says a day with nothing used, and an unrecorded baseline, in words', () => {
    const store = freshStore();
    const text = usageText({ store }, Date.now()).split('\n');
    expect(text[0]).toBe('usage today (last 24 h): no usage recorded');
    expect(text[1]).toBe("baseline: unavailable — the owner's dated baseline is not recorded");
    expect(text.slice(2).every((l) => l.includes(': unavailable — ') && l.includes('baseline: unavailable — no baseline'))).toBe(true);
    store.close();
  });

  it('measures merged changes, small fixes, handovers and Codex caching off what the store records, and nothing else', () => {
    onClock(START, (store) => {
      const merged = store.addTask('a change', 'implement');
      const small = store.addTask('fix a typo\n\nSpec:\nSize: small', 'implement');
      if (!merged.ok || !small.ok) throw new Error('filed');
      store.updateTask(merged.value, { state: 'merged' });
      expect(fakeDone(store, small.value).ok).toBe(true);
      served(store, { taskId: merged.value, workerId: 'agent-1', model: 'opus', input: 3000 });
      served(store, { taskId: small.value, workerId: 'codex-2', model: 'gpt', input: 1000, cacheRead: 400 });
      expect(store.appendEvent({ type: 'worker.rotated', taskId: merged.value, from: 'agent-1', to: 'agent-3', contextTokens: 1, seq: 1, at: START }).ok).toBe(true);
      const m = measuredSamples(store, dayStart(START + 1));
      expect(m.mergedChange).toEqual({ total: spentTokens(store, { taskId: merged.value }), of: 1 });
      expect(m.smallFix).toEqual({ total: spentTokens(store, { taskId: small.value }), of: 1 });
      expect(m.handover).toEqual({ total: 1, of: 2 });
      expect(m.codexCache).toEqual({ total: 400, of: 1000 });
      expect('unavailable' in m.unrelatedRed).toBe(true);
      // A day before any of it: every sample unavailable, with why — never a zero.
      const before = measuredSamples(store, START + A_DAY_AND_A_MINUTE);
      expect(Object.values(before).every((x) => 'unavailable' in x)).toBe(true);
    });
  });

  // Review of #448: a task merged last week and touched today was a merged change of today's sample, at its whole
  // ledger — last week's spend said as the last 24 h.
  it('counts a task where it spent in the period, and only what it spent in it', () => {
    onClock(START, (store) => {
      const old = store.addTask('merged last week', 'implement');
      const back = store.addTask('merged, then reviewed again', 'implement');
      if (!old.ok || !back.ok) throw new Error('filed');
      store.updateTask(old.value, { state: 'merged' });
      store.updateTask(back.value, { state: 'merged' });
      served(store, { taskId: old.value, workerId: 'agent-1', model: 'opus', input: 9000 });
      served(store, { taskId: back.value, workerId: 'agent-2', model: 'opus', input: 9000 });
      const now = START + A_DAY_AND_A_MINUTE;
      vi.setSystemTime(now);
      store.updateTask(old.value, { name: 'touched today' });
      served(store, { taskId: back.value, workerId: 'agent-3', model: 'opus', input: 500 });
      const since = dayStart(now);
      expect(measuredSamples(store, since).mergedChange).toEqual({ total: spentTokens(store, { taskId: back.value, since }), of: 1 });
      expect(spentTokens(store, { taskId: back.value, since })).toBe(500);
    });
  });
});

// S115, the owner's day of 2026-10-15: every role on a plan, the key's $1.00 in four hours, and the day held each new
// worker — on $182 of the key's spend from before the move against $50, then on 32252k plan tokens against 32000k.
describe('worker allowance evidence', () => {
  it.each(EXCLUSIVE_INPUT_WORKERS.map((adapter) => `${adapter}-1`))('holds incomplete exclusive-input cache usage from %s', (workerId) => {
    const store = freshStore();
    try {
      store.ensureTask('1', 'worker work', 'implement');
      const saved = store.addUsage({ taskId: '1', workerId, path: 'worker', role: 'builder', input: 10, output: 2, cacheRead: 0, cacheWrite: 0, cacheKnown: false, costUsd: 0 });
      expect(saved.ok).toBe(true);
      const rows = store.usage({ taskId: '1' });
      expect(rows).toMatchObject({ ok: true, value: [{ input: 10, output: 2, cacheKnown: false }] });
      expect(overDay(store, BUDGET.perDayUsd, Date.now())).toContain(`worker ${workerId} has incomplete cache usage`);
      const usage = usageOf(store, { taskId: '1' });
      expect(usage).toMatchObject({ ok: true, value: { tokens: { input: 10, output: 2 }, incomplete: 'cache counts are unknown for some recorded usage' } });
    } finally { store.close(); }
  });

  it('refuses a resume and watch initialization rather than resetting unreadable lifetime spend', () => {
    const store = freshStore(), id = 'ledger-held';
    store.ensureTask(id, 'saved work', 'implement');
    store.updateTask(id, { state: 'paused', legs: 4, tokensSpent: 1234 });
    const row = store.task(id); if (!row.ok || row.value === null) throw new Error('missing saved task');
    const read = vi.spyOn(store, 'usage').mockReturnValue(err(new Error('saved history unavailable')));
    const options = { store, limits: () => ({ legs: 12 }) };
    try {
      expect(overBudget(options, row.value)).toContain('spend allowance unavailable: saved history unavailable');
      expect(taskWatch(options, id)).toEqual(err(new Error('saved history unavailable')));
      expect(store.task(id)).toEqual(row);
    } finally { read.mockRestore(); store.close(); }
  });

  it('holds known unresolved native usage, but counts known input without a cache discount when only cache is unknown', () => {
    const store = freshStore();
    const issues = vi.spyOn(store, 'nativeUsageIssues').mockReturnValue(ok(['missing native total']));
    try {
      expect(overDay(store, BUDGET.perDayUsd, Date.now(), ['codex'])).toContain('native usage is incomplete: missing native total');
      // Unknown turn counts remain visible; reservation admission carries their held tokens separately.
      for (const issue of [NATIVE_USAGE_UNREPORTED, NATIVE_USAGE_BASELINE, NATIVE_USAGE_BOUNDARY]) {
        issues.mockReturnValue(ok([issue]));
        expect(overDay(store, BUDGET.perDayUsd, Date.now(), ['codex'])).toBe('');
        const shown = usageOf(store, {});
        expect(shown.ok ? shown.value.incomplete : '').toContain(issue);
      }
      issues.mockReturnValue(ok([NATIVE_USAGE_UNREPORTED, 'missing native total']));
      expect(overDay(store, BUDGET.perDayUsd, Date.now(), ['codex'])).toContain('native usage is incomplete: missing native total;');
      issues.mockReturnValue(ok([]));
      const input = KILL.maxTaskTokens + 10;
      store.ensureTask('1', 'native work', 'implement');
      const saved = store.recordNativeUsage({ attribution: { taskId: '1', workerId: 'codex-1', path: 'worker', role: 'builder' }, observation: nativeObservation(input, { total: { ...nativeTokens(input), cachedInputTokens: 0, cacheKnown: false }, before: { ...nativeTokens(0), cacheKnown: false } }) });
      expect(saved.ok).toBe(true);
      expect(store.usage({ taskId: '1' })).toMatchObject({ ok: true, value: [{ input, cacheRead: 0, cacheWrite: 0, cacheKnown: false }] });
      const row = store.task('1'); if (!row.ok || row.value === null) throw new Error('missing native task');
      expect(overBudget({ store, limits: () => ({ legs: 12 }) }, row.value)).toContain(`${String(input)} of its ${String(KILL.maxTaskTokens)} weighted tokens`);
      expect(overDay(store, BUDGET.perDayUsd, Date.now(), ['codex'])).toBe('');
    } finally { issues.mockRestore(); store.close(); }
  });
});

// The plan, "Budget and context" (2026-11-16 audit): a new child task does not create a fresh allowance. A heal the probe
// files is charged to the request that found it, so the two spend that request's allowance (`request-room.ts`); each
// keeps its own task caps, which bound one task's run, not what a request costs.
describe('a heal’s allowance', () => {
  const HEAL_LINE = 'Fix main: it is red at bbbbbbbb (after "a push"). Make it green again with the smallest change that does it:';
  const options = (store: Store) => ({ store, limits: () => ({ legs: KILL.maxLegs }) });
  const rowOf = (store: Store, id: string) => {
    const row = store.task(id);
    if (!row.ok || row.value === null) throw new Error(`missing task #${id}`);
    return row.value;
  };
  /** A task, and a heal it found, charged to its request or not; `legs` the finder has run. */
  const found = (store: Store, o: { readonly charged: boolean; readonly legs: number }): { readonly finder: string; readonly heal: string } => {
    const finder = store.addTask('a task', 'implement'), heal = store.addTask(HEAL_LINE, 'implement');
    if (!finder.ok || !heal.ok) throw new Error('not filed');
    store.updateTask(finder.value, { legs: o.legs });
    if (o.charged) expect(chargeToFinder(store, heal.value, { taskId: finder.value, repo: '/r' })).toEqual(ok(undefined));
    return { finder: finder.value, heal: heal.value };
  };

  // A heal's own caps are its own runaway guards; what it spends is its finder's request's (`request-room.ts`).
  it.each([true, false])('holds a heal at its own caps, never at the legs its finder ran: charged %s', (charged) => {
    const store = freshStore();
    try {
      const { heal } = found(store, { charged, legs: KILL.maxLegs });
      expect(overBudget(options(store), rowOf(store, heal))).toBe('');
    } finally { store.close(); }
  });

  it('counts a heal’s spend in its finder’s request, not on its finder’s task', () => {
    const store = freshStore();
    try {
      const { finder, heal } = found(store, { charged: true, legs: 3 });
      billed(store, { taskId: heal, workerId: 'builder', role: 'builder', costUsd: 0, input: KILL.maxTaskTokens });
      expect(overBudget(options(store), rowOf(store, finder))).toBe('');
      expect(requestLines(store, { kind: 'task', id: finder })).toEqual([`its request so far: ${humanTokens(KILL.maxTaskTokens)} weighted tokens over 2 tasks and the calls made for it`]);
    } finally { store.close(); }
  });
});

describe('the day a plan spawn is held against', () => {
  const KEY_DAY = 50;
  const ON_PLANS = ['codex'];

  it('holds no plan work on a day of large plan tokens: a dollar rule puts no token line on it', () => {
    const store = freshStore();
    billed(store, { taskId: '313', workerId: 'codex-1', role: 'builder', costUsd: 0, input: BUDGET.perDayTokens * 5 });
    expect(overDay(store, BUDGET.perDayUsd, Date.now(), ON_PLANS)).toBe('');
    store.close();
  });

  it('holds a key day over its dollars exactly as before', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'raw-openai-1', role: 'builder', costUsd: 60 });
    expect(overDay(store, KEY_DAY, Date.now())).toBe('$60.00 spent today, of a $50 daily ceiling');
    store.close();
  });

  it('does not hold a plan worker on a key’s earlier spend, the chat’s included', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'raw-openai-1', role: 'builder', costUsd: 181 });
    billed(store, { taskId: null, workerId: 'front', role: '', costUsd: 1 });
    expect(overDay(store, KEY_DAY, Date.now(), ON_PLANS)).toBe('');
    // …and the same day still holds work that can bill the key.
    expect(overDay(store, KEY_DAY, Date.now())).toBe('$182.00 spent today, of a $50 daily ceiling');
    store.close();
  });

  it('holds a plan spawn on its own workers’ extra usage, which is billed money', () => {
    const store = freshStore();
    billed(store, { taskId: '1', workerId: 'codex-2', role: 'builder', costUsd: 60 });
    expect(overDay(store, KEY_DAY, Date.now(), ON_PLANS)).toBe('$60.00 spent today, of a $50 daily ceiling');
    store.close();
  });
});

// Two starts that each read the day's remainder both fitted under it. The claim is written before dispatch, in the
// store, so the second start, a restart and a lost worker all meet the first one's share.
describe('the day’s key tokens, reserved before dispatch', () => {
  const DAY = BUDGET.perDayTokens;
  const LEFT = 2_000_000;
  const onKey = (store: Store, taskId: string | null, input: number): void => {
    const row = store.addUsage({ taskId, workerId: 'raw-openai-1', path: 'worker', role: 'builder', input, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    if (!row.ok) throw row.error;
  };
  const claim = (store: Store, taskId: string): { readonly held: string; readonly id: number | null } => {
    const made = reserveDayTokens(store, reservationIdentity(store, taskId), BUDGET.perDayUsd, Date.now());
    if (!made.ok) throw made.error;
    return made.value;
  };
  const open = (store: Store): readonly { readonly taskId: string; readonly tokens: number }[] => {
    const rows = store.spendReservations();
    if (!rows.ok) throw rows.error;
    return rows.value.map((r) => ({ taskId: r.taskId, tokens: r.tokens }));
  };
  /** A day with `LEFT` of its key tokens unspent, and task `a` holding all of it. */
  const firstHolds = (store: Store): number => {
    onKey(store, null, DAY - LEFT);
    const a = claim(store, 'a');
    if (a.id === null) throw new Error(`a was held: ${a.held}`);
    return a.id;
  };

  const withFreshReservationStore = (check: (store: Store) => void): void => {
    const store = freshStore();
    try { check(store); } finally { store.close(); }
  };

  it('gives two dispatches no more than the day has left between them', () => {
    const store = freshStore();
    try {
      firstHolds(store);
      const b = claim(store, 'b');
      expect(b.id).toBeNull();
      expect(b.held).toContain('6000000 tokens spent and 2000000 reserved by unresolved dispatches');
      expect(b.held).toContain('advisory');
      expect(open(store)).toEqual([{ taskId: 'a', tokens: LEFT }]);
      expect(open(store).reduce((n, r) => n + r.tokens, 0)).toBeLessThanOrEqual(LEFT);
    } finally { store.close(); }
  });

  it('bounds a claim by the task’s own budget, and gives a later leg the same claim', () => {
    withFreshReservationStore((store) => {
      const first = claim(store, 'a');
      expect(open(store)).toEqual([{ taskId: 'a', tokens: KILL.maxTaskTokens }]);
      expect(claim(store, 'a')).toEqual(first);
      expect(open(store)).toHaveLength(1);
    });
  });

  it('keeps a reservation across a restart: no room for another task, no second allowance for its own', () => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-reserve-')), path = join(dir, 'store.db');
    try {
      const before = freshStore(path);
      const id = firstHolds(before);
      before.close();
      const after = freshStore(path);
      try {
        expect(open(after)).toEqual([{ taskId: 'a', tokens: LEFT }]);
        expect(claim(after, 'b').id).toBeNull();
        expect(claim(after, 'a')).toEqual({ held: '', id });
        expect(open(after)).toHaveLength(1);
      } finally { after.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('never credits a predecessor ledger row to a new dispatch', () => {
    const store = freshStore();
    try {
      firstHolds(store);
      onKey(store, 'a', 500_000);
      expect(claim(store, 'b').held).toContain('2000000 reserved');
      expect(settleReservation(store, reservationIdentity(store, 'a'))).toBe(false);
    } finally { store.close(); }
  });

  it('settles a durably installed and closed zero-call producer exactly once', () => {
    const store = freshStore();
    try {
      firstHolds(store);
      const identity = reservationIdentity(store, 'a');
      expect(settleReservation(store, identity)).toBe(false);
      closedProducer(store, identity);
      expect(settleReservation(store, identity)).toBe(true);
      expect(settleReservation(store, identity)).toBe(false);
      expect(open(store)).toEqual([]);
      expect(claim(store, 'b').held).toBe('');
    } finally { store.close(); }
  });

  it('refuses a same-task replacement and revalidates the original grant', () => {
    withFreshReservationStore((store) => {
      firstHolds(store);
      const identity = reservationIdentity(store, 'a');
      const replacement = reserveDayTokens(store, { ...identity, dispatchId: 'replacement' }, BUDGET.perDayUsd, Date.now());
      expect(replacement.ok && replacement.value.held).toContain('prior dispatch');
      onKey(store, null, LEFT);
      expect(claim(store, 'a').id).toBeNull();
      expect(open(store)).toHaveLength(1);
    });
  });

  it('refuses zero allowance even without another reservation', () => {
    const store = freshStore();
    try {
      onKey(store, null, DAY);
      expect(claim(store, 'a').id).toBeNull();
      expect(open(store)).toEqual([]);
    } finally { store.close(); }
  });

  it('keeps an unresolved reservation past the day boundary', () => {
    const store = freshStore();
    try {
      firstHolds(store);
      const later = reserveDayTokens(store, reservationIdentity(store, 'b'), BUDGET.perDayUsd / 4, Date.now() + 86_400_001);
      expect(later.ok && later.value.id).toBeNull();
      expect(open(store)).toEqual([{ taskId: 'a', tokens: LEFT }]);
    } finally { store.close(); }
  });

  it('refuses to reserve from a ledger it cannot read', () => {
    const store = freshStore();
    const read = vi.spyOn(store, 'usage').mockReturnValue(err(new Error('saved history unavailable')));
    try {
      expect(reserveDayTokens(store, reservationIdentity(store, 'a'), BUDGET.perDayUsd, Date.now())).toEqual(err(new Error('saved history unavailable')));
      read.mockRestore();
      expect(open(store)).toEqual([]);
    } finally { read.mockRestore(); store.close(); }
  });
});

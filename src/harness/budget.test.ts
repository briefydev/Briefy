// The task token budget bounds what a task spends (R20 pass 8, B6). A worker reports two numbers on one usage
// event — the size of its last request, which the gauge rotates on, and what the turn spent, which the budget
// sums — and the runner must hand the budget the second. Summed as context, a task on a 200k window could never
// reach it: a twelve-leg cap always fired first.
//
// And what a task spends is what is *paid for* (row 19, 2026-09-16). A worker re-reads its whole context from the
// cache on every tool turn, and the vendor bills that read at a fraction of an uncached token — so a budget that
// counted the read at full weight killed a healthy 50k-context worker after seventy honest turns: "3488179 tokens
// spent: over the task budget", for tokens a tenth of which were paid for.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { KILL } from '../core/budgets.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import type { Stamped } from '../core/events.js';
import { adapterOf, observe, reportWith, rowOf, toolEvent, type WorkerEvent } from '../evals/kit.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { emptyCheckpoint } from '../workers/report.js';
import { SCRIPTED } from '../evals/scripted.js';
import { gitIn } from '../workers/fixture.js';
import { codexUsage } from '../providers/codex-thread.js';
import { cachedInputRatio, pricedIds } from '../providers/models.js';
import type { Usage } from '../providers/types.js';
import { goOn } from './restart.js';
import { err } from '../core/result.js';
import * as completionRequest from './task-completion.js';
import { spentOf, TESTER_LEG } from './spend.js';
import { createWatch, type Spent } from './watch.js';
import { parseCheckpoint } from './legs.js';
import { CARRIES_WHOLE, mayHandOn } from './goal-block.js';
import { reclaimSpent } from './reclaim.js';
import { fakeDone } from './completion-fixture.js';
import { admittedRequest } from './request-room.js';

const CONTEXT = 1_000;

/** One leg that spent just over the task's budget on requests that were each small — every token of it fresh
 *  input, which no vendor discounts, so the sum is the sum whatever the model. */
const spender = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve({ type: 'usage', usage: { input: KILL.maxTaskTokens + 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0, window: null, model: null } satisfies WorkerEvent);
      yield reportWith('did a thing', []);
    },
  SCRIPTED,
);

/** The spender, having written a file it never committed: what #250 left at its cap (S110). */
const leaver = adapterOf(
  (o) =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      await writeFile(join(o.cwd, 'LEFT.md'), 'work never committed\n');
      yield { type: 'usage', usage: { input: KILL.maxTaskTokens + 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0, window: null, model: null } satisfies WorkerEvent;
      yield reportWith('did a thing', []);
    },
  SCRIPTED,
);

/** #250 itself (S110): a file written and a checkpoint taken every leg, nothing committed, until the leg after the
 *  cap. Every input it was given is kept, so the cap's warning is read where it lands. `spend`: the fresh input each
 *  leg reads, none by default — a run that spends nothing never ends, so only a run refused before its first turn
 *  leaves it at none; `closeSpend`: what the closing turn reads, the same by default. */
/** A worker that keeps every input it is sent and answers each with `answer`. */
const keeping = (sent: string[], answer: (input: string) => WorkerEvent): WorkerAdapter =>
  adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    yield await Promise.resolve(answer(input));
  });

/** Task 1's earlier runs, staged: `legs` on its row, and room in its request at ten task caps, so the task's own
 *  budget is what stops it. */
const staged = (b: Awaited<ReturnType<typeof observe>>['b'], legs: number): void => {
  expect(admittedRequest(b.store, '1', { taskRequestTokens: 10 * KILL.maxTaskTokens, goalRequestTokens: 10 * KILL.maxTaskTokens }).ok).toBe(true);
  b.store.updateTask('1', { legs });
};

const capped = (sent: string[], spend = 0, missingClose = false, closeSpend = spend): WorkerAdapter =>
  adapterOf(
    (o) =>
      async function* send(input: string): AsyncGenerator<WorkerEvent> {
        sent.push(input);
        await writeFile(join(o.cwd, `LEG-${String(sent.length)}.md`), 'work never committed\n');
        const used = input.includes('return a checkpoint') ? closeSpend : spend;
        if (used > 0) yield { type: 'usage', usage: { input: used, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: CONTEXT, costUsd: 0, window: null, model: null } satisfies WorkerEvent;
        if (missingClose && input.includes('return a checkpoint')) return;
        yield { type: 'output', output: emptyCheckpoint({ goal: 'do a thing', remaining: ['the rest of it'] }) } satisfies WorkerEvent;
      },
    SCRIPTED,
  );

/** The owner's task #73: seventy tool turns, each 2k of fresh input over a 50k context read back from the cache and
 *  1k written to it, on a model the price table knows — its cheapest rung, named without spelling it (R18). */
const TURNS = 70;
const HONEST_TURN: Usage = { input: 2_000, output: 200, cacheRead: 50_000, cacheWrite: 1_000 };
const HONEST_CONTEXT = HONEST_TURN.input + HONEST_TURN.cacheRead + HONEST_TURN.cacheWrite;
const PRICED = pricedIds()[0] ?? '';
const honest = adapterOf(
  () =>
    async function* send(): AsyncGenerator<WorkerEvent> {
      for (let i = 0; i < TURNS; i += 1) yield await Promise.resolve({ type: 'usage', usage: HONEST_TURN, contextTokens: HONEST_CONTEXT, costUsd: 0, window: null, model: PRICED } satisfies WorkerEvent);
      yield reportWith('did a thing', []);
    },
  SCRIPTED,
);

/** One task, start to finish, on the given worker: how it ended, and everything the bus saw. */
const ran = async (adapter: WorkerAdapter): Promise<{ readonly ended: string; readonly seen: readonly Stamped[] }> => {
  const { b, seen } = await observe(adapter);
  if (!b.runner) throw new Error('no runner');
  const outcome = await b.runner.run('1', 'do a thing', 'implement');
  await b.stop();
  return { ended: outcome.ok ? 'done' : outcome.error, seen };
};

/** One task killed on the given worker: its failure, and the commit its branch ended on — how many commits it is
 *  beyond the base, which branch holds it, and the files it holds. */
const kept = async (adapter: WorkerAdapter): Promise<{ readonly error: string; readonly sha: string; readonly own: string; readonly on: string; readonly files: string; readonly checkpoint: string | null | undefined; readonly dirty: string }> => {
  const { b, seen } = await observe(adapter);
  const outcome = await b.runner?.run('1', 'do a thing', 'implement');
  const started = seen.find((e) => e.type === 'task.started');
  const cwd = started?.type === 'task.started' ? started.cwd : '';
  const sha = gitIn(cwd, ['rev-parse', 'HEAD']);
  const own = gitIn(cwd, ['rev-list', '--count', `${rowOf(b, '1')?.base ?? ''}..${sha}`]);
  const on = gitIn(cwd, ['for-each-ref', '--contains', sha, '--format=%(refname:short)', 'refs/heads']);
  const files = gitIn(cwd, ['show', '--name-only', '--format=', sha]);
  const checkpoint = rowOf(b, '1')?.checkpoint;
  const dirty = gitIn(cwd, ['status', '--porcelain']);
  await b.stop();
  return { error: outcome?.ok === false ? outcome.error : '', sha, own, on, files, checkpoint, dirty };
};

const remainderOf = (store: Store): Promise<TaskRow> => vi.waitFor(() => {
  const rows = taskRows(store).filter((row) => row.id !== '1');
  expect(rows).toHaveLength(1);
  const next = rows[0];
  if (next === undefined) throw new Error('no remainder task');
  return next;
});

const watchedSpend = async () => {
  const sent: string[] = [];
  const { b } = await observe(capped(sent));
  return { b, sent, refused: async () => {
    const outcome = await b.runner?.run('1', 'do a thing', 'implement');
    expect(outcome?.ok).toBe(false);
    return outcome?.ok === false ? outcome.error : '';
  } };
};

describe('the task token budget', () => {
  it.each(['day', 'lifetime'] as const)('starts no worker turn when the %s ledger cannot be read', async (scope) => {
    const { b, sent, refused } = await watchedSpend();
    const original = b.store.usage.bind(b.store);
    const read = vi.spyOn(b.store, 'usage').mockImplementation((filter) => scope === 'day' || filter.taskId !== undefined ? err(new Error('ledger unavailable')) : original(filter));
    try {
      const failure = await refused();
      expect(failure).toContain('spend allowance unavailable');
      expect(sent).toHaveLength(0);
    } finally { read.mockRestore(); await b.stop(); }
  });

  it('dispatches no turn when spend changes after preparation and before send', async () => {
    const { b, sent, refused } = await watchedSpend();
    const original = completionRequest.turnRequest;
    const changed = vi.spyOn(completionRequest, 'turnRequest').mockImplementationOnce((...args) => {
      const prepared = original(...args);
      expect(b.store.addUsage({ taskId: '1', workerId: `${SCRIPTED.id}-1`, path: 'worker', role: 'builder', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 100 }).ok).toBe(true);
      return prepared;
    });
    try {
      const failure = await refused();
      expect(changed).toHaveBeenCalledOnce();
      expect(sent).toHaveLength(0);
      expect(rowOf(b, '1')?.legs ?? 0).toBe(0);
      expect(rowOf(b, '1')?.state).toBe('paused');
      expect(failure).toContain('day’s ceiling');
    } finally { changed.mockRestore(); await b.stop(); }
  });

  it('kills a task whose legs spent past it, though no request’s context came near', async () => {
    const { ended, seen } = await ran(spender);
    expect(ended).toContain('over the task budget');
    expect(seen.some((e) => e.type === 'task.alert' && e.kind === 'kill' && e.detail.includes(String(KILL.maxTaskTokens + 1)))).toBe(true);
  });

  it('keeps what the killed task left uncommitted as one commit on its own branch, and names it in the failure (S110)', async () => {
    const k = await kept(leaver);
    expect(k.error).toContain(`kept as ${k.sha.slice(0, 8)} on its branch`);
    expect([k.files, k.on]).toEqual(['LEFT.md', 'feat/do-thing']);
  });

  // Store evidence supplied by the owner: #3414 (g231, gpt-6.1-sol) was killed at 11:23,
  // 13 legs and 3.01M weighted tokens, and its uncommitted work was not kept.
  // Supplied store evidence, all codex-native gpt-6.1-sol, in two days: #3162 (g222, 9 legs, 3.02M),
  // #3204 (g222, 8 legs, 3.09M), #3294 (g152, 12 legs, 3.00M), #3387 (g230, 11 legs, 3.20M).
  // Each said "killed: … weighted tokens spent: over the task budget"; 5% is a price weight, not a hit rate.
  it.each([
    { cap: 'token budget', spend: 500_000, missingClose: false, turns: 5 },
    { cap: 'token budget without a closing checkpoint', spend: 500_000, missingClose: true, turns: 5 },
  ])('commits and hands remaining work on near the $cap', async ({ spend, missingClose, turns }) => {
    const sent: string[] = [];
    const k = await kept(capped(sent, spend, missingClose));
    expect(k.error).toContain('handed on near its task cap');
    expect(k.error).toContain(`kept as ${k.sha.slice(0, 8)} on its branch`);
    expect([k.own, k.on, sent.length, k.files.split('\n').length, k.dirty]).toEqual(['1', 'feat/do-thing', turns, turns, '']);
    expect(sent.at(-1)).toContain('return a checkpoint');
    expect(parseCheckpoint(k.checkpoint ?? null)?.remaining).toContain('the rest of it');
  });

  it('tells the worker to save its files in the input after its tokens come within two legs of the budget, and not before (S110)', async () => {
    const sent: string[] = [];
    const SPEND = 500_000;
    const { b } = await observe(capped(sent, SPEND));
    await b.runner?.run('1', 'do a thing', 'implement');
    await b.stop();
    const warned = sent.map((input) => input.includes('save what you have to disk now'));
    // Input n follows n legs: the first that may carry it follows the leg that left `capWarnLegs` legs' worth of tokens.
    const at = KILL.maxTaskTokens / SPEND - KILL.capWarnLegs;
    expect(warned.length).toBe(at + 1);
    expect(warned.slice(0, at)).not.toContain(true);
    expect(warned.slice(at)).not.toContain(false);
  });

  it('does not resume a task whose remainder was handed on before its hard cap', async () => {
    const sent: string[] = [];
    const { b } = await observe(capped(sent, 500_000));
    if (!b.runner) throw new Error('no runner');
    await b.runner.run('1', 'do a thing', 'implement');
    const next = await remainderOf(b.store);
    const resumable = b.runner.resumable('1');
    const resumed = await b.runner.resume('1');
    expect(fakeDone(b.store, next.id).ok).toBe(true);
    const completed = b.runner.resumable('1');
    await b.stop();
    expect(resumable.ok ? '' : resumable.error).toContain('handed on near its task cap');
    expect(resumed.ok ? '' : resumed.error).toContain(`/resume ${next.id}`);
    expect(resumed.ok ? '' : resumed.error).not.toContain('/plan what is left');
    expect(completed.ok ? '' : completed.error).toContain(`/report ${next.id}`);
    expect(completed.ok ? '' : completed.error).not.toContain(`/resume ${next.id}`);
    expect(sent).toHaveLength(5);
  });

  it('files a standalone near-cap remainder once with its committed starting point', async () => {
    const sent: string[] = [];
    const { b, seen } = await observe(capped(sent, 500_000));
    try {
      await b.runner?.run('1', 'do a thing\nConstraint: preserve the public interface', 'implement');
      const next = await remainderOf(b.store);
      await reclaimSpent(b.store, b.repo);
      const source = rowOf(b, '1');
      if (!source?.branch) throw new Error('missing source task branch');
      expect(source.worktree).toBe('');
      const head = gitIn(b.repo, ['rev-parse', source.branch]);
      expect(next).toMatchObject({ goalId: null, base: head });
      // Filed is not enough: nothing else starts a row of no goal, so the rest must be started where it is filed.
      // Its start cuts a checkout from the commit it carries on first, which can pass vitest's 1 s default wait.
      const continuationBranch = await vi.waitFor(() => {
        const starts = seen.filter((e) => e.type === 'task.started' && e.taskId === next.id);
        expect(starts).toHaveLength(1);
        const row = rowOf(b, next.id);
        if (!row?.branch) throw new Error('missing continuation task branch');
        return row.branch;
      }, { timeout: 15_000 });
      expect(next.brief).toContain('the rest of it');
      expect(next.brief).toContain('preserve the public interface');
      expect(next.brief).toContain('Carries on task #1');
      // The rest is smaller than the task it carries on: near its own cap it hands on again, until `KILL.handOns`.
      expect(next.brief).not.toContain(CARRIES_WHOLE);
      expect(mayHandOn(taskRows(b.store), next)).toBe(true);
      // Started where it was filed, its branch is cut from the commit it carries on, never from main.
      expect(gitIn(b.repo, ['merge-base', head, continuationBranch])).toBe(head);
      b.bus.emit({ type: 'task.failed', taskId: '1', message: source.summary });
      await vi.waitFor(() => {
        expect(seen.filter((e) => e.type === 'task.created' && e.taskId === next.id)).toHaveLength(1);
      });
      expect(taskRows(b.store).filter((row) => row.brief.includes('Carries on task #1'))).toHaveLength(1);
    } finally {
      await b.stop();
    }
  });

  // The review of the near-cap hand-off: a closing turn that crossed the budget as it committed ended `killed:`, as a
  // hard stop does, and a task of no goal ended so had its checkpoint and commits but no fresh task for its rest.
  it('files the rest of a standalone task whose closing turn crossed its token budget', async () => {
    const sent: string[] = [];
    const { b } = await observe(capped(sent, 500_000, false, 1_500_000));
    try {
      const outcome = await b.runner?.run('1', 'do a thing', 'implement');
      const error = outcome?.ok === false ? outcome.error : '';
      expect(error).toMatch(/^handed on near its task cap — \d+ weighted tokens spent: over the task budget/u);
      const next = await remainderOf(b.store);
      expect(next).toMatchObject({ state: 'queued', goalId: null });
      expect(next.brief).toContain('Carries on task #1');
      expect(next.brief).toContain('the rest of it');
      expect(sent.at(-1)).toContain('return a checkpoint');
    } finally {
      await b.stop();
    }
  });

  it('warns a resumed worker before its first leg so it can finish within its remaining cap', async () => {
    const sent: string[] = [];
    const adapter = keeping(sent, (input) => (input.includes('save what you have to disk now')
      ? reportWith('did a thing', [])
      : { type: 'output', output: emptyCheckpoint({ goal: 'do a thing', remaining: ['finish the work'] }) }));
    const { b } = await observe(adapter);
    const task = 'finish the remaining work';
    b.store.ensureTask('1', task, 'implement');
    // Four legs spent two thirds of its budget: what is left lasts two legs more at that rate.
    const LEGS_BEFORE = 4;
    staged(b, LEGS_BEFORE);
    b.store.addUsage({ taskId: '1', workerId: 'scripted-1', path: 'worker', role: 'builder', input: (KILL.maxTaskTokens * 2) / 3, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    const outcome = await b.runner?.run('1', task, 'implement');
    const legs = rowOf(b, '1')?.legs;
    await b.stop();
    expect(outcome?.ok === true ? 'done' : outcome?.error).toBe('done');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('save what you have to disk now');
    expect(legs).toBe(LEGS_BEFORE + 1);
  });

  // Owner, 2026-12-13: only money stops a task's work. Thirteen legs, each checkpoint naming the same failed attempt
  // again, used to be killed twice over — stuck three times on one failure, and past a twelve-leg cap.
  it('runs a task past thirteen legs that keep naming the same failure, to its report', async () => {
    const LEGS = 13;
    const sent: string[] = [];
    const adapter = keeping(sent, () => {
      // Every other checkpoint drops the attempt, so each one after names it as new again.
      const failed = sent.length % 2 === 1 ? ['tests time out'] : [];
      return sent.length > LEGS ? reportWith('did a thing', []) : { type: 'output', output: { ...emptyCheckpoint({ goal: 'do a thing', remaining: ['the rest of it'] }), failed_attempts: failed } };
    });
    const { ended, seen } = await ran(adapter);
    expect([ended, sent.length]).toEqual(['done', LEGS + 1]);
    expect(seen.filter((e) => e.type === 'task.alert' && e.kind === 'kill')).toHaveLength(0);
  });

  // Dependable, part 15 (2026-10-28): every run began a fresh watch, so a resume, a restart or a re-placement gave a
  // task 12 more legs and 3M more tokens — #2300 ran 43 legs and 88M over 26 resumes and was never stopped. The caps
  // are the task's: a run starts from the legs on its row and the tokens on its ledger, the tester's leg not among them.
  it('holds a resumed task to the legs and tokens its earlier runs spent', async () => {
    const SPENT_BEFORE = 2_900_000;
    const LEGS_BEFORE = 11;
    const resumed = async (spend: number): Promise<{ readonly error: string; readonly ran: number; readonly legs: number | undefined; readonly tokens: number | undefined }> => {
      const sent: string[] = [];
      const { b } = await observe(capped(sent, spend));
      b.store.ensureTask('1', 'do a thing', 'implement');
      // Its staged history, 2.9M of legs and a 3M tester's leg, is more than a lone request's allowance holds.
      staged(b, LEGS_BEFORE);
      const booked = { taskId: '1', workerId: 'scripted-1', path: 'worker', output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
      b.store.addUsage({ ...booked, role: 'builder', input: SPENT_BEFORE });
      b.store.addUsage({ ...booked, role: TESTER_LEG, input: KILL.maxTaskTokens });
      const outcome = await b.runner?.run('1', 'do a thing', 'implement');
      const { legs, tokensSpent: tokens } = rowOf(b, '1') ?? {};
      await b.stop();
      return { error: outcome?.ok === false ? outcome.error : '', ran: sent.length, legs, tokens };
    };
    // 2.9M over 11 legs before: what is left lasts under two legs at that rate, so the 12th closes the task and hands its
    // checkpoint on, with no 13th leg.
    const atCap = await resumed(0);
    expect(atCap.error).toContain('handed on near its task cap');
    expect([atCap.ran, atCap.legs]).toEqual([1, LEGS_BEFORE + 1]);
    // 2.9M weighted before: the first leg that spends 200k more is past the 3M budget — and the row the board reads
    // says the watch's own lifetime total, the earlier runs' tokens in it and the tester's not.
    const overBudget = await resumed(200_000);
    expect(overBudget.error).toContain('weighted tokens spent: over the task budget');
    expect([overBudget.ran, overBudget.legs, overBudget.tokens]).toEqual([1, LEGS_BEFORE + 1, SPENT_BEFORE + 200_000]);
  });

  // …and a resume of a task at its caps read its whole history again for one leg more. No door resumes it: the restart
  // carrying a cut task on (full-auto) or a slot waiter, Briefy's own resume (the queue's send-back, the front's
  // recovery), each saying why on its row — and a person's `/resume` hears what it spent and the split offered instead.
  it('resumes no task at its caps by any door, and says why on its row and to a /resume', async () => {
    const sent: string[] = [];
    const { b, seen } = await observe(capped(sent));
    if (!b.runner) throw new Error('no runner');
    const runner = b.runner;
    b.store.ensureTask('1', 'do a thing', 'implement');
    b.store.updateTask('1', { state: 'paused', legs: 12, summary: 'paused by a restart — /resume 1' });
    b.store.ensureTask('2', 'do another thing', 'implement');
    b.store.updateTask('2', { state: 'queued' });
    for (const taskId of ['1', '2']) b.store.addUsage({ taskId, workerId: 'scripted-1', path: 'worker', role: 'builder', input: KILL.maxTaskTokens, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
    const waiter = rowOf(b, '2');
    if (waiter === null) throw new Error('no task 2');
    goOn({ cut: ['1'], queued: [waiter] }, { store: b.store, bus: b.bus, resume: (id) => b.tasks.resume(id), queue: (id, rank) => runner.resume(id, undefined, rank), updated: [] });
    const briefys = await b.tasks.resume('1', 'the merge queue found src/a.test.ts red', 'briefy');
    const yours = await b.tasks.resume('1');
    const [one, two] = [rowOf(b, '1'), rowOf(b, '2')];
    await b.stop();
    expect([sent.length, seen.some((e) => e.type === 'task.started' || e.type === 'task.resumed')]).toEqual([0, false]);
    const spentAll = `${String(KILL.maxTaskTokens)} of its ${String(KILL.maxTaskTokens)} weighted tokens spent`;
    expect([one?.state, one?.lastAction]).toEqual(['paused', expect.stringContaining(spentAll)]);
    // The slot waiter is paused, not left queued for a run that never comes.
    expect([two?.state, two?.summary]).toEqual(['paused', expect.stringContaining(`over its budget — ${spentAll}`)]);
    expect(briefys.ok ? briefys.value : briefys.error).toContain('task #1 is over its budget');
    const said = yours.ok ? yours.value : yours.error;
    expect(said).toContain(`task #1 is over its budget — ${spentAll}`);
    expect(said).toContain('Split it instead: delegate what is left of it as smaller tasks that each start fresh');
  });

  it('lets a healthy worker re-read its cache on every tool turn without meeting the budget (row 19)', async () => {
    expect((await ran(honest)).ended).toBe('done');
  });

  it('weights a cache read at what the model bills it — the weight is what saved the task', () => {
    const ratio = cachedInputRatio(PRICED);
    expect(ratio).toBeGreaterThan(0);
    expect(ratio).toBeLessThan(1);
    const sum = (each: Spent): number => each.weighted * TURNS;
    // The same seventy turns, priced at the table's discount and at full weight: the first lives, the second dies.
    expect(sum(spentOf(HONEST_TURN, ratio))).toBeLessThanOrEqual(KILL.maxTaskTokens);
    expect(sum(spentOf(HONEST_TURN, 1))).toBeGreaterThan(KILL.maxTaskTokens);
    // The raw reading is the same either way: the ledger's number does not move with the price.
    expect(spentOf(HONEST_TURN, ratio).raw).toBe(spentOf(HONEST_TURN, 1).raw);
    // A model the table has never priced gets its typical discount, never full weight by accident; a dated id
    // gets its own model's.
    expect(cachedInputRatio('some-model-nobody-priced')).toBe(cachedInputRatio(null));
    expect(cachedInputRatio(null)).toBeLessThan(1);
    expect(cachedInputRatio(null)).toBeGreaterThan(0);
    expect(cachedInputRatio(`${PRICED}-20260901`)).toBe(ratio);
  });

  it('counts a cache once, whichever way the vendor reports it (R20 review)', () => {
    // One vendor's input already includes what it read from cache; the other's does not. Summing both killed a turn
    // of 1.6M input — 1.5M of it cached — as 3.1M, over the budget on its first leg.
    const inclusive = codexUsage({ input_tokens: 1_600_000, output_tokens: 10, cached_input_tokens: 1_500_000, cache_write_input_tokens: 0, reasoning_output_tokens: 0 });
    expect(spentOf(inclusive, 1).raw).toBe(1_600_000);
    expect(spentOf(inclusive, 1).weighted).toBe(1_600_000);
    expect(createWatch().leg(spentOf(inclusive, 1))).toBeNull();
    expect(spentOf({ input: 1_000, output: 10, cacheRead: 149_000, cacheWrite: 0 }, 1).raw).toBeGreaterThanOrEqual(149_000);
  });
});

// The 2026-10-16 usage accounting: a turn's tool calls are booked on the ledger row of the turn that made them, once,
// with the model that served it — a turn that ran no tool books a counted zero, never "not measured".
describe('the ledger row a worker’s turn books', () => {
  const TURN: Usage = { input: 100, output: 10, cacheRead: 40, cacheWrite: 0 };
  /** One billed turn, served by `model`. */
  const turn = (model: string | null): WorkerEvent => ({ type: 'usage', usage: TURN, contextTokens: CONTEXT, costUsd: 0, window: null, model });
  const switching = adapterOf(
    () =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield toolEvent('Read');
        yield toolEvent('Bash');
        yield await Promise.resolve(turn('model-a'));
        yield turn('model-b');
        yield toolEvent('Edit');
        yield turn(null);
        yield reportWith('did a thing', []);
      },
    SCRIPTED,
  );

  it('books each turn’s tool calls and the model that served it on its own row', async () => {
    const { b } = await observe(switching);
    await b.runner?.run('1', 'do a thing', 'implement');
    const rows = b.store.usage({ taskId: '1' });
    await b.stop();
    const booked = rows.ok ? rows.value.filter((r) => r.path === 'worker').map((r) => [r.model, r.toolCalls]) : [];
    // Every leg the runner sent it books its own three turns, once each.
    const PER_LEG = 3;
    expect(booked.length > 0 && booked.length % PER_LEG === 0).toBe(true);
    for (let at = 0; at < booked.length; at += PER_LEG) expect(booked.slice(at, at + PER_LEG)).toEqual([['model-a', 2], ['model-b', 0], ['', 1]]);
  });
});

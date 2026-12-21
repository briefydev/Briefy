// Six limits nobody could see or set (P14). The numbers existed — six tasks at once for the whole daemon, one
// warm spare, three sub-agents, twelve legs, five dollars a goal, twenty-five a day — and no command, no config
// field and no rule reached any of them; the daily one was enforced nowhere at all.
//
// These are the `WHEN … SHALL …` lines of the item, each against the thing it names: two repos with caps of
// their own, a task held back saying which limit holds it, a boot the row admits to, the day's ceiling before a
// spawn, and a vendor's shut window queued behind rather than failed into.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adapterOf, attachTo, observe, oneStepWorker, quietWorker, reportWith, slowWorker, toolEvent, type Observed, type WorkerEvent } from '../evals/kit.js';
import { err, type Result } from '../core/result.js';
import type { Booted } from './boot.js';
import { NO_AUTH, reportEvent, SCRIPTED, scriptedWorker } from '../evals/scripted.js';
import { tellSession } from './tell-card.js';
import { bootShared, type Shared } from './boot.js';
import { createFleet } from './limits.js';
import { holdSettings } from '../core/setting.js';
import { isStartingRow } from '../core/words.js';
import { fixtureRepo, tempRepo, until } from '../workers/fixture.js';
import { WARMING } from '../workers/pool.js';
import { DECLARATION } from './checks.js';
import { DEFAULT_LIMITS, limitSaid, type Machine } from '../core/limits.js';
import { liftOf, type Lift } from '../memory/rules.js';
import { digestLines, digestText } from './digest.js';
import { settled, turnText } from './fixture.js';
import { createSemaphore } from '../core/semaphore.js';
import { handlersFor } from './handlers.js';
import { emptyTree, reduceTree } from '../ui/tree.js';
import type { Stamped } from '../core/events.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { withoutHostDoors } from './model-fixture.js';

beforeEach(withoutHostDoors);
afterEach(() => { vi.restoreAllMocks(); });

/** A poll, not a sleep: it costs nothing when the condition holds at once, so the ceiling is generous enough to
 *  survive a loaded machine (the suite and an eval run at the same time, 2026-09-11). */
const WAIT_MS = 15_000;
const LEG_MS = 400;
const MB = 1_048_576;
/** Stated, not inherited: on a 2-core runner the machine's own ceiling is 1, and every reading in this file
 *  asserts the rules, never the host vitest happens to run on. */
const ROOMY: Machine = { totalBytes: 2048 * MB, cores: 32 };
/** A two-core laptop: one core stays the daemon's, so this machine holds one worker at once. */
const TWO_CORES: Machine = { totalBytes: 2048 * MB, cores: 2 };


/** A daemon with two repos on it: one store, one bus, **one** WIP semaphore and one fleet of limits (§13). */
const twoRepos = async (declaredA: string): Promise<{ shared: Shared; a: string; b: string }> => {
  const a = await fixtureRepo({ [DECLARATION]: declaredA }, 'declares its limits');
  const b = await tempRepo();
  const shared = await bootShared({ cwd: a, db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, machine: ROOMY });
  if (!shared.ok) throw new Error(shared.error);
  return { shared: shared.value, a, b };
};

const rowOf = (b: Awaited<ReturnType<typeof attachTo>>, taskId: string): { readonly state: string; readonly lastAction: string; readonly summary: string } => {
  const rows = b.store.tasks();
  const row = rows.ok ? rows.value.find((r) => r.id === taskId) : undefined;
  return { state: row?.state ?? '', lastAction: row?.lastAction ?? '', summary: row?.summary ?? '' };
};

/** A two-core daemon, so one worker at a time, heard from before `ids` are run on it in order: the first takes the
 *  slot and the rest queue behind it. */
const queuedOnOne = async (worker: WorkerAdapter, ids: readonly string[], heard: (e: Stamped) => void): Promise<{ readonly b: Booted; readonly runs: readonly Promise<unknown>[] }> => {
  const repo = await tempRepo();
  const shared = await bootShared({ cwd: repo, db: ':memory:', auth: NO_AUTH, workers: 'cold', preferred: null, machine: TWO_CORES });
  if (!shared.ok) throw new Error(shared.error);
  const b = await attachTo(shared.value, repo, [worker]);
  b.bus.subscribe(heard);
  const runner = b.runner;
  if (!runner) throw new Error('no runner');
  return { b: { ...b, stop: async () => { await b.stop(); await shared.value.close(); } }, runs: ids.map((id) => runner.run(id, `do thing ${id}`, 'implement')) };
};

describe('a limit the owner writes', () => {
  it('is applied on the next spawn, per repo, and read back', async () => {
    const { shared, a, b } = await twoRepos(JSON.stringify({ checks: [], limits: { here: 1 } }));
    const repoA = await attachTo(shared, a, [slowWorker(LEG_MS)]);
    const repoB = await attachTo(shared, b, [slowWorker(LEG_MS)]);
    // repo B says nothing in its file and writes a rule instead — the other half of "as a rule or in .briefy.json".
    repoB.curator.propose({ text: 'run at most 2 workers here', kind: 'rule', tags: [], source: 'test', provenance: 'user', confidence: 1 });

    expect(shared.limits.of(repoA.repo).here).toBe(1);
    expect(shared.limits.of(repoB.repo).here).toBe(2);
    // The daemon's own count is not a repo's to raise: both are still under the one WIP limit (§13).
    expect(shared.limits.of('').workers).toBe(shared.limits.of(repoA.repo).workers);
    // Read back, in the words the ack puts after "kept for F_0:".
    expect(limitSaid(shared.limits.view(repoB.repo).rules)).toBe('at most 2 workers at once');

    // Applied on the next spawn: repo A runs one at a time, and the second task says so rather than looking stuck.
    if (!repoA.runner) throw new Error('no runner');
    const first = repoA.runner.run('1', 'do the first thing', 'implement');
    const second = repoA.runner.run('2', 'do the second thing', 'implement');
    expect(await until(() => rowOf(repoA, '2').lastAction === 'queued · build · 1 of 1 running here', WAIT_MS)).toBe(true);
    await Promise.all([first, second]);
    await repoA.stop();
    await repoB.stop();
    await shared.close();
  });
});

/** Rule #1212 as the owner's chat stored it (S198). */
const RULE_1212 = 'Until the owner says otherwise, run at most 2 workers globally and at most 2 workers in this repo: workers 2, here 2';

describe('a limit the owner says in chat (S198)', () => {
  it('holds the daemon’s own cap from a rule kept for one repo that says its count globally', () => {
    const fleet = createFleet({ global: () => ({}), machine: ROOMY, rules: () => [{ text: RULE_1212, everywhere: false, own: true }] });
    fleet.attach('/a', { declared: {}, rules: () => [RULE_1212], lifts: () => [] });
    expect([fleet.of('').workers, fleet.caps.all(), fleet.of('/a').here, fleet.caps.here('/a')]).toEqual([2, 2, 2, 2]);
    expect(limitSaid(fleet.view('/a').rules)).toBe('at most 2 workers at once · at most 2 workers here');
  });

  it('reads the counts and the day’s ceiling the settings keep over a rule’s', () => {
    holdSettings({ '': { workers: 3, dayUsd: 70 }, '/a': { here: 1 } });
    try {
      const fleet = createFleet({ global: () => ({}), machine: ROOMY, rules: () => [{ text: RULE_1212, everywhere: false, own: true }] });
      fleet.attach('/a', { declared: {}, rules: () => [RULE_1212], lifts: () => [{ kind: 'spend', usd: 9, per: 'day' }] });
      expect([fleet.of('').workers, fleet.caps.all(), fleet.of('/a').here, fleet.of('/a').dayUsd, fleet.of('/b').here]).toEqual([3, 3, 1, 70, 3]);
    } finally {
      holdSettings({});
    }
  });

  it('takes a plain count kept everywhere as the daemon’s, and a plain one kept for a repo as that repo’s alone', () => {
    const everywhere = createFleet({ global: () => ({}), machine: ROOMY, rules: () => [{ text: 'run at most 2 workers at once', everywhere: true, own: true }] });
    expect(everywhere.caps.all()).toBe(2);
    const oneRepo = createFleet({ global: () => ({}), machine: ROOMY, rules: () => [{ text: 'run at most 2 workers at once', everywhere: false, own: true }] });
    oneRepo.attach('/a', { declared: {}, rules: () => ['run at most 2 workers at once'], lifts: () => [] });
    expect([oneRepo.caps.all(), oneRepo.of('/a').here]).toEqual([DEFAULT_LIMITS.workers, 2]);
  });

  // Scale step 5: a rule's own "globally" sets the daemon's cap wherever it was kept (the owner's #1625 held nothing).
  it('lets a rule that says globally set the daemon’s cap wherever it was kept, never a line the owner did not say', () => {
    const raised = createFleet({ global: () => ({ workers: 3 }), machine: { ...ROOMY, totalBytes: 8 * ROOMY.totalBytes }, rules: () => [{ text: 'run at most 9 workers globally', everywhere: false, own: true }] });
    expect([raised.of('').workers, raised.caps.all()]).toEqual([9, 9]);
    const imported = createFleet({ global: () => ({}), machine: ROOMY, rules: () => [{ text: 'run at most 2 workers globally', everywhere: false, own: false }] });
    expect(imported.caps.all()).toBe(DEFAULT_LIMITS.workers);
  });

  it('says both back, holds them for the next start, and holds them again after a restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-s198-'));
    const repo = await tempRepo();
    const db = join(dir, 'briefy.db');
    const boot = async (): Promise<Shared> => {
      const shared = await bootShared({ cwd: repo, db, auth: NO_AUTH, workers: 'cold', preferred: null, machine: ROOMY });
      if (!shared.ok) throw new Error(shared.error);
      return shared.value;
    };
    const first = await boot();
    const before = await attachTo(first, repo, [quietWorker()]);
    expect(first.slots.state().limit).toBe(DEFAULT_LIMITS.workers);
    const kept = before.curator.propose({ text: RULE_1212, kind: 'rule', tags: [], source: 'turn:t1', provenance: 'user', confidence: 1 });
    expect(kept.ok && kept.value.ack).toContain('the fleet holds it: at most 2 workers at once · at most 2 workers here');
    expect(first.slots.state().limit).toBe(2);
    await before.stop();
    await first.close();

    const second = await boot();
    const after = await attachTo(second, repo, [quietWorker()]);
    expect([second.limits.of('').workers, second.limits.of(after.repo).here, second.slots.state().limit]).toEqual([2, 2, 2]);
    // Two run, and a third waits for one of them: the default six no longer hold after a restart.
    await second.slots.take('r1');
    await second.slots.take('r2');
    void second.slots.take('r3');
    expect(second.slots.state()).toEqual({ taken: 2, waiting: 1, limit: 2 });
    await after.stop();
    await second.close();
  });
});

describe('a task that cannot start yet', () => {
  /** One task on a cold pool, which holds no spare — exactly the second task of any burst on a warm one
   *  (`poolSize` is 1), and the boot that task pays for. */
  const booting = async (): Promise<Observed & { readonly running: Promise<unknown> }> => {
    const o = await observe(slowWorker(LEG_MS));
    if (!o.b.runner) throw new Error('no runner');
    return { ...o, running: o.b.runner.run('1', 'do a thing', 'implement') };
  };

  it('says it is warming a worker rather than nothing for the boot’s seconds', async () => {
    const { b, running } = await booting();
    expect(await until(() => rowOf(b, '1').lastAction === WARMING, WAIT_MS)).toBe(true);
    await running;
    await b.stop();
  });

  // …and the row alone reaches only the next client to attach (R29, D3). The gate says its own waits on the bus
  // (`queued`, then `starting`); the boot the pool pays for was a bare store write, so the one wait a warm pool
  // cannot hide was the one wait an open client could not see.
  it('says that boot on the bus too, so a client already open sees it', async () => {
    const { b, seen, running } = await booting();
    const warming = (): boolean => seen.some((e) => e.type === 'task.alert' && e.taskId === '1' && e.kind === 'no-start' && e.detail === WARMING);
    expect(await until(warming, WAIT_MS)).toBe(true);
    await running;
    await b.stop();
  });

  // On a two-core box the machine holds one worker, whatever the owner asked for, and the second task's row read
  // `queued · 1 of 1 running here` on the board — a repo cap nobody set — and nothing at all on an open client,
  // because the gate wrote the board and said nothing on the bus (R29). Briefy looked idle.
  it('names the machine when the machine is what holds it, on the board and on the row an open client draws', async () => {
    let open = emptyTree();
    /** What an open client's row for task 2 said just before its worker started. */
    let beforeStart = '';
    const { b, runs } = await queuedOnOne(slowWorker(LEG_MS), ['1', '2', '3'], (e) => {
      if (e.type === 'task.started' && e.taskId === '2' && beforeStart === '') beforeStart = open.tasks['2']?.lastAction ?? '';
      open = reduceTree(open, e);
    });
    expect(b.front.candidate).toBe('none:no-model');
    const third = 'queued · build · 2nd for a slot · this machine holds 1';
    expect(await until(() => rowOf(b, '3').lastAction === third, WAIT_MS)).toBe(true);
    expect(open.tasks['3']?.lastAction).toBe(third);
    // …and the row moves up as the queue does: the second is next while the first runs.
    expect(open.tasks['2']?.lastAction).toBe('queued · build · next for a slot · this machine holds 1');
    await Promise.all(runs);
    await b.stop();
    // R20 review: out of the queue the line is over. It said `next for a slot` with the slot taken, through the
    // compile and the worker's boot, while the board said the task was starting — and each step says which (row 59).
    expect(isStartingRow(beforeStart)).toBe(true);
  });

  // 2026-11-07: a review's findings sent back into the task's own session queued as `build`, behind every build filed
  // before it and every review filed after it, for up to 72 minutes. The fix task it replaced waited as `review`.
  it('starts a review’s repair of a finished task before the builds queued ahead of it', async () => {
    const freed = Promise.withResolvers<undefined>();
    const sent: string[] = [];
    const started: string[] = [];
    const worker: WorkerAdapter = {
      capability: SCRIPTED,
      spawn: (o) => ({
        ...scriptedWorker(o, async function* (input: string): AsyncGenerator<WorkerEvent> {
          sent.push(input);
          // The second task holds the one slot until the queue behind it has been read.
          if (sent.length === 2) await freed.promise;
          yield reportEvent('read it');
        }),
        kept: () => ({ home: o.vendorHome ?? o.cwd, cwd: o.cwd, session: 'kept-session' }),
      }),
    };
    const { b } = await queuedOnOne(worker, [], (e) => { if (e.type === 'task.started') started.push(e.taskId); });
    const { runner } = b;
    if (!runner) throw new Error('no runner');
    const runs: Promise<unknown>[] = [];
    try {
      expect((await runner.run('1', 'read thing 1', 'review')).ok).toBe(true);
      for (const id of ['2', '3', '4']) runs.push(runner.run(id, `read thing ${id}`, 'review'));
      expect(await until(() => rowOf(b, '4').lastAction === 'queued · build · 2nd for a slot · this machine holds 1', WAIT_MS)).toBe(true);
      runs.push(tellSession(runner, '1', 'Fix what the review of task #1 found. Blockers:\n- a.ts:1 wrong'));
      expect(await until(() => rowOf(b, '1').lastAction.startsWith('queued · '), WAIT_MS)).toBe(true);
      expect(['1', '3', '4'].map((id) => rowOf(b, id).lastAction)).toEqual(['review · next', 'build · 2nd', 'build · 3rd'].map((at) => `queued · ${at} for a slot · this machine holds 1`));
    } finally {
      freed.resolve(undefined);
      await Promise.allSettled(runs);
      await b.stop();
    }
    expect(started).toEqual(['1', '2', '1', '3', '4']);
  });

  // S58 review of #648: `/first` and `task.first` were only ever called on the gate and the semaphore. Through the
  // daemon's own doors — the line typed at the front and the RPC — down boot's controls and the runner to the gate.
  it('goes ahead of the queue when the owner types /first or calls task.first, and the rows move with it', async () => {
    let free = (): void => undefined;
    const freed = new Promise<void>((resolve) => {
      free = resolve;
    });
    const started: string[] = [];
    // Each worker holds its slot until the test lets go, so no slot frees while the queue is being moved.
    const held = oneStepWorker(async function* holding() {
      yield toolEvent('Read', { file_path: 'a.txt' });
      await freed;
    });
    const { b, runs } = await queuedOnOne(held, ['1', '2', '3', '4'], (e) => {
      if (e.type === 'task.started' && !started.includes(e.taskId)) started.push(e.taskId);
    });
    expect(await until(() => rowOf(b, '4').lastAction === 'queued · build · 3rd for a slot · this machine holds 1', WAIT_MS)).toBe(true);

    expect(turnText(await b.front.run('/first 4'))).toContain('task #4 goes ahead of every waiter and starts when the next slot frees');
    expect(rowOf(b, '4').lastAction).toBe('queued · put first by you · next for a slot · this machine holds 1');
    const { handlers } = handlersFor(b);
    const viaRpc = await handlers.get('task.first')?.({ taskId: '3' });
    expect(viaRpc).toEqual({ ok: true, value: 'task #3 goes ahead of every waiter but the 1 task you put first before it, and starts when the next slot frees; nothing running is stopped for it' });
    // Among those put first the earlier one keeps its turn; the build it passed says it is now behind both.
    expect(rowOf(b, '3').lastAction).toBe('queued · put first by you · 2nd for a slot · this machine holds 1');
    expect(rowOf(b, '2').lastAction).toBe('queued · build · 3rd for a slot · this machine holds 1');
    // The running task is not waiting: there is nothing to move.
    expect((await handlers.get('task.first')?.({ taskId: '1' }))?.ok).toBe(false);

    free();
    await Promise.all(runs);
    await b.stop();
    // Only the four filed here: the reviews the runner files once each is done rank above a build, rightly.
    expect(started.filter((id) => ['1', '2', '3', '4'].includes(id))).toEqual(['1', '4', '3', '2']);
  });
});

const A_DOLLAR = 1;
const A_DIME = 0.1;

/** A daemon that has spent a dollar today on a repo that allows itself a dime. The declaration is the way in,
 *  because the day was the one ceiling nothing enforced at all. */
const aDollarSpent = async (): Promise<Observed> => {
  const repo = await fixtureRepo({ [DECLARATION]: JSON.stringify({ checks: [], limits: { dayUsd: A_DIME } }) }, 'a dime a day');
  const seen = await observe(quietWorker(), repo);
  if (!seen.b.runner) throw new Error('no runner');
  // On the kit's own plan worker (`evals/scripted.ts`, `codex` on a plan): a plan's extra usage is billed money, and
  // the one spend a plan spawn is held by (S115) — a key's or the chat's is not that work's day.
  seen.b.store.addUsage({ taskId: null, workerId: 'codex-1', role: '', path: 'worker', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: A_DOLLAR });
  return seen;
};

const started = (b: Booted): Promise<Result<unknown, string>> => {
  if (b.runner === null) return Promise.resolve(err('no runner'));
  const row = b.store.task('1');
  return row.ok && row.value?.state === 'paused' ? b.runner.resume('1') : b.runner.run('1', 'do a thing', 'implement');
};

/** The owner's rule that raises the day past what was spent. */
const liftTheDay = (b: Booted): void => {
  b.curator.propose({ text: 'spend up to $50 a day', kind: 'rule', tags: [], source: 'test', provenance: 'user', confidence: 1 });
};

/** Task 1 started past the day's ceiling, and held there. */
const heldByTheDay = async (): Promise<Booted> => {
  const { b } = await aDollarSpent();
  expect((await started(b)).ok).toBe(false);
  return b;
};

/** More decisions than the digest reads back. */
const BUSY_HOUR = 100;
/** The day the gate counts spend over, and so how long after the hold the clock is read. */
const A_DAY = 86_400_000;

/** `n` ordinary decisions on another task, each one a line of its own. */
const decidedOnAnotherTask = (b: Booted, n: number): void => {
  for (let i = 0; i < n; i += 1) b.bus.emit({ type: 'supervisor.decided', taskId: '9', what: `ran check ${String(i)}`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
};

/** The digest `/decisions` prints at `now`, line by line. */
const digestAt = (b: Booted, now = Date.now()): readonly string[] => digestText(b.store, b.repo, now).split('\n');

/** The digest a day after task 1 was held, with `n` decisions on another task since. */
const aDayAfterTheHold = async (n: number): Promise<readonly string[]> => {
  const b = await heldByTheDay();
  decidedOnAnotherTask(b, n);
  const lines = digestAt(b, Date.now() + A_DAY);
  await b.stop();
  return lines;
};

/** The hold, said a day on: a park of that day's, not a sentence about this one. */
const LAPSED = '#1 parked: would have started a worker past that day’s ceiling, 1 day ago — “/budget day 2” lets it through';

describe('the day’s ceiling', () => {
  it('is enforced before a spawn, names both numbers, and says so in the digest', async () => {
    const { b, seen } = await aDollarSpent();

    const outcome = await started(b);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok || outcome.error).toContain('$1.00 spent today, of a $0.1 daily ceiling');
    // Nothing was spawned: the ceiling is checked before the slot, not after the worker. Held, not failed (S115):
    // #313 read `failed` on every screen for a task nothing had gone wrong with.
    expect(rowOf(b, '1').state).toBe('paused');
    expect(rowOf(b, '1').summary).toContain('held by the day’s ceiling: $1.00 spent today');
    expect(seen.some((e) => e.type === 'task.failed')).toBe(false);
    // A decision nobody was asked about is said where P12's decisions are read, with the rule that lifts it.
    const decided = seen.filter((e) => e.type === 'supervisor.decided');
    expect(decided.map((e) => e.lift)).toContain('/budget day 2');
    expect(digestLines(decided).join('\n')).toContain('would have started a worker past $1.00 spent today');
    await b.stop();
  });

  it('is raised by the owner’s own lift rule, in the grammar that already lifts a goal’s', async () => {
    const { b } = await aDollarSpent();
    liftTheDay(b);
    expect((await started(b)).ok).toBe(true);
    await b.stop();
  });

  // R20 pass 6, filed: the digest hoisted the day's park only while it was among the newest decisions it reads, so a
  // busy hour after the hold buried the reason nothing else starts. What is still held decides, not the window.
  it('stays the digest’s first line while its task is still held, however many decisions came after the hold', async () => {
    const b = await heldByTheDay();
    decidedOnAnotherTask(b, BUSY_HOUR);
    expect(digestAt(b)[0]).toContain('would have started a worker past $1.00 spent today');
    await b.stop();
  });

  it('is not hoisted once its task has run after all: a hold that was lifted is no reason nothing starts', async () => {
    const b = await heldByTheDay();
    liftTheDay(b);
    expect((await started(b)).ok).toBe(true);
    decidedOnAnotherTask(b, BUSY_HOUR);
    expect(digestAt(b)[0]).not.toContain('spent today');
    await b.stop();
  });

  // R20 review of the hoist above, blocker: nothing rewrites a held row but a `/resume`, so a hold read off the row
  // was said for ever — "spent today" as the first line a week on, with nothing spent that week. The gate counts the
  // day before now, and a day after the park every dollar it named has left that count.
  // R20 re-review of that fix, must-fix 2: the day's cutoff dropped the park from the digest altogether once the window
  // left it, and the row still waits on a `/resume` — row 4's filed defect again, a day later.
  it('is said as today’s no more a day after the hold, and is still listed while its row is held, once the window has left it', async () => {
    const said = (await aDayAfterTheHold(BUSY_HOUR)).join('\n');
    expect(said).not.toContain('spent today');
    expect(said).toContain(LAPSED);
  });

  it('leaves the first line a day after the hold on a quiet daemon too, and is still a decision the digest lists', async () => {
    const lines = await aDayAfterTheHold(1);
    expect(lines[0]).not.toContain('would have started a worker');
    expect(lines).toContain(LAPSED);
  });
});

/** How long the vendor's window stays shut. **Long enough that the machine cannot outrun it** (1.46, §25.77):
 *  at 150 ms a loaded box reached `waitOutQuota` after the window had already reopened, so `backoff` answered
 *  0 ms, no `quota: waiting` line was ever emitted, and the case failed saying the product had not said so — a
 *  red about the machine, not about the product. A second is several times the worst scheduling delay measured
 *  here at load average 25. It is a **fixture, not a budget**: nothing in this case asserts how fast a window
 *  reopens, so lengthening it weakens no assertion. */
const RESETS_IN_MS = 1000;

describe('a vendor that says not yet', () => {
  it('holds a refused route for the owner, then runs on that route after its window reopens', async () => {
    const { b, seen } = await observe(quietWorker());
    if (!b.runner) throw new Error('no runner');
    // What a 429 looks like on the wire: the vendor's own rate-limit signal, with the moment it reopens.
    b.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'rejected', utilization: 1, resetsAt: Date.now() + RESETS_IN_MS, window: 'five_hour' });

    expect((await started(b)).ok).toBe(false);
    expect(rowOf(b, '1').state).toBe('paused');
    expect(seen.filter((e) => e.type === 'question.asked')).toHaveLength(1);
    expect(seen.some((e) => e.type === 'task.started')).toBe(false);
    b.bus.emit({ type: 'worker.quota', adapter: 'codex', status: 'allowed', utilization: 0, resetsAt: null, window: 'five_hour' });
    expect((await started(b)).ok).toBe(true);
    expect(rowOf(b, '1').state).toBe('done');
    await b.stop();
  });

  it('waits out the plan’s limit a running worker’s own CLI ends its turn on, then runs the same task on', async () => {
    let turns = 0;
    const limited = adapterOf(
      () =>
        async function* send(): AsyncGenerator<WorkerEvent> {
          await Promise.resolve();
          turns += 1;
          if (turns > 1) {
            yield reportWith('did the piece it was given', []);
            return;
          }
          yield toolEvent('Read', { file_path: 'a.txt' });
          yield { type: 'quota', status: 'rejected', utilization: 1, resetsAt: Date.now() + RESETS_IN_MS, window: 'five_hour' };
          yield { type: 'error', message: "You've hit your session limit · resets 2:30pm (Asia/Calcutta)" };
        },
    );
    const { b, seen } = await observe(limited);
    await started(b);
    expect([rowOf(b, '1').state, turns]).toEqual(['done', 2]);
    const said = seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'no-start' ? [e.detail] : []));
    expect(said).toContainEqual(expect.stringMatching(/^quota: waiting .* — resumes /u));
    expect(said).toContain('quota wait ended — carrying on');
    expect(seen.some((e) => e.type === 'task.failed' || e.type === 'question.asked')).toBe(false);
    await b.stop();
  });

  it('backs off per adapter on a 429 an adapter answered with', async () => {
    // What an API path does when the window is shut: the request is made, and the vendor answers 429.
    const refusing = adapterOf(
      () =>
        async function* send(): AsyncGenerator<WorkerEvent> {
          await Promise.resolve();
          throw new Error('429 Too Many Requests');
          yield toolEvent('Read');
        },
    );
    const { b } = await observe(refusing);
    await started(b);
    const held = b.quota?.backoff(['codex']) ?? { ms: 0, line: '' };
    expect(held.ms).toBeGreaterThan(0);
    expect(held.line).toMatch(/^quota: waiting \d+ (s|min)$/u);
    await b.stop();
  });
});

describe('what one worker costs, once the machine has weighed one', () => {
  it('divides the ceiling by the heaviest spare weighed instead of the constant', () => {
    // Two gigabytes and cores to spare: memory binds, so the weight is the whole answer.
    const fleet = createFleet({ global: () => ({}), machine: ROOMY });
    expect(fleet.view('').holds).toBe(6);
    fleet.weigh('heavy', 400 * MB);
    expect(fleet.view('').holds).toBe(2);
    expect(fleet.of('').workers).toBe(2);
    // A lighter adapter weighed afterwards does not make the machine hold more of the heavy one.
    fleet.weigh('light', 100 * MB);
    expect(fleet.view('').holds).toBe(2);
  });

  it('books a start at its own adapter’s weight, else the heaviest weighed, and shares the budget pressure leaves', () => {
    const fleet = createFleet({ global: () => ({}), machine: ROOMY, budget: (ceiling) => ceiling / 2 });
    const memory = fleet.caps.memory;
    expect(memory?.budget()).toBe(ROOMY.totalBytes / 4);
    expect(memory?.cost()).toBe(151 * MB);
    fleet.weigh('heavy', 400 * MB);
    fleet.weigh('light', 100 * MB);
    expect(memory?.cost({ adapter: 'light' })).toBe(100 * MB);
    expect(memory?.cost({ adapter: 'unweighed' })).toBe(400 * MB);
    // Check history sizes checks alone; neither a heavy nor a light check changes a worker's booking.
    fleet.weighCheck(700 * MB);
    fleet.weighCheck(300 * MB);
    fleet.weighCheck(Number.NaN);
    expect([memory?.cost({ adapter: 'light' }), fleet.checkBytes()]).toEqual([100 * MB, 700 * MB]);
    // With no free memory read, bytes hold nothing back.
    expect(createFleet({ global: () => ({}), machine: ROOMY }).caps.memory?.budget()).toBeNull();
  });

  // Review of #818: one runaway tree weighed once was booked by every start for good, past the machine's whole share,
  // so every later start was refused as too big until the daemon restarted.
  it('keeps a runaway check out of worker bookings and ages it out of check history', async () => {
    const fleet = createFleet({ global: () => ({}), machine: ROOMY, budget: (ceiling) => ceiling });
    fleet.weigh('light', 100 * MB);
    const light = (): { readonly adapter: string } => ({ adapter: 'light' });
    const slots = createSemaphore(fleet.caps);
    fleet.weighCheck(1500 * MB);
    expect(fleet.caps.memory?.cost(light())).toBe(100 * MB);
    await slots.take('t1', '', 'build', light);
    let second = false;
    void slots.take('t2', '', 'build', light).then(() => { second = true; });
    await settled();
    expect([second, slots.state(), slots.bytes?.().reserved]).toMatchObject([true, { taken: 2, waiting: 0 }, 200 * MB]);
    slots.release('', 't1');
    await settled();
    expect(second).toBe(true);
    // Ten lighter checks replace the peak used by the check lane.
    for (let i = 0; i < 10; i += 1) fleet.weighCheck(300 * MB);
    expect([fleet.caps.memory?.cost(light()), fleet.checkBytes()]).toEqual([100 * MB, 300 * MB]);
  });
});

// Task row 75: a lift only ever raised the day, so a lower number said in the settings was kept and changed nothing.
describe('the day the owner says', () => {
  const said = (...rules: readonly string[]): readonly Lift[] => rules.flatMap((r) => { const l = liftOf(r); return l === null ? [] : [l]; });
  const dayOf = (lifts: readonly Lift[]): { readonly dayUsd: number; readonly goalUsd: number } => {
    const fleet = createFleet({ global: () => ({ dayUsd: 40 }), machine: ROOMY });
    fleet.attach('/work/alpha', { declared: {}, rules: () => [], lifts: () => lifts });
    const { dayUsd, goalUsd } = fleet.of('/work/alpha');
    return { dayUsd, goalUsd };
  };

  it('is the newest spend rule for a day, over the config file, lower or higher', () => {
    expect(dayOf([]).dayUsd).toBe(40);
    expect(dayOf(said('spend up to $10 a day')).dayUsd).toBe(10);
    expect(dayOf(said('spend up to $10 a day', 'spend up to $90 a day')).dayUsd).toBe(90);
    expect(dayOf(said('spend up to $90 a day', 'spend up to $10 a day')).dayUsd).toBe(10);
    // …and a goal's number answers a goal, never the day.
    expect(dayOf(said('spend up to $3 a goal'))).toEqual({ dayUsd: 40, goalUsd: 3 });
  });
});

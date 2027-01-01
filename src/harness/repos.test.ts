// Attaching a repo is how the daemon comes to know it (17.1) — and, since §P4, how it un-knows that you asked
// it to forget one. `/repo forget` is a thing you did to a row; opening the repo again is you taking it back,
// and without this the row you restored and added by hand never came back at all.
import { ensureRepoId } from '../workers/worktree.js';
import { BY_A_RESTART, BY_YOUR_STOP } from '../core/words.js';
import { everyEvent } from '../memory/every-event.js';
import { describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { standUp, type Stood } from '../evals/daemon-fixture.js';
import { AT_WINDOW, attachedTo, births, freshStore } from './fixture.js';
import { repoRoot } from '../core/repo.js';
import { refusal, withoutGit } from '../core/git-fixture.js';
import { repoKey, sameKey } from '../core/same-path.js';
import { EVERY, holdSettings } from '../core/setting.js';
import { attachRepo, type Booted, type BootOptions } from './boot.js';
import { handlersFor } from './handlers.js';
import { onHost } from '../workers/jail-fixture.js';
import type { RepoHolds } from './idle.js';
import { readConfig, writeConfig, type Config } from '../core/config.js';
import { paths } from '../core/paths.js';
import { scheduleCommand } from './every.js';
import { forRepo } from '../memory/store-repo.js';
import * as bootDeps from './boot.js';
import * as logDeps from '../core/log.js';
import * as repoDeps from '../core/repo.js';
import * as checkpointDeps from './checkpoints.js';
import { openStore } from '../memory/store.js';
import { ownedAttachment, ownsWork } from './work-owner.js';
import { err, ok, orError, type Result } from '../core/result.js';
import * as providers from '../providers/index.js';
import { EMPTY_USAGE, type Provider } from '../providers/types.js';
import { initCardId } from '../core/init-card.js';
import { openableWorker } from '../evals/kit.js';
import { onlyModel } from './model-fixture.js';
import * as renewDeps from './renew.js';
import { router } from './serve.js';
import * as spillDeps from './spill.js';

const yes = (): Promise<string> => Promise.resolve('schedule');

// These attachments run no workers or logins; shutdown needs no host forwarding ports.
vi.mock(import('../workers/index.js'), async (original) => ({ ...await original(), loginMasksReady: () => Promise.resolve() }));

// The lines on a clock are read from the config file: this file's own, so no other test's line wakes a folder here.
Object.assign(paths, { config: join(paths.home, 'config-repos-test.json') });

const HALF_DAY_MS = 12 * 3_600_000;

/** The toplevel of a repo the test just made, or the test fails where it asked. */
const rootOf = async (at: string): Promise<string> => {
  const root = await repoRoot(at);
  if (!root.ok) throw new Error(root.error);
  return root.value;
};

const madeRepo = (): string => {
  const at = mkdtempSync(join(tmpdir(), 'briefy-repos-'));
  execFileSync('git', ['init', '-q', at]);
  return at;
};

/** A task line filed in the attachment `there`, and a moment for the daemon to hear it. */
const workedIn = async (there: Booted): Promise<void> => {
  there.bus.emit({ type: 'task.created', taskId: '9', brief: 'add a README', compiled: { task: 'add a README', constraints: [], doneWhen: [], mode: 'implement' } });
  await new Promise((r) => setTimeout(r, 50));
};

type Watched = { readonly before: Booted; readonly stopped: MockInstance<Booted['stop']> };

/** `withTwo`, the second repo attached and a spy on that attachment's stop: whether the next attach dropped it
 *  is the question these tests ask. */
const withWatched = (run: (stood: Stood, other: string, w: Watched) => Promise<void>): Promise<void> =>
  withTwo(async (stood, other) => {
    const before = await attachedTo(stood, other);
    await run(stood, other, { before, stopped: vi.spyOn(before, 'stop') });
  });

/** A daemon standing in one repo, a second repo it has not attached yet, and the daemon stopped after. */
const withTwo = async (run: (stood: Stood, other: string) => Promise<void>, over: Partial<Omit<BootOptions, 'cwd'>> = {}): Promise<void> => {
  const stood = await standUp(madeRepo(), over);
  try {
    await run(stood, await rootOf(madeRepo()));
  } finally {
    await stood.close();
  }
};

/** The brief the model below files. */
const BRIEF = { task: 'Make list --tag ignore case', doneWhen: [], constraints: [], mode: 'implement', goal: false };

/** How the model below runs a turn: `after` holds the turn open once its call has answered; `own`, it runs on its own CLI
 *  and calls Briefy's tools through the bridge (the case does), never through this front's dispatch. */
type Turning = { readonly after?: Promise<unknown>; readonly own?: boolean };

/** The one model a front here opens on: each turn files one brief through `delegate`, says so, and counts itself. One
 *  stopped has said nothing. */
const delegating = (ctx: providers.CandidateContext, turns: { n: number }, o: Turning = {}): Provider => ({
  id: 'openai', toolMode: 'dispatch', keepsHistory: false, close: () => Promise.resolve(),
  async *stream(_req, signal) {
    turns.n += 1;
    if (o.own !== true) await ctx.dispatch('delegate', BRIEF, signal);
    await o.after;
    if (signal?.aborted !== true) yield { type: 'delta', text: 'Filed.' };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 };
  },
});

/** The line typed into a bare folder, in each case of its growing into a repo under it (item 17). */
const LINE = 'make tag filtering ignore case';

/** A folder made a repo as the card's yes makes one: `git init` and a first commit. */
const committed = (at: string): void => {
  execFileSync('git', ['init', '-q', at]);
  execFileSync('git', ['-C', at, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'first']);
};

/** A daemon standing in a repo and a bare folder attached beside it, the daemon stopped when the case ends. */
const bareBeside = async (prefix: string, over: Partial<Omit<BootOptions, 'cwd'>> = {}): Promise<{ readonly stood: Stood; readonly bare: string; readonly before: Booted }> => {
  const bare = repoKey(mkdtempSync(join(tmpdir(), prefix)));
  const stood = await standUp(madeRepo(), over);
  onTestFinished(() => stood.close());
  // The folder's chat chosen before, as a repo's saved choice: its first turn takes it, with no card for the choice.
  const preferred = over.preferred;
  if (preferred !== undefined && preferred !== null) await stood.shared.save((config) => ({ roles: { ...config.roles, [bare]: { front: preferred } } }));
  return { stood, bare, before: await attachedTo(stood, bare) };
};

/** …whose fronts open on `delegating`, and the git card the bare folder's first line raises. */
const onBare = async (prefix: string, how: Turning = {}, over: Pick<BootOptions, 'adapters'> = {}): Promise<{ readonly stood: Stood; readonly bare: string; readonly before: Booted; readonly turns: { n: number }; readonly card: Promise<string> }> => {
  const turns = { n: 0 };
  const models = vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => onlyModel('scripted:chat', () => delegating(ctx, turns, how)));
  onTestFinished(() => { models.mockRestore(); });
  // The git card's own cases: a disk that asks, as a USB stick does (a local disk asks nothing), on a dial that asks —
  // at full-auto, where a new folder starts, the folder is made a repo unasked.
  const beside = await bareBeside(prefix, { ...over, preferred: 'scripted:chat', disk: () => Promise.resolve('ask'), dial: 'auto-edits' });
  const card = new Promise<string>((asked) => beside.stood.shared.bus.subscribe((e) => { if (e.type === 'question.asked' && e.questionId === initCardId(beside.bare)) asked(e.questionId); }));
  return { ...beside, turns, card };
};

/** The repo's body boot held at its first step (`renewRepo`) until `release`: a case acts while the folder grows. */
const heldRenew = (): { readonly reached: Promise<unknown>; readonly release: () => void } => {
  const reached = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  const real = renewDeps.renewRepo;
  const spy = vi.spyOn(renewDeps, 'renewRepo').mockImplementationOnce(async (...args) => { reached.resolve(undefined); await gate.promise; return real(...args); });
  onTestFinished(() => { spy.mockRestore(); });
  return { reached: reached.promise, release: () => { gate.resolve(undefined); } };
};

/** `bare` committed and said born on its card, and the boot of its repo's body `held` there. */
const bornOnCard = async (stood: Stood, bare: string, held: ReturnType<typeof heldRenew>): Promise<void> => {
  committed(bare);
  stood.shared.bus.emit({ type: 'repo.initialised', folder: bare, files: 0, ignored: false, how: 'card', kept: true });
  await held.reached;
};
/** Every boot of a repo's body refused by its store until the test ends: the spy, to count the tries. */
const renewRefused = (): MockInstance<typeof renewDeps.renewRepo> => {
  const refused = vi.spyOn(renewDeps, 'renewRepo').mockRejectedValue(new Error('the store refused'));
  onTestFinished(() => { refused.mockRestore(); });
  return refused;
};
/** `bare` committed, and what the growth of the attachment `before` on it said. */
const grownCommitted = async (before: Booted, bare: string): Promise<string> => {
  committed(bare);
  return orError(await before.grow());
};

/** What a client's calls reach for the folder, through the daemon's router (`serve.ts`). */
const routedTo = (stood: Stood, at: string): ((method: string, params?: Record<string, unknown>) => Promise<Result<unknown, string>>) => {
  const { route } = router(stood.repos);
  return (method, params = {}) => route(method, { repo: at, ...params })?.({ repo: at, ...params }, undefined, AT_WINDOW) ?? Promise.resolve(err(`no ${method}`));
};

/** The first answer of a tool by name, as its row on the wire says it. */
const answerOf = (stood: Stood, tool: string): Promise<unknown> => new Promise((said) => stood.shared.bus.subscribe((e) => { if (e.type === 'tool.result' && e.name === tool) said(e.output); }));

/** The tasks filed in a folder, by its own view. */
const filedIn = (stood: Stood, at: string): number => { const rows = forRepo(stood.shared.store, at).tasks(); return rows.ok ? rows.value.length : -1; };

describe('createRepos', () => {
  it('releases a rejected attachment stop once so the repo can attach again', async () => {
    const store = freshStore(), ended = Promise.withResolvers<undefined>();
    const stop = vi.fn(() => ended.promise);
    const first = await ownedAttachment(store, '/isolated/repo', () => Promise.resolve(ok({ stop })));
    if (!first.ok) throw new Error(first.error);
    try {
      const stopping = first.value.stop();
      expect(first.value.stop()).toBe(stopping);
      expect(ownsWork(store, 'attachment', '/isolated/repo')).toBe(true);
      const refused = expect(stopping).rejects.toThrow('pool close refused');
      ended.reject(new Error('pool close refused'));
      await refused;
      expect(stop).toHaveBeenCalledTimes(1);
      expect(ownsWork(store, 'attachment', '/isolated/repo')).toBe(false);
      const next = await ownedAttachment(store, '/isolated/repo', () => Promise.resolve(ok({ stop: () => Promise.resolve() })));
      if (!next.ok) throw new Error(next.error);
      await expect(first.value.stop()).rejects.toThrow('pool close refused');
      expect(ownsWork(store, 'attachment', '/isolated/repo')).toBe(true);
      await next.value.stop();
      expect(ownsWork(store, 'attachment', '/isolated/repo')).toBe(false);
    } finally { store.close(); }
  });

  it('refuses a second attachment owner before repair and releases ownership after shutdown', async () => {
    const stood = await standUp(madeRepo());
    try {
      const first = stood.repos.all()[0];
      if (first === undefined) throw new Error('no initial attachment');
      const goal = first.store.addGoal('work paused by you');
      if (!goal.ok) throw goal.error;
      first.store.updateGoal(goal.value, { state: 'awaiting', summary: 'paused by you — /resume to continue', heldBy: 'user' });
      const before = first.store.goal(goal.value);
      const duplicate = await attachRepo(stood.shared, { cwd: first.folder, db: ':memory:', auth: first.auth, workers: 'none', preferred: null });
      expect(duplicate.ok).toBe(false);
      if (!duplicate.ok) expect(duplicate.error).toContain('already has a running owner');
      expect(first.store.goal(goal.value)).toEqual(before);
      await stood.repos.release(first.folder);
      const next = await stood.repos.attach(first.folder);
      expect(next.ok).toBe(true);
      expect(first.store.goal(goal.value)).toEqual(before);
    } finally { await stood.close(); }
  });

  // How the last daemon went is read once at its start: a repo attached for the first time long after, when the mark is
  // gone, still says it; one released and attached again says the restart that its release was.
  it('says the user’s stop of Briefy only at a folder’s first attach in the daemon’s life', async () => {
    await withTwo(async (stood, other) => {
      const running = (folder: string): string => {
        const filed = forRepo(stood.shared.store, folder).addTask('still going', 'implement');
        if (!filed.ok) throw filed.error;
        forRepo(stood.shared.store, folder).updateTask(filed.value, { state: 'running', workerId: 'w1' });
        return filed.value;
      };
      const whyOf = (id: string): readonly string[] => {
        const why: string[] = [];
        everyEvent(stood.shared.store, ['task.paused'], {}, (e) => { if (e.type === 'task.paused' && e.taskId === id) why.push(e.why); });
        return why;
      };
      // A folder with work left running by an earlier daemon was attached then, so its mark stands: without one, a
      // repo with no commit and rows under its path is set aside at attach (`renew.ts legacyVerdict`).
      const id = await ensureRepoId(other);
      if (!id.ok) throw id.error;
      stood.shared.store.setMark({ repo: other, id: id.value, roots: [] }, Date.now());
      const first = running(other);
      expect((await stood.repos.attach(other)).ok).toBe(true);
      await stood.repos.release(other);
      const again = running(other);
      expect((await stood.repos.attach(other)).ok).toBe(true);
      expect([whyOf(first), whyOf(again)]).toEqual([[BY_YOUR_STOP], [BY_A_RESTART]]);
    }, { went: BY_YOUR_STOP });
  });

  it('hands a released bare folder to one successor before its old front drains', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'briefy-bare-release-'));
    const stood = await standUp(bare);
    const turns = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const ended = turns.map(() => Promise.withResolvers<undefined>());
    let shutting: Promise<void> | undefined;
    try {
      let before = await attachedTo(stood, bare);
      for (const [at, turn] of turns.entries()) {
        const old = before;
        vi.spyOn(old.front, 'idle').mockReturnValue(turn.promise);
        const stop = old.stop;
        const stopped = vi.spyOn(old, 'stop').mockImplementation(async () => { await stop(); ended[at]?.resolve(undefined); });
        await stood.repos.release(old.folder);
        const [next, same] = await Promise.all([attachedTo(stood, bare), attachedTo(stood, bare)]);
        expect(next).toBe(same);
        expect(next).not.toBe(old);
        expect(next.repo).toBe('');
        expect(stopped).not.toHaveBeenCalled();
        before = next;
      }
      const latestStop = vi.spyOn(before, 'stop'), close = vi.spyOn(stood.shared, 'close');
      shutting = stood.close();
      // Finish the newer retirement first. Shutdown must still await the older front.
      turns[1]?.resolve(undefined);
      await ended[1]?.promise;
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(latestStop).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(stood.shared.store.tasks().ok).toBe(true);
      // That old stop must not clear the successor's admission claim.
      const held = await attachRepo(stood.shared, { cwd: bare, db: ':memory:', auth: before.auth, workers: 'none', preferred: null });
      expect(held.ok).toBe(false);
      turns[0]?.resolve(undefined);
      await shutting;
      expect(latestStop).toHaveBeenCalledTimes(1);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      for (const turn of turns) turn.resolve(undefined);
      await shutting;
      await stood.close();
    }
  });

  it('stops admission and awaits a boot already in flight before shared storage can close', async () => {
    await withTwo(async (stood, other) => {
      const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
      const attach = bootDeps.attachRepo;
      let stopped = 0;
      const boot = vi.spyOn(bootDeps, 'attachRepo').mockImplementation(async (...args) => {
        entered.resolve(undefined); await release.promise;
        const result = await attach(...args);
        if (!result.ok) return result;
        return { ...result, value: { ...result.value, stop: async () => { stopped += 1; await result.value.stop(); } } };
      });
      const attaching = stood.repos.attach(other);
      let stopping: Promise<void> | undefined;
      try {
        await entered.promise;
        stopping = stood.repos.stop();
        expect(stood.repos.stop()).toBe(stopping);
        expect(await stood.repos.attach(other)).toMatchObject({ ok: false });
        expect(stood.shared.store.tasks().ok).toBe(true);
        expect(stopped).toBe(0);
        release.resolve(undefined);
        expect(await attaching).toMatchObject({ ok: false });
        await stopping;
        expect(stopped).toBe(1);
      } finally { release.resolve(undefined); await attaching; await stopping; boot.mockRestore(); }
    });
  });

  it.each([false, true])('closes shared storage after failed retired and live stops before reporting failures (close fails: %s)', async (closeFails) => {
    const bare = mkdtempSync(join(tmpdir(), 'briefy-stop-failure-'));
    const db = join(bare, 'memory.sqlite');
    const retiredTurn = Promise.withResolvers<undefined>(), liveTurn = Promise.withResolvers<undefined>();
    const liveEntered = Promise.withResolvers<undefined>(), checkpointEntered = Promise.withResolvers<undefined>();
    const failedLiveEnded = Promise.withResolvers<undefined>();
    const checkpointTurn = Promise.withResolvers<undefined>();
    const order: string[] = [];
    const checkpoints = vi.spyOn(checkpointDeps, 'checkpointsOff').mockReturnValue({ stop: async () => {
      order.push('checkpoint'); checkpointEntered.resolve(undefined); await checkpointTurn.promise;
    } });
    const stood = await standUp(bare, { db });
    const retiredError = new Error('retired stop failed'), liveError = new Error('live stop failed'), closeError = new Error('shared close failed');
    let closing: Promise<unknown> | undefined;
    try {
      const retired = await attachedTo(stood, bare);
      vi.spyOn(retired.front, 'idle').mockReturnValue(retiredTurn.promise);
      const stopRetired = retired.stop;
      vi.spyOn(retired, 'stop').mockImplementation(async () => { await stopRetired(); order.push('retired'); throw retiredError; });
      await stood.repos.release(bare);
      const live = await attachedTo(stood, bare);
      const stopLive = live.stop;
      vi.spyOn(live, 'stop').mockImplementation(async () => {
        await stopLive(); order.push('failed live'); failedLiveEnded.resolve(undefined); throw liveError;
      });
      const other = await attachedTo(stood, madeRepo());
      const stopOther = other.stop;
      vi.spyOn(other, 'stop').mockImplementation(async () => {
        liveEntered.resolve(undefined); await liveTurn.promise; await stopOther(); order.push('other');
      });
      const goal = stood.shared.store.addGoal('work paused by you');
      if (!goal.ok) throw goal.error;
      expect(stood.shared.store.updateGoal(goal.value, { state: 'awaiting', summary: 'paused by you — /resume to continue', heldBy: 'user' }).ok).toBe(true);
      const before = stood.shared.store.goal(goal.value);
      const closeShared = stood.shared.close;
      const close = vi.spyOn(stood.shared, 'close').mockImplementation(async () => {
        expect(stood.shared.store.goal(goal.value)).toEqual(before);
        await closeShared();
        if (closeFails) throw closeError;
      });
      const closeStore = stood.shared.store.close;
      const storeClose = vi.spyOn(stood.shared.store, 'close').mockImplementation(() => { order.push('store'); closeStore(); });
      closing = stood.close().catch((cause: unknown) => { order.push('reported'); return cause; });
      expect(close).not.toHaveBeenCalled();
      retiredTurn.resolve(undefined);
      await liveEntered.promise;
      await failedLiveEnded.promise;
      expect(close).not.toHaveBeenCalled();
      liveTurn.resolve(undefined);
      // A refused stop must still reach the shared close; race its completion to expose the old early rejection.
      await Promise.race([checkpointEntered.promise, closing]);
      expect(checkpoints).toHaveBeenCalledTimes(1);
      expect(order).toContain('checkpoint');
      expect(order).not.toContain('reported');
      expect(storeClose).not.toHaveBeenCalled();
      checkpointTurn.resolve(undefined);
      const failure = await closing;
      expect(failure).toBeInstanceOf(AggregateError);
      if (!(failure instanceof AggregateError)) throw failure;
      const stops: unknown = failure.errors[0];
      expect(stops).toBeInstanceOf(AggregateError);
      if (!(stops instanceof AggregateError)) throw stops;
      expect(stops.errors).toEqual([retiredError, liveError]);
      expect(failure.errors.slice(1)).toEqual(closeFails ? [closeError] : []);
      expect(close).toHaveBeenCalledTimes(1);
      expect(storeClose).toHaveBeenCalledTimes(1);
      expect(order).toEqual(['retired', 'failed live', 'other', 'checkpoint', 'store', 'reported']);
      const reopened = openStore(db);
      if (!reopened.ok) throw reopened.error;
      try { expect(reopened.value.goal(goal.value)).toEqual(before); } finally { reopened.value.close(); }
    } finally {
      retiredTurn.resolve(undefined); liveTurn.resolve(undefined); checkpointTurn.resolve(undefined);
      await closing;
      await stood.close().catch(() => undefined);
      await stood.shared.close().catch(() => undefined);
      checkpoints.mockRestore();
      rmSync(bare, { recursive: true, force: true });
    }
  });

  // Adding the path again brings an archived repo back, but not every attach may: were the one a `briefy` started in
  // the folder or a freshen reconnect makes to do so, "removed" would last until the next restart. Only an **adoption**
  // un-archives: `/repo add`, the picker, `^Z`.
  onHost('leaves an archived repo archived through a passive attach, and un-archives it on an adoption', async () => {
    await withTwo(async (stood, other) => {
      await stood.shared.save({ archived: [other] });
      expect((await stood.repos.attach(other)).ok).toBe(true);
      expect(stood.shared.config().archived).toEqual([other]);
      expect(stood.shared.config().repos).not.toContain(other);
      // …and the row stays out of `repos.list` while the attachment is in the map.
      const rows = stood.repos.rows();
      expect(rows.ok && rows.value.map((r) => r.repo)).not.toContain(other);
      // The adoption, with the attachment already in the map — the case the drive found: the re-add returned the
      // attachment it already had and never reached the config, so the row never came back.
      expect((await stood.repos.attach(other, { adopt: true })).ok).toBe(true);
      expect(stood.shared.config().archived).toEqual([]);
      expect(stood.shared.config().repos).toContain(other);
      expect(stood.repos.archived(other)).toBe(false);
    });
  });

  it('puts an archived repo back when a task line is filed in it — work is the most explicit act', async () => {
    await withTwo(async (stood, other) => {
      const there = await attachedTo(stood, other);
      await stood.shared.save({ repos: [], archived: [other] });
      expect(stood.repos.archived(other)).toBe(true);
      const joined: string[] = [];
      stood.shared.bus.subscribe((e) => {
        if (e.type === 'repo.joined') joined.push(e.why ?? 'add');
      });
      await workedIn(there);
      expect(stood.shared.config().archived).toEqual([]);
      expect(joined).toEqual(['work']);
    });
  });

  // A card crosses to every client, and one attached to another repo that answers it must not be told "that card is
  // closed" while it stands open. The answer goes to the repo it lives in.
  it('answers a card from another repo’s client in the repo it was asked in, and says why once it is closed', async () => {
    await withTwo(async (stood, other) => {
      const [here, there] = [stood.repos.all()[0], await attachedTo(stood, other)];
      if (here === undefined) throw new Error('the first repo did not attach');
      const card = there.asker.ask('Your ChatGPT plan’s usage limit is reached', ['Manage usage', 'Wait'], { kind: 'question' });
      const questionId = there.asker.pending()[0]?.questionId ?? '';
      const { handlers } = handlersFor(here);
      // Open on this repo's screen too: restored to a client that attaches here, and never called closed.
      expect(await handlers.get('status')?.({})).toMatchObject({ ok: true, value: { pending: [{ questionId }] } });
      expect(await handlers.get('question.why')?.({ questionId })).toEqual({ ok: false, error: 'that card is still open' });
      expect(here.asker.answer(questionId, 'its reset now')).toBe(true);
      expect(await card).toBe('its reset now');
      expect(here.asker.answer(questionId, 'Wait')).toBe(false);
      expect(here.asker.closed(questionId)?.why).toBe('it was already answered: its reset now');
    });
  });

  // A repo can be deleted and a new folder made at its path while a pane stays attached: the pane must not keep the old
  // repo's pool, board and card, nor a task typed into it run `git config --local` in a folder with no `.git`. A cached
  // attachment answers for a folder only while the folder is what it booted in.
  it('drops a cached attachment whose folder lost its repo, and boots the bare folder afresh', async () => {
    await withWatched(async (stood, other, { before, stopped }) => {
      rmSync(join(other, '.git'), { recursive: true, force: true });
      const after = await attachedTo(stood, other);
      expect(after).not.toBe(before);
      expect(after.repo).toBe('');
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(stood.repos.all()).toHaveLength(2);
    });
  });

  // R20 review of repo-identity, row 4: git failing to answer — no process to spawn, a folder it cannot enter, a
  // timeout — read as "this folder has no repo". The live attachment was dropped and its workers with it, and the
  // re-boot behind it set the repo's rows aside as "empty now" and removed its checkouts. git's silence is not
  // git's answer: the attachment is kept, the attach says it could not tell, and the next one asks again.
  it('keeps a live attachment when git cannot answer, and says it could not tell', async () => {
    await withWatched(async (stood, other, { before, stopped }) => {
      expect(refusal(await withoutGit(() => stood.repos.attach(other)))).toContain('could not tell');
      expect(stopped).not.toHaveBeenCalled();
      expect(stood.repos.all()).toContain(before);
      // Nothing was set aside behind its back: the same attachment answers once git does.
      expect(await attachedTo(stood, other)).toBe(before);
      // The boot itself refuses too, so a first attach with no git never boots a bare attachment over a repo.
      const booted = await withoutGit(() => attachRepo(stood.shared, { cwd: other, db: ':memory:', workers: 'none' }));
      expect(booted.ok).toBe(false);
    });
  });

  onHost('drops a cached attachment when a different repo is at its path, and the new one carries its own mark', async () => {
    await withTwo(async (stood, other) => {
      const before = await attachedTo(stood, other);
      rmSync(other, { recursive: true, force: true });
      mkdirSync(other);
      execFileSync('git', ['init', '-q', other]);
      // Two clients ask during the same moment: one stop, one boot.
      const [a, b] = await Promise.all([stood.repos.attach(other), stood.repos.attach(other)]);
      if (!a.ok || !b.ok) throw new Error('did not attach');
      expect(a.value).toBe(b.value);
      expect(a.value).not.toBe(before);
      expect(a.value.mark).not.toBe('');
      expect(a.value.mark).not.toBe(before.mark);
      expect(stood.repos.all().filter((x) => x.folder === other)).toHaveLength(1);
    });
  });

  // Item 17: a birth said of a folder whose attachment is already its repo — a repo with no commits getting its first one —
  // changes nothing about which attachment serves it. It is kept, never stopped, and still the one a bare call reaches.
  it('keeps a repo’s own attachment through a birth said of its folder: nothing stopped, the same one served', async () => {
    await withTwo(async (stood) => {
      const first = stood.repos.all()[0];
      if (first === undefined) throw new Error('no first');
      const stopped = vi.spyOn(first, 'stop');
      stood.shared.bus.emit({ type: 'repo.initialised', folder: first.folder, files: 0, ignored: false, how: 'card' });
      const again = await attachedTo(stood, first.folder);
      expect({ stopped: stopped.mock.calls.length, same: again === first, phone: stood.repos.of('') === first }).toEqual({ stopped: 0, same: true, phone: true });
    });
  });

  // After `!git init` in the composer makes the folder a repo, no turn may still say "not a git repo". The attach
  // is where the daemon reads the folder, so it is where it finds out: the card's own event, marked as by hand —
  // and the attachment grows into the repo in place, the same one before and after.
  it('finds a bare folder that became a repo by hand: says so once, marked by hand, and grows the same attachment', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'briefy-bare-'));
    const stood = await standUp(madeRepo());
    try {
      const before = await attachedTo(stood, bare);
      expect(before.repo).toBe('');
      const stopped = vi.spyOn(before, 'stop');
      const heard = births(stood.shared.bus);
      // Nothing to say while the folder stays what it was.
      expect(await attachedTo(stood, bare)).toBe(before);
      expect(heard).toEqual([]);
      execFileSync('git', ['init', '-q', bare]);
      const after = await attachedTo(stood, bare);
      expect({ same: after === before, repo: after.repo, stopped: stopped.mock.calls.length, heard }).toEqual({ same: true, repo: before.folder, stopped: 0, heard: ['hand'] });
      // The client re-attaches on hearing it: the same attachment back, and no second event.
      expect(await attachedTo(stood, bare)).toBe(after);
      expect(heard).toEqual(['hand']);
    } finally {
      await stood.close();
    }
  });

  // Item 17 (the first-time walk, 2026-11-28): the card's yes cut the turn that asked and sent its line again on a second
  // attachment. The folder grows under the turn instead: nothing cancelled, and the same attachment answers as the repo.
  it('never cancels the turn of a folder that grows into a repo under it', async () => {
    const { stood, bare, before } = await bareBeside('briefy-born-');
    const cancelled = vi.spyOn(before.front, 'cancel');
    committed(bare);
    stood.shared.bus.emit({ type: 'repo.initialised', folder: before.folder, files: 0, ignored: false, how: 'card', kept: true });
    await before.growing();
    expect({ cancelled: cancelled.mock.calls.length, repo: before.repo, same: stood.repos.of(bare) === before }).toEqual({ cancelled: 0, repo: bare, same: true });
  });

  // The first-time walk's item 17, 2026-11-28: the git card stays up when you stop the turn that raised it, and a yes on it
  // then ran inside that turn's stopped scope — the first commit's git calls were refused ("planned work stopped for
  // shutdown"), the folder was left with a `.git` and no commit, and nobody heard of a birth. The birth is the card's: the
  // folder is made and said, and grows in place. The stopped turn files nothing.
  it('makes the folder a repo on a yes given after the turn that raised the card was stopped, and files nothing', async () => {
    const b = await onBare('briefy-stopped-');
    const heard = births(b.stood.shared.bus);
    // Waited for as an event, for as long as the test may run: a birth is a dozen git calls, one after another.
    const born = new Promise<void>((said) => b.stood.shared.bus.subscribe((e) => { if (e.type === 'repo.initialised') said(); }));
    void b.before.front.run(LINE);
    const id = await b.card;
    expect(b.before.front.cancel()).toBe(true);
    expect(b.stood.shared.asker.answer(id, 'y')).toBe(true);
    await born;
    expect(heard).toEqual(['card']);
    const after = await attachedTo(b.stood, b.bare);
    expect({ same: after === b.before, repo: after.repo, turns: b.turns.n, filed: filedIn(b.stood, b.bare) }).toEqual({ same: true, repo: b.bare, turns: 1, filed: 0 });
  });

  // Item 17: the yes files the line in the turn that asked — one turn, one task, on the attachment the folder had, which the
  // phone and a second window reach as well. On main the turn was cut, and the client's line went out a second time.
  it('files the line in its own turn once the card says yes: one turn, one task, the same attachment', async () => {
    const b = await onBare('briefy-grows-');
    const started: string[] = [];
    b.stood.shared.bus.subscribe((e) => { if (e.type === 'turn.started') started.push(e.input); });
    const ran = b.before.front.run(LINE);
    b.stood.shared.asker.answer(await b.card, 'y');
    const said = await ran;
    expect({ turns: b.turns.n, started: started.filter((line) => line === LINE).length, filed: said.ok ? said.value.filed.length : -1, rows: filedIn(b.stood, b.bare), repo: b.before.repo }).toEqual({ turns: 1, started: 1, filed: 1, rows: 1, repo: b.bare });
    expect(await attachedTo(b.stood, b.bare)).toBe(b.before);
    expect(b.stood.repos.of(b.bare)).toBe(b.before);
  });

  it('keeps a line’s work as able to open by the repo that files it: one its folder became, and one another repo was sent', async () => {
    vi.stubEnv('BRIEFY_JAIL', '');
    onTestFinished(() => { vi.unstubAllEnvs(); holdSettings({}); });
    const b = await onBare('briefy-grows-open-', {}, { adapters: [openableWorker()] }), [open, shut] = [await rootOf(madeRepo()), await rootOf(madeRepo())];
    // With a commit to file from: a repo that has none asks to be set up first.
    for (const at of [open, shut]) committed(at);
    // Set for every project: a folder seen for the first time keeps no setting of its own that takes the sandbox off.
    holdSettings({ [EVERY]: { ownWork: 'open' }, [shut]: { ownWork: 'sandbox' } });
    const facts = (at: string): readonly unknown[] => { const rows = forRepo(b.stood.shared.store, at).tasks(); return rows.ok ? rows.value.map((row) => row.origin?.facts) : [rows.error]; };
    // Typed straight to the board: a chat with one session runs no turn as the user, so what it files is not marked theirs.
    const ran = b.before.front.run(LINE, { as: 'task', here: true, sender: 'typed' });
    b.stood.shared.asker.answer(await b.card, 'y');
    await ran;
    expect(facts(b.bare)).toEqual([{ ranAsPerson: true, mayOpen: true }]);
    // The origin as the repo the line was typed in had it, whichever that was.
    for (const [at, mayOpen] of [[open, undefined], [shut, true]] as const) await b.stood.shared.fileIn?.current(at, LINE, { origin: { kind: 'typed', ref: 't1', facts: { ranAsPerson: true, mayOpen } } });
    expect([open, shut].map(facts)).toEqual([[{ ranAsPerson: true, mayOpen: true }], [{ ranAsPerson: true }]]);
  });

  // Item 17's two halves of Esc: the client sends `turn.cancel` only while `status` says busy, and the turn that asked
  // was held up on the growth. Busy throughout, the stop lands at once, nothing is filed, and the folder still becomes a repo.
  it('stays busy while the folder grows, and Esc then files nothing while the folder still becomes a repo', async () => {
    const b = await onBare('briefy-grows-esc-');
    const held = heldRenew();
    const call = routedTo(b.stood, b.bare);
    const turn = new Promise<string>((started) => b.stood.shared.bus.subscribe((e) => { if (e.type === 'turn.started' && e.input === LINE) started(e.turnId); }));
    const answered = answerOf(b.stood, 'delegate');
    const ran = call('turn.run', { input: LINE });
    b.stood.shared.asker.answer(await b.card, 'y');
    await held.reached;
    const status = await call('status');
    const stopped = await call('turn.cancel', { turnId: await turn });
    held.release();
    await ran;
    expect({ busy: status.ok && typeof status.value === 'object' && status.value !== null && 'busy' in status.value ? status.value.busy : null, stopped: stopped.ok ? stopped.value : stopped.error, answer: await answered, filed: filedIn(b.stood, b.bare), turns: b.turns.n }).toEqual({ busy: true, stopped: true, answer: 'tool call cancelled', filed: 0, turns: 1 });
    expect((await attachedTo(b.stood, b.bare)).repo).toBe(b.bare);
  });

  // PR #509's blocker: a chat on its own CLI calls Briefy's tools through the bridge on its own turn, and a second
  // attachment's front knew no such turn. Grown in place, the turn that asked answers them on the same front: the
  // `delegate` that raised the card files the line, and the next call of the same turn is answered on the grown folder.
  it('answers the chat’s tools through the bridge on the grown attachment, in the turn that asked', async () => {
    // A CLI's own name for its turn's tools: as long as the wire's shortest (`rpc.ts`).
    const owner = 'c'.repeat(64), ended = Promise.withResolvers<undefined>();
    const b = await onBare('briefy-grows-tools-', { after: ended.promise, own: true });
    const call = routedTo(b.stood, b.bare);
    const started = new Promise<void>((said) => b.stood.shared.bus.subscribe((e) => { if (e.type === 'turn.started' && e.input === LINE) said(); }));
    const ran = call('turn.run', { input: LINE, toolOwner: owner });
    await started;
    const listed = await call('front.tools', { action: 'list', owner });
    const token = listed.ok && typeof listed.value === 'object' && listed.value !== null && 'turn' in listed.value ? listed.value.turn : null;
    const filing = call('front.tools', { action: 'call', owner, turn: token, name: 'delegate', input: BRIEF });
    const card = await b.card;
    b.stood.shared.asker.answer(card, 'y');
    const filed = await filing;
    const board = await call('front.tools', { action: 'call', owner, turn: token, name: 'board', input: {} });
    ended.resolve(undefined);
    await ran;
    expect({ repo: b.before.repo, filed: filed.ok && typeof filed.value === 'string' && filed.value.startsWith('→ '), board: board.ok ? 'answered' : board.error, rows: filedIn(b.stood, b.bare), turns: b.turns.n }).toEqual({ repo: b.bare, filed: true, board: 'answered', rows: 1, turns: 1 });
  });

  // Item 17: a stop that lands while the repo's body boots waits for it, and stops that body rather than swap it in.
  it('settles a shutdown that lands while the folder grows, and never swaps the stopped body in', async () => {
    const { stood, bare, before } = await bareBeside('briefy-grows-stop-');
    const held = heldRenew();
    await bornOnCard(stood, bare, held);
    const closing = stood.close();
    held.release();
    await closing;
    expect({ repo: before.repo, owned: ownsWork(stood.shared.store, 'attachment', bare) }).toEqual({ repo: '', owned: false });
  });

  // Item 17: a repo's body that cannot boot (no jail on the machine, a store that refused) leaves the bare one serving —
  // chat goes on — and the next attach asks again.
  it('keeps the bare attachment serving when the repo’s body cannot boot, and grows it on the next attach', async () => {
    const { stood, bare, before } = await bareBeside('briefy-grows-failed-');
    const refused = vi.spyOn(renewDeps, 'renewRepo').mockRejectedValueOnce(new Error('the store refused'));
    onTestFinished(() => { refused.mockRestore(); });
    const failed = await grownCommitted(before, bare);
    const kept = { repo: before.repo, owned: ownsWork(stood.shared.store, 'attachment', bare) };
    const after = await attachedTo(stood, bare);
    expect({ failed, kept, same: after === before, repo: after.repo, here: stood.repos.all().filter((x) => x.folder === bare).length }).toEqual({ failed: 'the store refused', kept: { repo: '', owned: false }, same: true, repo: bare, here: 1 });
  });

  // The review of item 17: a call made while the folder grows waited on nothing, and answered from the bare body —
  // `repo.state` said "not a git repo" right after the birth. It waits for the growth, and answers from the repo.
  it('answers a call made while the folder grows from the repo it is becoming', async () => {
    const { stood, bare } = await bareBeside('briefy-grows-call-');
    const held = heldRenew();
    const call = routedTo(stood, bare);
    await bornOnCard(stood, bare, held);
    const state = call('repo.state');
    held.release();
    const answered = await state;
    expect(answered.ok ? 'answered' : answered.error).toBe('answered');
  });

  // …a refit queued behind a turn the front closed under opened a session nobody would close.
  it('opens no session for a refit that comes after its front closed', async () => {
    const opened = { n: 0 };
    const models = vi.spyOn(providers, 'candidates').mockImplementation((_auth, ctx) => onlyModel('scripted:chat', () => { opened.n += 1; return delegating(ctx, { n: 0 }); }));
    onTestFinished(() => { models.mockRestore(); });
    const { before } = await bareBeside('briefy-grows-refit-', { preferred: 'scripted:chat' });
    await before.front.close();
    const was = opened.n;
    await before.front.refit();
    expect(opened.n).toBe(was);
  });

  // …a body that keeps failing to boot had every attach say the birth again, and every client attach again on it.
  it('says a birth by hand once however often the repo’s body fails to boot', async () => {
    const { stood, bare, before } = await bareBeside('briefy-grows-fails-');
    renewRefused();
    const heard = births(stood.shared.bus);
    execFileSync('git', ['init', '-q', bare]);
    const served = [await attachedTo(stood, bare), await attachedTo(stood, bare), await attachedTo(stood, bare)];
    expect({ heard, repo: before.repo, same: served.every((x) => x === before) }).toEqual({ heard: ['hand'], repo: '', same: true });
  });

  // …a growth a filing set going itself — the offer found the folder a repo already, the model's own `git init` — told no
  // client, so no window attached to the repo. It is said as a birth by hand, kept.
  it('says the birth of a folder a filing found already a repo, and files the line there', async () => {
    const { stood, bare, before } = await bareBeside('briefy-grows-found-');
    const kept: boolean[] = [];
    stood.shared.bus.subscribe((e) => { if (e.type === 'repo.initialised') kept.push(e.kept === true); });
    const heard = births(stood.shared.bus);
    committed(bare);
    const said = await before.front.run('delegate: add a README');
    expect({ heard, kept, ack: said.ok && said.value.text.startsWith('→ '), filed: filedIn(stood, bare) }).toEqual({ heard: ['hand'], kept: [true], ack: true, filed: 1 });
  });

  // …a throw while the repo's loops start left a half-started body swapped in. The bare body serves on as it was, its claim
  // its own, and the next growth boots the repo's body again.
  it('keeps the bare body serving when the repo’s loops fail to start, and grows on the next try', async () => {
    const { stood, bare, before } = await bareBeside('briefy-grows-throws-');
    const thrown = vi.spyOn(spillDeps, 'spill').mockImplementationOnce(() => { throw new Error('the spill would not start'); });
    onTestFinished(() => { thrown.mockRestore(); });
    const failed = await grownCommitted(before, bare);
    const kept = { repo: before.repo, bareClaim: ownsWork(stood.shared.store, 'attachment', `folder ${bare}`), repoClaim: ownsWork(stood.shared.store, 'attachment', bare) };
    const again = await before.grow({ again: true });
    expect({ failed, kept, again: again.ok ? again.value : again.error, repo: before.repo }).toEqual({ failed: 'the spill would not start', kept: { repo: '', bareClaim: true, repoClaim: false }, again: 'grown', repo: bare });
  });

  // …a growth that kept failing had every call boot the repo's body again after it answered, and the person's own calls
  // wait for each boot. Stops and status answer with no boot at all, and the folder's other calls wait for its back-off.
  it('boots a failing repo body once across many calls, and never for a stop or a status', async () => {
    const { stood, bare } = await bareBeside('briefy-grows-storm-');
    const refused = renewRefused();
    const call = routedTo(stood, bare);
    execFileSync('git', ['init', '-q', bare]);
    await attachedTo(stood, bare);
    const tried = refused.mock.calls.length;
    const quick = [await call('status'), await call('turn.cancel', { turnId: 't9' })].map((r) => r.ok);
    const afterQuick = refused.mock.calls.length;
    for (const state of [await call('repo.state'), await call('repo.state'), await call('repo.state')]) expect(state.ok).toBe(false);
    expect({ tried, quick, afterQuick, after: refused.mock.calls.length }).toEqual({ tried: 1, quick: [true, true], afterQuick: 1, after: 1 });
  });

  // Item 17, the phone's side: a daemon started in a bare folder serves every call that names no repo from that folder's
  // attachment (`of('')`) — the one that grows, never a dropped one, and the one two windows attaching at once both reach.
  it('grows the daemon’s own bare folder in place: the phone and two windows reach the one attachment', async () => {
    const bare = repoKey(mkdtempSync(join(tmpdir(), 'briefy-first-bare-')));
    const stood = await standUp(bare);
    try {
      const first = stood.repos.of('');
      const heard = births(stood.shared.bus);
      execFileSync('git', ['init', '-q', bare]);
      const [one, two] = await Promise.all([attachedTo(stood, bare), attachedTo(stood, bare)]);
      expect({ one: one === first, two: two === first, phone: stood.repos.of('') === first, repo: first?.repo, heard }).toEqual({ one: true, two: true, phone: true, repo: bare, heard: ['hand'] });
    } finally {
      await stood.close();
    }
  });

  // …and never takes a birth of its own for one by hand: `git init` and the first commit are two git calls with
  // a gap, and an attach in that gap — a call on the bare attachment, `serve.ts` — found `.git`, said `hand`, and
  // one birth went out twice over three attachments (E90 caught it). The offer marks what it is making.
  it('says nothing of a birth of its own in progress: one event, the card’s, however many attach meanwhile', async () => {
    const bare = repoKey(mkdtempSync(join(tmpdir(), 'briefy-making-')));
    const stood = await standUp(madeRepo());
    try {
      const before = await attachedTo(stood, bare);
      const heard = births(stood.shared.bus);
      stood.shared.bus.subscribe((e) => {
        if (e.type === 'question.asked') setTimeout(() => void stood.shared.asker.answer(e.questionId, 'y'), 0);
      });
      const raised = await stood.repos.offer(bare);
      if (!raised.ok) throw new Error(raised.error);
      const birth = { settled: false };
      void raised.value.settled.then(() => {
        birth.settled = true;
      });
      // Attach as fast as the loop allows until the birth has settled: each lands in the gap, or after the card's
      // own event — the bare attachment until then, never a second bare one, and the real one after.
      const seen = new Set<Booted>();
      while (!birth.settled) seen.add(await attachedTo(stood, bare));
      // …and the attachment it lands on is the bare one, grown (item 17): never a second one.
      expect(heard).toEqual(['card']);
      expect([...seen]).toEqual([before]);
      expect((await attachedTo(stood, bare)).repo).toBe(bare);
    } finally {
      await stood.close();
    }
  });
});

// An attachment nothing holds for the wait lets go of its front and its looks, as an editor stops an idle language
// server; the next attach boots it.
describe('an attachment nobody uses', () => {
  // The daemon's own holds; the slots are read from the stood daemon's, and the schedules from the config file.
  /** The config file's schedules, as another hand or `/every` leaves them. */
  const scheduling = async (schedules: Config['schedules']): Promise<void> => {
    const kept = await writeConfig(paths.config, { schedules });
    if (!kept.ok) throw new Error(kept.error);
  };
  type Held = Pick<RepoHolds, 'clients' | 'working' | 'timers'>;
  const LET_GO: Held = { clients: 0, working: false, timers: 0 };
  type Idling = { readonly stood: Stood; readonly other: string; readonly before: Booted; readonly runOut: () => void; /** The clock run out, and one started over it. */ readonly again: () => Promise<void>; readonly looks: { on: number; off: number } };

  /** A daemon whose attachments idle on a clock the test runs out, the second repo attached, and the bus listeners
   *  that repo's attachment takes and gives back counted. */
  const idling = async (holds: Held, run: (i: Idling) => Promise<void>): Promise<void> => {
    const timers: (() => void)[] = [];
    await scheduling([]);
    const stood = await standUp(madeRepo(), {}, { repos: { idle: { afterMs: 1000, holds: () => holds, after: (_ms, fn) => { timers.push(fn); return () => undefined; } } } });
    try {
      const other = await rootOf(madeRepo());
      const looks = { on: 0, off: 0 };
      const forRepo = stood.shared.bus.forRepo.bind(stood.shared.bus);
      vi.spyOn(stood.shared.bus, 'forRepo').mockImplementation((repo) => {
        const bus = forRepo(repo);
        // The bus is scoped by the folder's key, which drops the `/private` that the toplevel keeps.
        return !sameKey(repo, other) ? bus : { ...bus, subscribe: (l) => { looks.on += 1; const off = bus.subscribe(l); return () => { looks.off += 1; off(); }; } };
      });
      const before = await attachedTo(stood, other);
      // Its clock is the last one the attach started.
      const runOut = (): void => { timers.at(-1)?.(); };
      const again = async (): Promise<void> => {
        const clocks = timers.length;
        runOut();
        await vi.waitFor(() => { expect(timers).toHaveLength(clocks + 1); });
      };
      await run({ stood, other, before, looks, runOut, again });
    } finally {
      await stood.close();
    }
  };

  it('stops its front and every look it took once nothing holds it, and boots again on the next attach', async () => {
    await idling(LET_GO, async ({ stood, other, before, looks, runOut }) => {
      const [closed, stopped] = [vi.spyOn(before.front, 'close'), vi.spyOn(before, 'stop')];
      runOut();
      await vi.waitFor(() => { expect(stopped).toHaveBeenCalledTimes(1); });
      expect(closed).toHaveBeenCalledTimes(1);
      expect(looks.on).toBeGreaterThan(0);
      expect(looks.off).toBe(looks.on);
      expect(stood.repos.all()).not.toContain(before);
      // A call naming the folder boots it again, as the client's own re-attach does.
      expect(stood.repos.rebooting(other)).not.toBeNull();
      const again = await attachedTo(stood, other);
      expect(again).not.toBe(before);
      expect(stood.repos.all()).toContain(again);
      expect(stood.repos.rebooting(other)).toBeNull();
    });
  });

  // The dry run's repo is released for good and then deleted (walk 6, 2026-11-29): a call still naming it while it
  // stopped booted a whole new attachment there. One let go for want of use still wakes (above); this one never does —
  // attached, let go with its stop still running, or let go and asleep when the release comes.
  it.each(['attached', 'let go, stopping', 'let go, asleep'] as const)('boots no successor for a folder released for good when %s, while it stops or after', async (was) => {
    await idling(LET_GO, async ({ stood, before, runOut }) => {
      const drained = Promise.withResolvers<undefined>();
      if (was !== 'let go, asleep') vi.spyOn(before.front, 'idle').mockReturnValue(drained.promise);
      const stop = before.stop;
      let ended = false;
      vi.spyOn(before, 'stop').mockImplementation(async () => { await stop(); ended = true; });
      if (was !== 'attached') runOut();
      if (was !== 'attached') await vi.waitFor(() => { expect(stood.repos.all()).not.toContain(before); });
      // Asleep: its stop has ended and the stop's own entry is gone, so only the asleep set could wake it.
      if (was === 'let go, asleep') await vi.waitFor(() => { expect(ended).toBe(true); });
      if (was === 'let go, asleep') await new Promise<void>((resolve) => { setImmediate(resolve); });
      const released = stood.repos.release(before.folder);
      expect(stood.repos.rebooting(before.folder)).toBeNull();
      drained.resolve(undefined);
      await released;
      expect(stood.repos.rebooting(before.folder)).toBeNull();
      expect(stood.repos.all()).not.toContain(before);
    });
  });

  it('keeps an attachment whose work runs', async () => {
    await idling({ ...LET_GO, working: true }, async ({ stood, before, again }) => {
      const stopped = vi.spyOn(before, 'stop');
      await again();
      expect(stopped).toHaveBeenCalledTimes(0);
      expect(stood.repos.all()).toContain(before);
    });
  });

  /** `day HH:MM` half a day from now: run this morning or tonight, and not due again within the wait. */
  const halfADayOff = (): string => {
    const at = new Date(Date.now() + HALF_DAY_MS);
    return `day ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  };

  /** A released folder with a line set for half a day from now. */
  const letGo = (run: (i: Idling, overdue: Config['schedules'][number]) => Promise<void>): Promise<void> =>
    idling(LET_GO, async (i) => {
      const tonight = { folder: i.other, when: halfADayOff(), line: 'the nightly line', last: Date.now() };
      await scheduling([tonight]);
      await i.again();
      await run(i, { ...tonight, last: 0 });
    });
  const foldersOf = (i: Pick<Idling, 'stood'>): readonly string[] => i.stood.repos.all().map((b) => b.folder);
  /** Released and asleep still, one wait on. */
  const sleepsOn = async (i: Pick<Idling, 'stood' | 'before' | 'again'>): Promise<void> => {
    await i.again();
    expect(foldersOf(i)).not.toContain(i.before.folder);
  };
  /** Booted again at the wait's end. */
  const wakes = async (i: Pick<Idling, 'stood' | 'before' | 'runOut'>): Promise<void> => {
    i.runOut();
    await vi.waitFor(() => { expect(foldersOf(i)).toContain(i.before.folder); });
  };

  // The two holds read here rather than handed in by the daemon (review of #932): a task of the folder's waiting for a
  // slot and a schedule of its due each keep it; another folder's keep nothing.
  it("keeps an attachment with a task of its waiting for a slot or a schedule of its due, and not for another folder's", async () => {
    await idling(LET_GO, async ({ stood, other, before, runOut, again }) => {
      const stopped = vi.spyOn(before, 'stop');
      const { slots, store } = stood.shared;
      const filed = (repo: string): string => { const t = forRepo(store, repo).addTask(`a task of ${repo}`, 'implement'); return t.ok ? t.value : ''; };
      const [mine, theirs] = [filed(before.repo), filed(stood.repos.of('')?.repo ?? '')];
      let queued = [mine];
      const state = slots.state;
      vi.spyOn(slots, 'state').mockImplementation(() => ({ ...state(), waiting: queued.length }));
      vi.spyOn(slots, 'positionOf').mockImplementation((id) => queued.indexOf(id) + 1);
      /** The clock run out, and started over: the folder stays. */
      const stays = async (): Promise<void> => {
        await again();
        expect(stopped).toHaveBeenCalledTimes(0);
      };
      await stays();
      queued = [];
      await scheduling([{ folder: other, when: 'hour', line: 'the hourly line', last: 0 }]);
      await stays();
      queued = [theirs];
      await scheduling([{ folder: stood.repos.of('')?.folder ?? '', when: 'hour', line: 'the hourly line', last: 0 }]);
      runOut();
      await vi.waitFor(() => { expect(stopped).toHaveBeenCalledTimes(1); });
    });
  });

  // A released folder's schedule still runs (review of #932): its look went with its attachment, so the folder sleeps
  // on the same wait and is booted again once a schedule of its falls due within it — never before.
  it('boots a released folder again once a schedule of its falls due within the wait, and not while none is', async () => {
    await letGo(async (i, overdue) => {
      // Released, and asleep on a clock of its own.
      expect(i.stood.repos.all()).not.toContain(i.before);
      await sleepsOn(i);
      await scheduling([overdue]);
      // Released here and to be woken, so the daemon stays for it.
      expect(await i.stood.repos.scheduled(1000)).toBe(1);
      await wakes(i);
      expect(i.stood.repos.all()).not.toContain(i.before);
    });
  });

  // The fault (2026-11-24): `/every` wrote the file and the wake read the copy made at boot, so a line set while the
  // daemon ran was never seen, and one taken off was seen for good.
  it('sees a line typed while the daemon runs, and lets go of one taken off', async () => {
    await idling(LET_GO, async ({ stood, other, before, runOut, again }) => {
      const typed = repoKey(other);
      expect(await scheduleCommand(typed, ['hour', 'the', 'hourly', 'line'], { ask: yes, now: Date.now() - HALF_DAY_MS })).toContain('every hour');
      await again();
      expect(stood.repos.all()).toContain(before);
      expect(await scheduleCommand(typed, ['off', '1'], { ask: yes })).toContain('off: every hour');
      runOut();
      await vi.waitFor(() => { expect(stood.repos.all()).not.toContain(before); });
    });
  });

  it('keeps a folder out of the sidebar asleep however due its line is, and wakes it once it is back', async () => {
    await idling(LET_GO, async (i) => {
      const overdue = { folder: repoKey(i.other), when: halfADayOff(), line: 'the nightly line', last: 0 };
      await scheduling([overdue]);
      const archived = await writeConfig(paths.config, { archived: [repoKey(i.other)] });
      expect(archived.ok).toBe(true);
      await i.again();
      await sleepsOn(i);
      await writeConfig(paths.config, { archived: [] });
      await wakes(i);
      // Waking runs nothing by itself: the attachment's own clock marks the line as run, once.
      expect((await readConfig(paths.config)).schedules).toEqual([overdue]);
    });
  });

  // A start opens no folder for a line on a clock (2026-11-25): one it was down for waits for its folder to be opened.
  it('opens no folder at the daemon\'s start, however due its line is, and is not held by a line it cannot run', async () => {
    const [due, opened] = [await rootOf(madeRepo()), await rootOf(madeRepo())];
    await scheduling([{ folder: repoKey(due), when: 'hour', line: 'the hourly line', last: 0 }]);
    const stood = await standUp(madeRepo(), {}, { repos: { idle: { afterMs: 1000, holds: () => LET_GO, after: () => () => undefined } } });
    try {
      await attachedTo(stood, opened);
      expect(stood.repos.rebooting(repoKey(due))).toBeNull();
      expect(stood.repos.all().filter((b) => sameKey(b.folder, due))).toEqual([]);
      // Nothing can run it until the folder is opened, so neither its missed time nor one due within the wait holds the daemon.
      expect(await stood.repos.scheduled(1000)).toBe(0);
      await scheduling([{ folder: repoKey(due), when: halfADayOff(), line: 'the nightly line', last: Date.now() }]);
      expect(await stood.repos.scheduled(HALF_DAY_MS * 2)).toBe(0);
      /** How many hold the daemon with one missed hourly line kept under `folder`. */
      const holdsFor = async (folder: string): Promise<number> => {
        await scheduling([{ folder: repoKey(folder), when: 'hour', line: 'the hourly line', last: 0 }]);
        return stood.repos.scheduled(1000);
      };
      // The same missed line in the folder that is open holds it.
      expect(await holdsFor(opened)).toBe(1);
      // A line an earlier build kept under the subfolder a folder was opened in holds too, as that folder's clock runs it;
      // a repository of its own inside an open one does not.
      const sub = join(await rootOf(madeRepo()), 'sub');
      mkdirSync(sub);
      await attachedTo(stood, sub);
      expect(await holdsFor(sub)).toBe(1);
      const inner = join(opened, 'inner');
      execFileSync('git', ['init', '-q', inner]);
      expect(await holdsFor(inner)).toBe(0);
    } finally {
      await stood.close();
    }
  });

  it('is held by a line an earlier build kept under the subfolder the daemon started in', async () => {
    const sub = join(await rootOf(madeRepo()), 'sub');
    mkdirSync(sub);
    await scheduling([{ folder: repoKey(sub), when: 'hour', line: 'the hourly line', last: 0 }]);
    const stood = await standUp(sub, {}, { repos: { idle: { afterMs: 1000, holds: () => LET_GO, after: () => () => undefined } } });
    try {
      expect(await stood.repos.scheduled(1000)).toBe(1);
    } finally {
      await stood.close();
    }
  });

  it.each(['', '{"schedules":[{"fol', '{"schedules":"half"}', '{"archived":5}'])('keeps its wake over a config read torn as %j, and wakes once the file is whole', async (torn) => {
    await letGo(async (i, overdue) => {
      await writeFile(paths.config, torn);
      await i.again();
      await scheduling([overdue]);
      await wakes(i);
    });
  });

  // A released folder gone from disk held the daemon for good, its wake failing at every wait: gone as on a drive
  // unplugged for a while, it holds nothing, is asked again quietly, and wakes once it is back.
  it('is not held by a released folder that is gone, tries no boot for it, and wakes it once it is back', async () => {
    await letGo(async (i, overdue) => {
      const boot = vi.spyOn(bootDeps, 'attachRepo'), said = vi.spyOn(logDeps, 'log'), away = `${i.other}-away`;
      onTestFinished(() => { boot.mockRestore(); said.mockRestore(); });
      renameSync(i.other, away);
      await scheduling([overdue]);
      expect(await i.stood.repos.scheduled(1000)).toBe(0);
      await sleepsOn(i);
      expect([boot.mock.calls.length, said.mock.calls.filter(([line]) => line.includes('could not be woken')).length, i.stood.repos.all()]).toEqual([0, 0, [expect.anything()]]);
      renameSync(away, i.other);
      expect(await i.stood.repos.scheduled(1000)).toBe(1);
      await wakes(i);
    });
  });

  /** A second folder attached, then released on its own clock; `first` runs between the two. */
  const releasedNear = async (i: Idling, first: (near: string) => Promise<void> = () => Promise.resolve()): Promise<string> => {
    const near = await rootOf(madeRepo()), held = await attachedTo(i.stood, near);
    await first(near);
    i.runOut();
    await vi.waitFor(() => { expect(foldersOf(i)).not.toContain(held.folder); });
    return near;
  };

  // The disk is looked at before the lists are read: a folder released while the look is out is asleep by then.
  it('counts a folder released while it looks at the disk', async () => {
    await letGo(async (i) => {
      const look = Promise.withResolvers<boolean>();
      let asked = Promise.resolve(0);
      await releasedNear(i, async (near) => {
        // Nothing due within the wait, so its clock lets it go; tonight's line is within the wider ask.
        await scheduling([{ folder: near, when: halfADayOff(), line: 'the nightly line', last: Date.now() }]);
        const held = vi.spyOn(repoDeps, 'goneFromDisk').mockImplementation(() => look.promise);
        onTestFinished(() => { held.mockRestore(); });
        asked = i.stood.repos.scheduled(HALF_DAY_MS * 2);
      });
      look.resolve(false);
      expect(await asked).toBe(1);
    });
  });

  it('still counts a released folder that is there beside one that is gone', async () => {
    await letGo(async (i, overdue) => {
      const near = await releasedNear(i);
      rmSync(i.other, { recursive: true });
      await scheduling([overdue, { ...overdue, folder: near }]);
      expect(await i.stood.repos.scheduled(1000)).toBe(1);
    });
  });
});

// End to end on a real repo with a bare `origin` and a `gh` that answers like GitHub: red CI is fixed, the fix pushed
// and learnt from, green merges on full-auto, and the stops hold — the repo's protection, the user's own rule, and the
// same failure twice.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { publicationGh } from './pr-publication-fixture.js';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBus, type EventBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { whyCut, type Off } from '../core/cut-off.js';
import { err, ok, type Result } from '../core/result.js';
import { createCurator } from '../memory/curator.js';
import { answering, bareOrigin, commitMore, git, prLines, readyTask, type Ready } from './task-fixture.js';
import { observeExternalMerge } from './pr-merge.js';
import { recordMergedPr } from './pr-merge-landed.js';
import { createPrWatch, type PrWatch, type PrWatchDeps } from './pr-watch.js';
import * as prGate from './pr-gate.js';
import { prTask } from './pr-open.js';
import type { Gh } from './gh.js';
import { OWN_MARK, readFailure, readFailures, type PrCheck, type PrSaid } from './pr-read.js';
import { sweptOnto } from './landed.js';
import { taskIn, type PrRow, type Store, type TaskRow } from '../memory/store.js';
import { seedStore } from '../memory/fixture.js';
import { shownPrs } from '../memory/store-prs.js';
import { prsResult } from '../core/rpc.js';
import { boardOf } from '../ui/screens/board-model.js';
import { frameInput } from '../evals/frame-fixture.js';
import { BRIEFY_COAUTHOR, coauthorLine, taskTrace } from '../workers/coauthor.js';
import { parseBriefLine } from '../core/intent.js';
import { REVIEW } from '../core/budgets.js';
import * as prFix from './pr-fix.js';
import * as goalTasks from './goal-tasks.js';
import * as baseSync from './base-sync.js';
import { cutOffAsPushReads } from './cut-off-fixture.js';
import { keepingIn, markCutOff, recording, settled } from './fixture.js';
import { holdSettings } from '../core/setting.js';
import * as logging from '../core/log.js';
import * as results from './results.js';
import { recordExistingGoalParts } from './accepted-goal-fixture.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';

const LANDED_MS = 10_000;
/** Past the wait between two reads of a stopped PR. */
const LATER_MS = 900_000;

/** Seed the primary PR and any concurrent read/repair rows whose shutdown must drain. */
const pendingPrRows = (store: Store, source: string): string => {
  const goal = store.addGoal('Ship the change');
  if (!goal.ok) throw goal.error;
  const workId = source === 'goal tasks' ? goal.value : '84';
  store.ensureTask('84', 'Ship the change', 'implement');
  store.ensureTask('85', 'Repair the change', 'implement');
  expect(fakeDone(store, '85', { reviewOf: workId, goalId: goal.value }).ok).toBe(true);
  store.keepPr(workId, { repo: '/r', number: 12, branch: 'change', base: 'main', pushed: 'head', fixing: source === 'repair' ? '85' : '' });
  if (source === 'failed batch') {
    store.ensureTask('86', 'Finish the other PR read', 'implement');
    store.keepPr('86', { repo: '/r', number: 13, branch: 'other', base: 'main', pushed: 'head' });
  }
  return workId;
};

const pausedMergeGate = () => {
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<readonly PrCheck[]>();
  const gate = vi.spyOn(prGate, 'gateMerge').mockImplementationOnce(() => { entered.resolve(undefined); return release.promise; });
  return { entered, release, gate };
};

describe('PR facts refresh', () => {
  it.each(['read', 'repair', 'goal tasks', 'base notice', 'failed batch'] as const)('drains a pending %s before one close and refuses later work', async (source) => {
    if (await drainSpecialSource(source)) return;
    const store = seedStore([]);
    const card = answering('not now');
    const workId = pendingPrRows(store, source);
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const hold = async (): Promise<void> => { entered.resolve(undefined); await release.promise; };
    const repair = vi.spyOn(prFix, 'landFix').mockImplementation(async (d, pr) => {
      await hold();
      d.store.keepPr(pr.workId, { fixing: '', state: 'waiting' });
    });
    const tasks = vi.spyOn(goalTasks, 'goalTasksMerged').mockImplementation(async (_store, _git, _repo, goal) => {
      await hold();
      store.updateTask('85', { state: 'merged' });
      const saved = goal.finish?.(['85']);
      if (saved !== undefined && !saved.ok) throw saved.error;
      return ['85'];
    });
    const sync = vi.spyOn(baseSync, 'syncBase').mockImplementation(async () => {
      if (source === 'base notice') await hold();
      return 'base synchronization finished';
    });
    const gh = vi.fn<Gh>(async (_cwd, args) => {
      if (source === 'failed batch' && args.includes('n=12')) throw new Error('first read failed');
      const reading = source === 'read' || source === 'failed batch';
      if (reading) await hold();
      return ok(JSON.stringify({ data: { repository: { pullRequest: { state: reading ? 'CLOSED' : 'MERGED', headRefOid: 'head' } } } }));
    });
    const writes = [vi.spyOn(store, 'keepPr'), vi.spyOn(store, 'updateTask'), vi.spyOn(store, 'updateGoal')];
    const close = vi.spyOn(store, 'close');
    const logged = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    const watch = createPrWatch({ store, bus: card.bus, asker: card.asker, curator: createCurator(store, card.bus, '/r'), cwd: '/r', repo: '/r', gh, start: vi.fn(), auto: () => true, everyMs: 3_600_000 });
    const failed = (cause: unknown): void => { expect(source).toBe('failed batch'); expect(cause).toEqual(new Error('first read failed')); };
    let pass = Promise.resolve();
    try {
      expect(watch.owns(workId)).toBe(true);
      expect(watch.owns('missing')).toBe(false);
      if (source === 'repair') card.bus.emit({ type: 'task.done', taskId: '85', summary: 'repaired', confidence: 1, workerId: 'fake', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: workId });
      else { pass = watch.tick(); expect(watch.tick()).toBe(pass); pass = pass.catch(failed); }
      await entered.promise;
      const drain = watch.stop();
      expect(watch.drain()).toBe(drain);
      const closing = drain.then(() => {
        if (source === 'read') expect(store.prOf(workId)).toMatchObject({ value: { state: 'closed' } });
        if (source === 'failed batch') expect(store.prOf('86')).toMatchObject({ value: { state: 'closed' } });
        if (source === 'repair') expect(store.prOf(workId)).toMatchObject({ value: { fixing: '', state: 'waiting' } });
        if (source === 'goal tasks') expect(store.task('85')).toMatchObject({ value: { state: 'merged' } });
        if (source === 'base notice') expect(store.task(workId)).toMatchObject({ value: { lastAction: 'base synchronization finished' } });
        store.close();
      });
      await watch.tick();
      await settled();
      expect(close).not.toHaveBeenCalled();
      release.resolve(undefined);
      await Promise.all([closing, pass]);
      expect(watch.owns(workId)).toBe(false);
      const counts = writes.map((write) => write.mock.calls.length);
      const calls = gh.mock.calls.length;
      card.bus.emit({ type: 'task.failed', taskId: '85', message: 'late' });
      await watch.tick();
      await watch.drain();
      void watch.stop();
      await settled();
      expect(writes.map((write) => write.mock.calls.length)).toEqual(counts);
      expect(gh).toHaveBeenCalledTimes(calls);
      expect(repair).toHaveBeenCalledTimes(source === 'repair' ? 1 : 0);
      expect(tasks).toHaveBeenCalledTimes(source === 'goal tasks' ? 1 : 0);
      expect(close).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledTimes(Number(source === 'failed batch'));
      logged.mock.calls.forEach(([line]) => { expect(line).toBe('PR watch shutdown (/r): first read failed'); });
    } finally {
      release.resolve(undefined);
      await watch.drain();
      if (close.mock.calls.length === 0) store.close();
      for (const spy of [...writes, close, repair, tasks, sync, logged]) spy.mockRestore();
    }
  });

  it('refuses unusable failure-log inputs before calling the CLI', async () => {
    const gh = vi.fn<Gh>(() => Promise.resolve(ok('')));
    const check: PrCheck = { name: 'setup', state: 'fail', url: 'https://github.com/o/r/actions/runs/0/job/1' };
    expect(await readFailure(gh, ' ', check)).toEqual(err('reading a failed check needs a repo'));
    expect(await readFailure(gh, '/r', check)).toEqual(ok({ tail: '', run: '' }));
    expect(gh).not.toHaveBeenCalled();
  });

  it.each([
    // A failure inside a uses: step is no outside-service verdict: the check stays red and its fix is filed.
    { step: 'actions/checkout@v4', output: '##[error]HTTP response: 504' },
    { step: 'npm run typecheck\nshell: /usr/bin/bash -e {0}', output: '##[error]src/a.ts: error TS2322' },
  ])('retries unreadable job logs, then keeps $step red with its evidence', async ({ step, output }) => {
    const gh = vi.fn<Gh>();
    const checks: readonly PrCheck[] = [
      { name: 'test', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' },
      { name: 'other', state: 'pending', url: 'https://github.com/o/r/actions/runs/7/job/2' },
    ];
    let seen: readonly string[] = ['head:ready'];
    for (const error of ['HTTP 404: log not available yet', 'HTTP 504: gateway timeout', 'connection reset']) {
      gh.mockResolvedValueOnce(err(error));
      const failed = await readFailures(gh, '/r', checks, { pushed: 'head', seen });
      expect(failed.errors).toEqual([`could not read test failure — ${error}`]);
      expect(failed.checks).toEqual(checks.map((check) => ({ ...check, state: 'pending' })));
      expect(failed.seen).toEqual(['head:ready']);
      seen = failed.seen;
    }
    gh.mockResolvedValueOnce(ok(`##[group]Run ${step}\n##[endgroup]\n${output}`));
    const recovered = await readFailures(gh, '/r', checks, { pushed: 'head', seen });
    expect(gh.mock.calls).toEqual(Array.from({ length: 4 }, () => [
      '/r', ['api', '--allow-escape-sequences', 'repos/{owner}/{repo}/actions/jobs/1/logs'],
    ]));
    expect(recovered.errors).toEqual([]);
    expect(recovered.checks[0]).toMatchObject({
      state: 'fail', failure: { tail: output, run: '7' },
    });
    const cached = await readFailures(gh, '/r', checks, { pushed: 'head', seen: recovered.seen });
    expect(cached).toEqual(recovered);
    expect(gh).toHaveBeenCalledTimes(4);
  });

  it('updates each fact through the existing event, retains the board row on outage and says it once', async () => {
    const store = seedStore([]);
    store.ensureTask('84', 'Ship the retry fix', 'implement');
    store.ensureTask('85', 'Existing queued PR repair', 'implement');
    store.keepPr('84', { repo: '/r', number: 12, url: 'https://example.test/pull/12', branch: 'retry', base: 'main', fixing: '85' });
    const card = answering('not now');
    const lines = prLines(card.bus);
    const lint = { __typename: 'CheckRun', name: 'lint', conclusion: 'SUCCESS', detailsUrl: 'lint-url' };
    const thread = { id: 'T1', isResolved: false, path: 'retry.ts', comments: { nodes: [{ body: 'Keep the retry budget', url: 'comment-url', author: { login: 'ana' } }] } };
    const raw = {
      state: 'OPEN', headRefOid: 'abc', reviewDecision: 'REVIEW_REQUIRED', mergeStateStatus: 'BLOCKED', mergeable: 'UNKNOWN',
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
        lint,
        { __typename: 'CheckRun', name: 'build', conclusion: 'FAILURE', detailsUrl: 'build-url' },
        { __typename: 'CheckRun', name: 'test', conclusion: '', status: 'IN_PROGRESS', detailsUrl: 'test-url' },
      ] } } } }] },
      reviewThreads: { nodes: [thread] },
    };
    let failure = '';
    const calls: (readonly string[])[] = [];
    const gh: Gh = (_cwd, args) => {
      calls.push(args);
      return Promise.resolve(failure === '' ? ok(JSON.stringify({ data: { repository: { pullRequest: raw } } })) : err(failure));
    };
    const deps = { store, bus: card.bus, asker: card.asker, curator: createCurator(store, card.bus, '/r'), cwd: '/r', repo: '/r', auto: () => false, start: () => undefined, gh, everyMs: 3_600_000 };
    let watch = createPrWatch(deps);
    const row = () => {
      const listed = shownPrs(store, '/r');
      if (!listed.ok) throw listed.error;
      const frame = frameInput();
      const found = boardOf({ ...frame, extra: { ...frame.extra, prs: prsResult.parse(listed.value) } }, { focused: true }).rows.find((r) => r.key === '#12');
      if (found === undefined) throw new Error('PR row was lost');
      return found;
    };
    const texts = () => row().numbers?.map((cell) => cell.text) ?? [];
    const wire = () => {
      const pr = row().pr;
      if (pr === undefined) throw new Error('PR wire was lost');
      return pr;
    };
    const snapshot = () => {
      const facts = wire().facts;
      if (facts === undefined) throw new Error('PR facts were lost');
      return facts;
    };
    const atEvent: unknown[] = [];
    const off = card.bus.subscribe((event) => {
      if (event.type === 'task.alert' && event.kind === 'pr') atEvent.push(wire());
    });
    try {
      await watch.tick();
      expect(calls).toHaveLength(1);
      expect(texts()).toEqual([
        'Checks: 1 passed, 1 failed, 1 running', 'Review: review required', '1 unresolved comment',
        'mergeability pending (blocked)', 'lint: passed', 'build: failed', 'test: running', 'ana on retry.ts: Keep the retry budget',
      ]);
      expect(atEvent[0]).toMatchObject({ number: 12, facts: { reviewDecision: 'REVIEW_REQUIRED', mergeability: 'UNKNOWN', unresolvedComments: [{ body: 'Keep the retry budget' }] } });
      await watch.tick();
      expect(lines).toHaveLength(1);
      lint.conclusion = 'FAILURE';
      await watch.tick();
      expect(texts()[0]).toBe('Checks: 0 passed, 2 failed, 1 running');
      raw.reviewDecision = 'APPROVED';
      await watch.tick();
      expect(snapshot().reviewDecision).toBe('APPROVED');
      thread.isResolved = true;
      await watch.tick();
      expect(snapshot().unresolvedComments).toEqual([]);
      raw.mergeable = 'CONFLICTING';
      await watch.tick();
      expect(snapshot().mergeability).toBe('CONFLICTING');
      expect(lines).toHaveLength(5);
      failure = 'gh: command not found';
      await watch.tick();
      expect(row()).toMatchObject({ id: '#12', opens: '84', word: { text: 'unavailable' }, pr: { url: 'https://example.test/pull/12', readError: failure, facts: { mergeability: 'CONFLICTING' } } });
      expect(texts().at(-1)).toContain('showing last known status');
      void watch.stop();
      watch = createPrWatch(deps);
      failure = 'network offline';
      await watch.tick();
      expect(lines.filter((line) => line.includes('GitHub unavailable'))).toHaveLength(1);
      expect(atEvent).toHaveLength(6);
      failure = '';
      await watch.tick();
      expect(wire().readError).toBe('');
      expect(row().word.text).toBe('fixing');
      expect(atEvent).toHaveLength(7);
      const reads = calls.length;
      row();
      row();
      expect(calls).toHaveLength(reads);
    } finally {
      void watch.stop();
      off();
      store.close();
    }
  });
});

type Hub = { queued: boolean; /** Its base can no longer take it. */ conflict: boolean; /** Its head branch is protected; what deleting it answers. */ guarded: boolean; drop: Result<string, string>; /** Checks GitHub listed and skipped at once. */ skipped: string[]; checks: PrCheck[]; said: PrSaid[]; replies: { readonly thread: string; readonly body: string }[]; state: string; review: string; title: string; merge: Result<string, string>; calls: string[][]; logs: Record<string, Result<string, string>> };

/** Two pages, with the receipt on the second: recovery must read through the whole connection. */
const replyPages = (h: Hub, args: readonly string[]): string => {
  const thread = args.find((a) => a.startsWith('thread='))?.slice('thread='.length) ?? '';
  const bodies = h.replies.filter((r) => r.thread === thread).map(({ body }) => ({ body }));
  return JSON.stringify(thread === '' ? [[], bodies] : [[], bodies].map((nodes) => ({ data: { node: { comments: { nodes } } } })));
};

const replyResponse = (h: Hub, args: readonly string[]): string | null => {
  if (args[0] === 'repo' && args[1] === 'view') return '';
  if (args.includes('--paginate')) return replyPages(h, args);
  const body = args[1] === 'comment' ? args.at(-1) : args.find((arg) => arg.startsWith('b='))?.slice(2);
  if (body?.startsWith('Fixed in') !== true) return null;
  h.replies.push({ thread: args.find((arg) => arg.startsWith('t='))?.slice(2) ?? '', body });
  return '';
};

const mergeReadback = (h: Hub, origin: string, branch: string, args: readonly string[]): string | null => {
  if (branch === '' || args[0] !== 'api' || !args.some((arg) => /\/pulls\/\d+$/u.test(arg))) return null;
  const head = git(origin, ['rev-parse', branch]).trim();
  return JSON.stringify({ number: 12, html_url: 'https://github.com/o/r/pull/12', body: '', state: h.state === 'OPEN' ? 'open' : 'closed', merged_at: h.state === 'MERGED' ? '2026-11-10T10:00:00Z' : null, merge_commit_sha: h.state === 'MERGED' ? head : null, head: { ref: branch, sha: head, repo: { full_name: 'o/r' } }, base: { ref: 'main', sha: git(origin, ['rev-parse', 'main']).trim(), repo: { full_name: 'o/r' } } });
};
/** GitHub on the PR's head branch: the repo's default, whether the branch is protected, and its delete. */
const headReply = (h: Hub, args: readonly string[]): Result<string, string> | null =>
  args.includes('DELETE') ? h.drop : args.includes('.protected') ? ok(`${String(h.guarded)}\n`) : args.includes('.default_branch') ? ok('main\n') : null;
const mergeReply = (h: Hub, args: readonly string[]): Result<string, string> | null => {
  if (args[1] !== 'merge') return null;
  if (h.merge.ok && !h.queued) h.state = 'MERGED';
  return h.merge;
};

/** The watch's GraphQL facts share the same remote state as merge readback. */
const graphResponse = (h: Hub, origin: string, branch: () => string, args: readonly string[]): Result<string, string> => {
  if (args[0] !== 'api' || !args.some((arg) => arg.startsWith('query=query'))) return ok('');
  const head = git(origin, ['rev-parse', branch()]).trim();
  const pr = {
    state: h.state, isCrossRepository: false, headRefOid: head, reviewDecision: h.review, mergeStateStatus: h.conflict ? 'DIRTY' : h.review === '' ? 'CLEAN' : 'BLOCKED', baseRef: { target: { oid: git(origin, ['for-each-ref', '--format=%(objectname)', 'refs/heads/main']).trim() } },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [...h.skipped.map((name) => ({ __typename: 'CheckRun', name, conclusion: 'SKIPPED', status: 'COMPLETED', detailsUrl: '' })), ...h.checks.map((c) => ({ __typename: 'CheckRun', name: c.name, conclusion: c.state === 'fail' ? 'FAILURE' : c.state === 'pass' ? 'SUCCESS' : '', status: c.state === 'pending' ? 'IN_PROGRESS' : 'COMPLETED', detailsUrl: c.url }))] } } } }] },
    reviewThreads: { nodes: [] },
    comments: { nodes: h.said.map((s) => ({ databaseId: Number(s.key.split(':')[1]), body: s.body, authorAssociation: s.trusted ? 'COLLABORATOR' : 'NONE', author: { __typename: 'User', login: s.author } })) },
    reviews: { nodes: [] },
  };
  return ok(JSON.stringify({ data: { repository: { pullRequest: pr } } }));
};

/** GitHub, as far as the watch can tell: one PR whose head is whatever `origin` holds on its branch. */
const hub = (origin: string, branch: () => string): { readonly gh: Gh; readonly h: Hub } => {
  const h: Hub = { queued: false, conflict: false, guarded: false, drop: ok(''), skipped: [], checks: [], said: [], replies: [], state: 'OPEN', review: '', title: 'Add a file', merge: ok(''), calls: [], logs: {} };
  const gh: Gh = (_cwd, args) => {
    h.calls.push([...args]);
    const log = h.logs[args.join(' ')];
    if (log !== undefined) return Promise.resolve(log);
    const reply = replyResponse(h, args);
    if (reply !== null) return Promise.resolve(ok(reply));
    if (args[1] === 'create') return Promise.resolve(ok('https://github.com/o/r/pull/12\n'));
    if (args[1] === 'list') return Promise.resolve(ok('[]'));
    if (args[1] === 'view') return Promise.resolve(ok(`${h.title}\n`));
    const merged = mergeReply(h, args) ?? headReply(h, args);
    if (merged !== null) return Promise.resolve(merged);
    const remote = mergeReadback(h, origin, branch(), args);
    if (remote !== null) return Promise.resolve(ok(remote));
    return Promise.resolve(graphResponse(h, origin, branch, args));
  };
  return { gh: publicationGh(gh), h };
};

/** The PR row the task has now. */
const kept = (r: Ready): PrRow | null => {
  const row = r.store.prOf(r.id);
  return row.ok ? row.value : null;
};

const requiredPr = (s: Ready): PrRow => {
  const pr = kept(s);
  if (pr === null) throw new Error('missing PR');
  return pr;
};

const goalPr = async (s: Stand): Promise<string> => {
  const pr = requiredPr(s);
  const goal = s.store.addGoal('ship the carried work');
  if (!goal.ok) throw goal.error;
  s.store.updateGoal(goal.value, { state: 'running', branch: pr.branch, repo: s.repo, base: git(s.repo, ['rev-parse', 'main']).trim() });
  s.store.updateTask(s.id, { goalId: goal.value });
  expect(fakeDone(s.store, s.id).ok).toBe(true);
  await recordExistingGoalParts({ store: s.store, bus: createBus() }, goal.value);
  expect(fakeGoalDone(s.store, goal.value, '').ok).toBe(true);
  s.store.keepPr(s.id, { state: 'closed', fromStates: ['open'] });
  s.store.keepPr(goal.value, { ...pr, state: 'open' });
  return goal.value;
};

const pendingRepair = (s: Stand, id: string): void => {
  fixReady(s, id, []);
  s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
};

/** Every such git command fails in these words, each in turn; every other one runs. `ran`: how many were tried. */
const failingGit = (verb: string, ...words: readonly string[]) => {
  const run = results.git;
  let tried = 0;
  const spy = vi.spyOn(results, 'git').mockImplementation((cwd, args) => {
    if (args[0] !== verb) return run(cwd, args);
    tried += 1;
    return Promise.resolve(err(words[(tried - 1) % words.length] ?? ''));
  });
  return { spy, ran: () => tried };
};
const BAD_GATEWAY = 'The requested URL returned error: 502';
/** GitHub itself up, whatever one call of it did. */
const ANSWERING = { everyMs: 0, probe: () => Promise.resolve(true) };

const expectRecordedRepair = (s: Ready, id: string): void => {
  expect(requiredPr(s).fixing).toBe('');
  expect(requiredPr(s).seen.filter((mark) => mark.startsWith(`fix:${id}:`))).toHaveLength(1);
};

type Stand = Ready & { readonly bus: EventBus; readonly h: Hub; readonly watch: PrWatch; readonly started: string[]; readonly said: string[]; readonly deps: PrWatchDeps };

const watchTicks = async (watch: PrWatch, count: number): Promise<void> => {
  for (let i = 0; i < count; i += 1) await watch.tick();
};

const restartWatch = async (watch: PrWatch, deps: PrWatchDeps): Promise<PrWatch> => {
  await watch.stop();
  const next = createPrWatch(deps);
  await watchTicks(next, 2);
  return next;
};

const closeWatch = async (watch: PrWatch, s: Ready): Promise<void> => {
  await watch.stop();
  s.store.close();
};

const mergeNews = (s: Stand) => {
  const seen: string[] = [];
  const off = s.bus.subscribe((e) => { if (e.type === 'task.merged' || e.type === 'goal.merged') seen.push(e.type); });
  return { seen, close: async () => { off(); await s.watch.stop(); s.store.close(); } };
};

/** Its PR merged on GitHub and read once: the state its row has then. */
const mergedOnGitHub = async (s: Stand): Promise<string> => {
  s.h.state = 'MERGED';
  await s.watch.tick();
  return prState(s);
};
const readMergedPr = async (s: Stand, id: string): Promise<void> => {
  s.h.state = 'MERGED';
  await watchTicks(s.watch, 2);
  expect(s.store.prOf(id)).toMatchObject({ value: { state: 'merged' } });
};

/** The stand's task as a part of planned work, whose PR's title a merge asks for. */
const asPlanned = (s: Stand): void => {
  s.store.updateTask(s.id, { goalId: '1' });
  expect(fakeDone(s.store, s.id).ok).toBe(true);
};
const mergeOnGreen = async (s: Stand): Promise<readonly string[]> => {
  s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
  await s.watch.tick();
  return s.h.calls.find((call) => call[1] === 'merge') ?? [];
};

const stand = async (o: { readonly auto?: boolean; readonly answer?: string; readonly workflows?: boolean; readonly publishing?: PrWatchDeps['publishing']; readonly beforePr?: (r: Ready) => void } = {}): Promise<Stand & { readonly cards: readonly { readonly text: string }[] }> => {
  const r = await readyTask();
  o.beforePr?.(r);
  const origin = bareOrigin(r.repo);
  if (o.workflows === true) {
    mkdirSync(join(r.repo, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(r.repo, '.github', 'workflows', 'ci.yml'), 'on: pull_request\n');
    git(r.repo, ['add', '.github']);
    git(r.repo, ['commit', '-q', '-m', 'check each PR']);
  }
  // A real PR's remote holds its base; the merge gate must fail when that base cannot be fetched.
  git(r.repo, ['push', '-q', 'origin', 'main']);
  const branch = (): string => kept(r)?.branch ?? '';
  const { gh, h } = hub(origin, branch);
  const card = answering(o.answer ?? 'n');
  const bus = card.bus;
  const said = prLines(bus);
  expect((await prTask({ store: r.store, bus, gh }, r.repo, r.id)).ok).toBe(true);
  const started: string[] = [];
  const deps: PrWatchDeps = { store: r.store, bus, asker: card.asker, curator: createCurator(r.store, bus, r.repo), cwd: r.repo, repo: r.repo, auto: () => o.auto ?? true, start: (id) => { started.push(id); }, gh, net: ANSWERING, everyMs: 3_600_000, ...(o.publishing === undefined ? {} : { publishing: o.publishing }) };
  const watch = createPrWatch(deps);
  return { ...r, bus, h, watch, started, said, cards: card.cards, deps };
};

/** A worker's finished branch and report, including a completion missed during a daemon restart. */
const fixReady = (s: Stand, fixId: string, lessons: readonly string[], o: { readonly from?: string; readonly file?: string } = {}): string => {
  const fixBranch = `fix/pr-${fixId}`;
  git(s.repo, ['branch', fixBranch, o.from ?? kept(s)?.branch ?? '']);
  const wt = mkdtempSync(join(tmpdir(), 'briefy-fix-'));
  git(s.repo, ['worktree', 'add', '-q', wt, fixBranch]);
  const file = o.file ?? 'FIX.md';
  writeFileSync(join(wt, file), `fixed by ${fixId}\n`);
  git(wt, ['add', file]);
  git(wt, ['commit', '-q', '-m', 'fix']);
  const report = JSON.stringify({ kind: 'report', summary: 'fixed', changes: [], decisions: [], open_questions: [], lessons, confidence: 1, done_when: [] });
  expect(fakeDone(s.store, fixId, { branch: fixBranch, report }).ok).toBe(true);
  return fixBranch;
};

/** Inspect a stored candidate without putting untyped matcher values inside a typed result object. */
const candidateOf = (s: Stand, text: string) => {
  const rows = s.store.byKind('project', s.repo);
  if (!rows.ok) throw rows.error;
  return rows.value.find((row) => row.text === text);
};

/** The fix worker, played: a commit on a branch cut from the PR's, a report, and `task.done`. */
const fixLands = async (s: Stand, fixId: string, lessons: readonly string[], from = kept(s)?.branch ?? ''): Promise<void> => {
  const fixBranch = fixReady(s, fixId, lessons, { from });
  const finished = Promise.withResolvers<undefined>();
  const land = prFix.landFix;
  const publication = vi.spyOn(prFix, 'landFix').mockImplementation(async (...args) => {
    try { await land(...args); } finally { finished.resolve(undefined); }
  });
  try {
    s.bus.emit({ type: 'task.done', taskId: fixId, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: fixBranch, firstDone: true, reviewOf: s.id });
    // A publication receipt precedes optional cards; await the actual operation, including its follow-ups.
    await finished.promise;
  } finally { publication.mockRestore(); }
};

type Stood = Awaited<ReturnType<typeof stand>>;

/** A stand whose `test` check is red, read once. */
const redOnce = async (o: Parameters<typeof stand>[0] = {}): Promise<Stood> => {
  const s = await stand(o);
  s.h.checks = [{ name: 'test', state: 'fail', url: '' }];
  await s.watch.tick();
  return s;
};

/** Trusted reviewer comments with their one repair filed, using the same PR fixture as red CI. */
const commentedOnce = async (...bodies: readonly string[]): Promise<Stood> => {
  const s = await stand();
  s.h.said = bodies.map((body, i) => ({ key: `comment:${String(55 + i)}`, body, author: 'ana', bot: false, trusted: true, thread: '', path: '' }));
  await s.watch.tick();
  return s;
};

/** A finished lesson-bearing repair with its automatic watcher stopped before the caller inspects it. */
const lessonReady = async () => {
  const s = await commentedOnce('name the flag in kebab-case');
  await s.watch.stop();
  const id = s.started[0] ?? '';
  const branch = fixReady(s, id, ['name every CLI flag in kebab-case']);
  return { s, id, branch };
};

const replyReady = async (thread = false) => {
  const s = await commentedOnce('keep the original behavior');
  await s.watch.stop();
  const id = s.started[0] ?? '';
  pendingRepair(s, id);
  if (thread) s.store.keepPr(s.id, { answering: [{ key: 'thread:review', thread: 'T-review' }] });
  return { s, id };
};

/** Nothing was merged on GitHub, and the watch is put away. */
const noMerge = (s: Stood): void => {
  expect(s.h.calls.some((c) => c[1] === 'merge')).toBe(false);
  void s.watch.stop();
};

/** One more read, and the PR is waiting, saying why. */
const waits = async (s: Stood, why: string): Promise<void> => {
  await s.watch.tick();
  expect(prState(s)).toBe('waiting');
  expect(s.said.at(-1)).toContain(why);
};

const prState = (s: Stand): string => kept(s)?.state ?? '';
const mergeCommands = (s: Stand) => s.h.calls.filter((call) => call[1] === 'merge');
const expectTaskDone = (s: Stand): void => {
  expect(s.store.task(s.id)).toMatchObject({ value: { state: 'done' } });
};
const expectMergePending = (s: Stand): void => {
  expect(prState(s)).toBe('open');
  expectTaskDone(s);
};
/** A merge of this head was sent, and nothing is known of it yet. */
const mergeSent = (s: Stand): boolean => requiredPr(s).seen.some((mark) => mark.startsWith(`${requiredPr(s).pushed}:merge-sent:`));
const tickPendingMerge = async (s: Stand) => {
  await watchTicks(s.watch, 2);
  expectMergePending(s);
  expect(mergeSent(s)).toBe(true);
};
const expectQueuedMerge = (s: Stand, seen: string[]): void => {
  expectMergePending(s);
  expect(seen).toEqual([]);
  expect(mergeCommands(s)).toHaveLength(1);
};
const queuedMerge = async () => {
  const s = await stand(), news = mergeNews(s);
  s.h.queued = true;
  return { s, news };
};
const expectNoMergeDispatch = async (s: Stand): Promise<void> => {
  await s.watch.tick();
  expect(mergeCommands(s)).toHaveLength(0);
  expect(prState(s)).toBe('open');
};

/** A stand whose CI `lint` is red, read once. */
const lintRed = async (): Promise<Stood> => {
  const s = await stand();
  s.h.checks = [{ name: 'lint', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' }];
  await s.watch.tick();
  return s;
};

const closeStand = (s: Stand): void => {
  void s.watch.stop();
  s.store.close();
};

/** A red PR retained through the assertion and always released afterward. */
const withRedPr = async (run: (s: Stood, pr: PrRow) => Promise<void>): Promise<void> => {
  const s = await redOnce();
  try {
    const pr = kept(s);
    if (pr === null) throw new Error('no PR');
    await run(s, pr);
  } finally {
    closeStand(s);
  }
};

/** Another fix of the same PR, at work: its id. */
const otherRepair = (s: { readonly store: Store; readonly id: string }, brief: string): string => {
  const task = s.store.addTask(brief, 'implement');
  if (!task.ok) throw task.error;
  s.store.updateTask(task.value, { state: 'running', reviewOf: s.id });
  s.store.keepPr(s.id, { fixing: task.value });
  return task.value;
};

const repairTask = (s: Stand, index: number): TaskRow => {
  const id = s.started[index];
  if (id === undefined) throw new Error(`no repair at ${String(index)}`);
  const found = s.store.task(id);
  if (!found.ok || found.value === null) throw new Error(`missing repair task ${id}`);
  return found.value;
};

const repairContinues = async (s: Stand, round: number, commits: readonly string[]): Promise<void> => {
  expect(prState(s)).toBe('open');
  expect(s.started).toHaveLength(round + 1);
  const brief = parseBriefLine(repairTask(s, round).brief).task;
  for (const commit of commits) expect(brief).toContain(commit);
  expect(brief).toContain('FIX.md');
  expect(brief).toContain('1 insertion(+)');
  expect(brief).toContain(`AssertionError: repair ${String(round)} still loses the queued notice`);
  if (s.h.checks.some((c) => c.state === 'fail')) {
    expect(s.h.calls).toContainEqual(['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${String(round + 1)}/logs`]);
  }
  await s.watch.tick();
  expect(s.started).toHaveLength(round + 1);
};

describe('the PR watch, on full-auto', () => {
  it.each(['child', 'goal'])('records an already merged goal PR once when the %s branch was deleted', async (deleted) => {
    const s = await stand();
    const pr = requiredPr(s);
    const id = await goalPr(s);
    const childBranch = 'feat/carried-child';
    git(s.repo, ['branch', childBranch, pr.branch]);
    s.store.updateTask(s.id, { branch: childBranch });
    expect(s.store.updateGoal(id, { state: 'running' }).ok).toBe(true);
    // The part's branch moved, so its completion evidence is taken again before the goal settles.
    expect(fakeDone(s.store, s.id).ok).toBe(true);
    expect(fakeGoalDone(s.store, id, '').ok).toBe(true);
    if (deleted === 'goal') git(s.path, ['checkout', '--detach', '-q']);
    git(s.repo, ['branch', '-D', deleted === 'goal' ? pr.branch : childBranch]);
    const news = mergeNews(s);
    try {
      await readMergedPr(s, id);
      expect(s.store.goal(id)).toMatchObject({ value: { state: 'merged' } });
      expectTaskDone(s);
      expect(news.seen).toEqual(['goal.merged']);
      const errors = s.store.events(id, 100, ['task.alert']);
      expect(errors.ok ? errors.value.filter((e) => e.type === 'task.alert' && e.kind === 'no-start') : []).toEqual([]);
    } finally { await news.close(); }
  });

  it.each(['task', 'goal'])('reconciles a PR once after the local sweep already recorded its %s merge', async (kind) => {
    const s = await stand();
    const id = kind === 'goal' ? await goalPr(s) : s.id;
    const read = () => kind === 'goal' ? s.store.goal(id) : s.store.task(id);
    const durable = () => s.store.recent(['task.merged', 'goal.merged'], 100, s.repo);
    const news = mergeNews(s);
    try {
      git(s.repo, ['merge', '--no-ff', '-m', 'Merge fake work', requiredPr(s).branch]);
      expect((await sweptOnto(s.deps, '')).ok).toBe(true);
      expect(s.store.prOf(id)).toMatchObject({ value: { state: 'open' } });
      expect(read()).toMatchObject({ value: { state: 'merged' } });
      const landed = read();
      if (!landed.ok || landed.value === null) throw new Error('missing landed work');
      expect(durable()).toMatchObject({ value: [{ type: `${kind}.merged` }] });
      await readMergedPr(s, id);
      expect(read()).toMatchObject({ value: { state: 'merged', landed: landed.value.landed, gated: landed.value.gated } });
      expect(durable()).toMatchObject({ value: [{ type: `${kind}.merged` }] });
      expect(news.seen).toEqual([`${kind}.merged`]);
    } finally { await news.close(); }
  });

  it('persists a repair receipt before a learning card and never replays its replies or cards on recovery', async () => {
    const { s, id, branch } = await lessonReady();
    s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    const ask = vi.spyOn(s.deps.asker, 'ask').mockImplementation(async () => {
      entered.resolve(undefined);
      await release.promise;
      return 'not now';
    });
    const deps = { ...s.deps, auto: () => false };
    const publishing = createPrWatch(deps);
    let resumed: PrWatch | undefined;
    let stopped = 0;
    try {
      s.bus.emit({ type: 'task.done', taskId: id, summary: 'fixed', confidence: 1, workerId: 'fake', kept: { facts: 0, decisions: 0 }, branch, firstDone: false, reviewOf: s.id });
      await entered.promise;
      expect(ask).toHaveBeenCalledTimes(1);
      expect(kept(s)?.seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
      expect(kept(s)?.seen.filter((mark) => mark.startsWith(`fix:${id}:`))).toHaveLength(1);
      expect(kept(s)?.fixing).toBe('');
      const receipt = kept(s)?.pushed;
      const stopping = publishing.stop().then(() => { stopped += 1; });
      resumed = createPrWatch(deps);
      await resumed.tick();
      await resumed.tick();
      expect(stopped).toBe(0);
      expect(kept(s)?.pushed).toBe(receipt);
      expect(s.h.calls.filter((c) => c[1] === 'comment' && (c.at(-1) ?? '').startsWith('Fixed in'))).toHaveLength(1);
      expect(ask).toHaveBeenCalledTimes(1);
      release.resolve(undefined);
      await stopping;
      expect(stopped).toBe(1);
    } finally {
      release.resolve(undefined);
      await publishing.stop();
      await resumed?.stop();
      ask.mockRestore();
      s.store.close();
    }
  });

  it.each(['ordinary', 'sibling', 'owner-advanced'])('resumes a pushed %s repair after its receipt fails while retaining its pushed commit', async (kind) => {
    const s = await redOnce();
    let watch = s.watch;
    const repair = repairTask(s, 0);
    const original = requiredPr(s);
    let tracked = '';
    if (kind === 'sibling') {
      tracked = otherRepair(s, 'Repair the other finding');
    } else s.store.keepPr(s.id, { answering: [{ key: 'comment:55', thread: '' }, { key: 'thread:review', thread: 'T-review' }] });
    pendingRepair(s, repair.id);
    const write = s.store.writeRowEvent.bind(s.store);
    const refuse = vi.spyOn(s.store, 'writeRowEvent').mockImplementation((row, ...rest) =>
      row.kind === 'pr' && row.patch.seen?.some((mark) => mark.startsWith(`fix:${repair.id}:`)) === true
        ? err(new Error('receipt interrupted')) : write(row, ...rest));
    const completed = (): readonly string[] => s.said.filter((line) => line.includes(`pushed fix #${repair.id}`));
    try {
      s.bus.emit({ type: 'task.done', taskId: repair.id, summary: 'repaired', confidence: 1, workerId: 'fake', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: s.id });
      await watch.tick();
      const remote = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      const pushed = git(remote, ['rev-parse', original.branch]).trim();
      expect(pushed).not.toBe(original.pushed);
      expect(kept(s)).toMatchObject({ pushed: original.pushed, fixing: tracked || `landing:${repair.id}` });
      expect(requiredPr(s).seen).toContain(`publishing:${repair.id}:${original.pushed}:${pushed}`);
      expect(completed()).toEqual([]);
      expect(s.h.replies).toHaveLength(kind === 'sibling' ? 0 : 2);
      await watch.stop();
      refuse.mockRestore();
      let head = pushed;
      if (kind === 'owner-advanced') {
        const owner = mkdtempSync(join(tmpdir(), 'briefy-owner-'));
        git(s.repo, ['worktree', 'add', '-q', '--detach', owner, pushed]);
        commitMore(owner, 'fake owner change after the repair');
        git(owner, ['push', '-q', 'origin', `HEAD:refs/heads/${original.branch}`]);
        head = git(remote, ['rev-parse', original.branch]).trim();
        expect(head).not.toBe(pushed);
        expect(git(remote, ['merge-base', pushed, head]).trim()).toBe(pushed);
        s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
      }
      watch = createPrWatch(s.deps);
      await watch.tick();
      await watch.tick();
      expect(git(remote, ['rev-parse', original.branch]).trim()).toBe(head);
      expect(kept(s)).toMatchObject({ state: 'open', pushed, fixing: tracked });
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
      expect(requiredPr(s).seen.filter((mark) => mark.startsWith(`fix:${repair.id}:`))).toEqual([`fix:${repair.id}:${original.pushed}:${pushed}`]);
      expect(requiredPr(s).seen.some((mark) => mark.startsWith('publishing:'))).toBe(false);
      expect(completed()).toHaveLength(1);
      expect(s.h.replies).toHaveLength(kind === 'sibling' ? 0 : 2);
      const events = s.store.events(s.id, 100, ['task.alert']);
      expect(events.ok ? events.value.filter((e) => e.type === 'task.alert' && e.detail.includes(`pushed fix #${repair.id}`)) : []).toHaveLength(1);
    } finally { refuse.mockRestore(); await watch.stop(); s.store.close(); }
  });

  it.each(['plain', 'thread'])('records a repair after losing the %s reply acknowledgement without posting twice', async (kind) => {
    const { s, id } = await replyReady(kind === 'thread');
    const gh: Gh = async (...args) => {
      const answer = await s.deps.gh(...args);
      if (args[1].some((arg) => arg.startsWith('Fixed in') || arg.startsWith('b=Fixed in'))) throw new Error('interrupted after GitHub accepted the reply');
      return answer;
    };
    let watch = createPrWatch({ ...s.deps, gh });
    try {
      await watch.tick();
      expect(s.h.replies).toHaveLength(1);
      expectRecordedRepair(s, id);
      watch = await restartWatch(watch, s.deps);
      expect(s.h.replies).toHaveLength(1);
      expectRecordedRepair(s, id);
    } finally { await closeWatch(watch, s); }
  });

  /** Threads that take no reply, by what reading each answers. */
  const GONE = [
    { name: 'deleted thread', read: ok('[{"data":{"node":null}}]') },
    { name: 'GraphQL errors', read: ok('[{"errors":[{"message":"not accessible"}],"data":{"node":{"comments":{"nodes":[]}}}}]') },
    { name: 'malformed readback', read: ok('not JSON') },
    { name: 'read failure', read: err('Resource not accessible') },
    { name: 'post failure', read: ok('[{"data":{"node":{"comments":{"nodes":[]}}}}]') },
  ];
  it('records a pushed repair despite each thread it cannot reply to, and still replies to its other thread', async () => {
    const { s, id } = await replyReady();
    s.store.keepPr(s.id, { answering: [...GONE.map(({ name }) => ({ key: `thread:${name}`, thread: name })), { key: 'thread:review', thread: 'T-review' }] });
    const asked = new Set<string>();
    const gh: Gh = (cwd, args) => {
      const gone = GONE.find(({ name }) => args.includes(`thread=${name}`));
      if (gone !== undefined) { asked.add(gone.name); return Promise.resolve(gone.read); }
      if (GONE.some(({ name }) => args.includes(`t=${name}`))) return Promise.resolve(err('Thread no longer accepts replies'));
      return s.deps.gh(cwd, args);
    };
    let watch = createPrWatch({ ...s.deps, gh });
    try {
      await watch.tick();
      expectRecordedRepair(s, id);
      expect(requiredPr(s).answering).toEqual([]);
      expect(requiredPr(s).seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
      expect([...asked]).toEqual(GONE.map(({ name }) => name));
      expect(s.h.replies.map((r) => r.thread)).toEqual(['T-review']);
      expect(s.said.filter((line) => line.includes(`pushed fix #${id}`))).toEqual([expect.stringContaining('replied on 1 comment')]);
      const pushed = git(s.repo, ['ls-remote', 'origin', requiredPr(s).branch]).split('\t')[0];
      expect(requiredPr(s).pushed).toBe(pushed);
      watch = await restartWatch(watch, { ...s.deps, gh });
      expect(s.h.replies).toHaveLength(1);
      expect(s.said.filter((line) => line.includes('could not land'))).toEqual([]);
    } finally { await closeWatch(watch, s); }
  });

  it('hands a terminal publication failure back once across ticks and recovery', async () => {
    const s = await redOnce();
    const id = s.started[0] ?? '';
    pendingRepair(s, id);
    const gitRun = results.git;
    let pushes = 0;
    const refused = vi.spyOn(results, 'git').mockImplementation((cwd, args) => {
      if (args[0] !== 'push') return gitRun(cwd, args);
      pushes += 1;
      return Promise.reject(new Error('persistent publication failure'));
    });
    let watch = s.watch;
    try {
      await watchTicks(watch, 3);
      expect(kept(s)).toMatchObject({ state: 'stopped', fixing: '' });
      expect(requiredPr(s).seen).toContain(`fix-failed:${id}`);
      expect(requiredPr(s).seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
      expect(s.said.filter((line) => line.includes(`fix #${id} could not land`))).toHaveLength(1);
      watch = await restartWatch(watch, s.deps);
      expect(pushes).toBe(1);
      const events = s.store.events(s.id, 100, ['task.alert']);
      expect(events.ok ? events.value.filter((e) => e.type === 'task.alert' && e.detail.includes(`fix #${id} could not land`)) : []).toHaveLength(1);
    } finally { refused.mockRestore(); await closeWatch(watch, s); }
  });

  it.each(['plain', 'thread', 'changed', 'sibling'])('settles a %s refusal once while preserving pushed repairs across restart', async (kind) => {
    const { s, id } = await replyReady(kind === 'thread');
    const original = requiredPr(s);
    let tracked = '';
    if (kind === 'sibling') {
      tracked = otherRepair(s, 'Repair another finding');
    }
    const answering = requiredPr(s).answering;
    let replies = 0;
    const gh: Gh = (cwd, args) => {
      if (args.some((arg) => arg.startsWith('Fixed in') || arg.startsWith('b=Fixed in'))) {
        replies++;
        return Promise.resolve(err('HTTP 403: review thread is locked'));
      }
      return s.deps.gh(cwd, args);
    };
    const stale = kind === 'changed' || kind === 'sibling';
    const expected = stale ? { replies: 0, pushes: 0, failures: 1 } : { replies: 1, pushes: 1, failures: 0 };
    const gitRun = results.git;
    let changed = false;
    const publication = vi.spyOn(results, 'git').mockImplementation(async (cwd, args) => {
      const answer = await gitRun(cwd, args);
      if (stale && args[0] === 'fetch' && !changed) {
        changed = true;
        expect(s.store.keepPr(s.id, { pushed: git(s.repo, ['rev-parse', 'main']).trim() }).ok).toBe(true);
      }
      return answer;
    });
    const deps = { ...s.deps, gh };
    let watch = createPrWatch(deps);
    const settledPr = (): void => {
      if (stale) {
        expect(kept(s)).toMatchObject({ state: 'stopped', fixing: tracked, answering });
        expect(requiredPr(s).seen.filter((mark) => mark === `fix-failed:${id}`)).toHaveLength(1);
      } else {
        expectRecordedRepair(s, id);
        expect(requiredPr(s).answering).toEqual([]);
        expect(requiredPr(s).seen).not.toContain(`fix-failed:${id}`);
      }
    };
    const finished = (): void => { s.bus.emit({ type: 'task.done', taskId: id, summary: 'repaired', confidence: 1, workerId: 'fake', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: s.id }); };
    try {
      // A sibling's repair is taken up at its own ending: the PR follows the other one.
      if (kind === 'sibling') finished();
      await watch.tick();
      settledPr();
      await watch.tick();
      await watch.stop();
      watch = createPrWatch(deps);
      finished();
      await watch.tick();
      await watch.tick();
      expect(replies).toBe(expected.replies);
      expect(publication.mock.calls.filter(([, args]) => args[0] === 'push')).toHaveLength(expected.pushes);
      settledPr();
      expect(requiredPr(s).seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
      expect(requiredPr(s).seen.some((mark) => mark.startsWith(`fix:${id}:`))).toBe(!stale);
      expect(s.said.filter((line) => line.includes(`fix #${id} could not land`))).toHaveLength(expected.failures);
      const events = s.store.events(s.id, 100, ['task.alert']);
      expect(events.ok ? events.value.filter((e) => e.type === 'task.alert' && e.detail.includes(`fix #${id} could not land`)) : []).toHaveLength(expected.failures);
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      expect(git(origin, ['rev-parse', original.branch]).trim() === original.pushed).toBe(stale);
    } finally { publication.mockRestore(); await watch.stop(); s.store.close(); }
  });

  it.each(['push', 'fetch', 'readback', 'reply'])('settles an offline %s across recovery without losing a pushed repair', async (stage) => {
    const { s, id } = await replyReady();
    const waiting = stage === 'push' || stage === 'fetch';
    // The repair waits on what the host answers, whatever words git fails in.
    const words = ['Could not resolve host: github.com', BAD_GATEWAY, 'Recv failure: Connection reset by peer'];
    const { spy: offline, ran } = failingGit(waiting ? stage : '', ...words);
    let unreachable = true;
    const gh: Gh = (cwd, args) => {
      const selected = stage === 'readback' ? args.includes('--paginate') : args.some((arg) => arg.startsWith('Fixed in'));
      return !waiting && unreachable && selected ? Promise.resolve(err('Could not resolve host: github.com')) : s.deps.gh(cwd, args);
    };
    const deps = { ...s.deps, gh, net: { everyMs: 0, probe: () => Promise.resolve(!unreachable) } };
    const notices = (): readonly string[] => s.said.filter((line) => line.includes(`fix #${id} could not land`));
    const expected = waiting ? { notices: 1, fixing: `landing:${id}`, replies: 1 } : { notices: 0, fixing: '', replies: 0 };
    let watch = createPrWatch(deps);
    try {
      await watch.tick();
      await watch.tick();
      await watch.tick();
      expect(notices()).toHaveLength(expected.notices);
      expect(kept(s)?.fixing).toBe(expected.fixing);
      expect(kept(s)?.seen.filter((mark) => mark.endsWith(`:fix-offline:${id}`))).toHaveLength(expected.notices);
      if (waiting) expect(ran()).toBeGreaterThanOrEqual(words.length);
      else expectRecordedRepair(s, id);
      await watch.stop();
      watch = createPrWatch(deps);
      await watch.tick();
      expect(notices()).toHaveLength(expected.notices);
      const events = s.store.events(s.id, 100, ['task.alert']);
      expect(events.ok ? events.value.filter((e) => e.type === 'task.alert' && e.detail.includes(`fix #${id} could not land`)) : []).toHaveLength(expected.notices);
      offline.mockRestore();
      unreachable = false;
      await watch.tick();
      expectRecordedRepair(s, id);
      expect(s.h.replies).toHaveLength(expected.replies);
    } finally { offline.mockRestore(); await watch.stop(); s.store.close(); }
  });

  it.each([
    { kind: 'refusal that says nothing', words: "failed to push some refs to 'https://github.com/o/r.git'", spent: 0, sent: 2 },
    { kind: 'refusal that names a ref lock', words: '! [remote rejected] feat/x -> feat/x (cannot lock ref)', spent: 0, sent: 2 },
    { kind: 'dropped connection', words: BAD_GATEWAY, spent: 0, sent: 2 },
    { kind: 'network word on a remote that answers', words: 'connect ECONNREFUSED 127.0.0.1:5432', spent: 1, sent: 1 },
  ])('stops at a push hook’s $kind after one more try', async ({ words, spent, sent }) => {
    const { s, id } = await replyReady();
    expect(s.store.keepPr(s.id, { tries: { [`push:${id}`]: spent } }).ok).toBe(true);
    const { spy, ran } = failingGit('push', words);
    let watch = createPrWatch(s.deps);
    try {
      await watchTicks(watch, 4);
      watch = await restartWatch(watch, s.deps);
      expect(ran()).toBe(sent);
      expect(kept(s)).toMatchObject({ state: 'stopped', fixing: '' });
      expect(s.said.filter((line) => line.includes(`fix #${id} did not push`))).toHaveLength(1);
    } finally { spy.mockRestore(); await closeWatch(watch, s); }
  });

  it('re-plans an unpushed reservation after the user advances the remote', async () => {
    const s = await redOnce();
    const id = s.started[0] ?? '';
    const original = requiredPr(s);
      pendingRepair(s, id);
    const gitRun = results.git;
    const interrupt = vi.spyOn(results, 'git').mockImplementation((cwd, args) => args[0] === 'push'
      ? Promise.resolve(err('interrupted before pushing the reservation')) : gitRun(cwd, args));
    let watch = createPrWatch({ ...s.deps, net: { everyMs: 0, probe: () => Promise.resolve(false) } });
    await s.watch.stop();
    try {
      await watch.tick();
      const pending = kept(s)?.seen.find((mark) => mark.startsWith(`publishing:${id}:`));
      expect(pending).toBeDefined();
      const reserved = pending?.split(':')[3] ?? '';
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      expect(git(origin, ['rev-parse', original.branch]).trim()).toBe(original.pushed);
      await watch.stop();
      interrupt.mockRestore();
      writeFileSync(join(s.path, 'OWNER.md'), 'the owner advanced this fake PR\n');
      git(s.path, ['add', 'OWNER.md']);
      git(s.path, ['commit', '-q', '-m', 'Advance the fake PR']);
      git(s.path, ['push', '-q', 'origin', `HEAD:refs/heads/${original.branch}`]);
      const advanced = git(origin, ['rev-parse', original.branch]).trim();
      watch = createPrWatch(s.deps);
      await watch.tick();
      await watch.tick();
      const pushed = git(origin, ['rev-parse', original.branch]).trim();
      expect(pushed).not.toBe(reserved);
      expect(git(origin, ['merge-base', advanced, pushed]).trim()).toBe(advanced);
      expect(git(origin, ['show', `${pushed}:OWNER.md`]).trim()).toBe('the owner advanced this fake PR');
      expect(git(origin, ['show', `${pushed}:FIX.md`]).trim()).toBe(`fixed by ${id}`);
      expect(kept(s)).toMatchObject({ state: 'open', pushed, fixing: '' });
      expect(kept(s)?.seen.filter((mark) => mark.startsWith(`fix:${id}:`))).toEqual([`fix:${id}:${advanced}:${pushed}`]);
      expect(kept(s)?.seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
    } finally { interrupt.mockRestore(); await watch.stop(); s.store.close(); }
  });

  it('rolls back the PR row and emits a refusal when its work row cannot be marked merged, then retries', async () => {
    const s = await stand();
    const events: string[] = [];
    const off = s.bus.subscribe((e) => { if (e.type === 'task.merged') events.push('merged'); if (e.type === 'task.alert') events.push(e.detail); });
    const write = s.store.writeRowEvent.bind(s.store);
    const refused = vi.spyOn(s.store, 'writeRowEvent').mockImplementation((row, ...rest) => row.kind === 'task' && row.patch.state === 'merged' ? err(new Error('invalid recorded task state: future-state')) : write(row, ...rest));
    try {
      s.h.state = 'MERGED';
      await s.watch.tick();
      expect(kept(s)?.state).toBe('open');
      expect(s.store.task(s.id)).toMatchObject({ ok: true, value: { state: 'done' } });
      expect(events).toContain('could not save work state: invalid recorded task state: future-state');
      expect(events).not.toContain('merged');
      expect(s.said.some((line) => line.includes('merged into'))).toBe(false);
      refused.mockRestore();
      await s.watch.tick();
      expect(kept(s)?.state).toBe('merged');
      expect(events.filter((line) => line === 'merged')).toHaveLength(1);
    } finally { refused.mockRestore(); off(); closeStand(s); }
  });

  it('holds a green PR when its remote base cannot be fetched and carries the reason into repair', async () => {
    const s = await stand();
    try {
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      git(origin, ['update-ref', '-d', 'refs/heads/main']);
      s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
      await s.watch.tick();
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toEqual([]);
      expect(prState(s)).toBe('open');
      expect(s.started).toHaveLength(1);
      const repair = repairTask(s, 0);
      expect(kept(s)?.fixing).toBe(repair.id);
      expect(repair.brief).toContain('merge (merged with main)');
      expect(repair.brief).toContain("couldn't find remote ref main");
    } finally {
      closeStand(s);
    }
  });

  it('merges a green PR after restarting while its pre-merge check is pending', async () => {
    const s = await stand();
    s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
    const { entered, release: pending, gate } = pausedMergeGate();
    const interrupted = s.watch.tick();
    let fresh: PrWatch | undefined;
    try {
      await entered.promise;
      // The old code has already persisted :ready here, before the gate has an outcome.
      void s.watch.stop();
      expect(kept(s)).toMatchObject({ state: 'open', fixing: '' });
      expect(s.h.calls.filter((c) => c[1] === 'merge')).toEqual([]);
      fresh = createPrWatch(s.deps);
      await fresh.tick();
      await fresh.tick();
      expect(s.h.calls.filter((c) => c[1] === 'merge')).toEqual([
        ['pr', 'merge', '12', '--squash', '--match-head-commit', kept(s)?.pushed, '--repo', 'github.com/o/r'],
      ]);
      expect(prState(s)).toBe('merged');
      expect(s.said.at(-1)).toContain('merged into main on GitHub');
    } finally {
      void s.watch.stop();
      void fresh?.stop();
      // A dead daemon cannot finish its old gate; reject it only to release the test's pending tick.
      pending.reject(new Error('daemon stopped'));
      await interrupted.catch(() => undefined);
      gate.mockRestore();
      s.store.close();
    }
  });

  it.each([
    { step: 'oven-sh/setup-bun@v2', output: '##[error]Error: Unexpected HTTP response: 504', shell: false },
    { step: 'actions/checkout@v4', output: '##[error]Service unavailable', shell: false },
    { step: 'curl https://example.test/tool', output: 'Downloading tool\n##[error]HTTP response: 503', shell: true },
    { step: 'npm ci', output: 'Downloading package\n##[error]Request timed out', shell: true },
    { step: 'wget https://example.test/tool', output: 'Downloading tool\n##[error]read ECONNRESET', shell: true },
  ])('keeps $step red on $output: no outside-service comment, no rerun, its fix filed with a rerun offered', async ({ step, output, shell }) => {
    const s = await stand();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    const logKey = 'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs';
    s.h.checks = ['gates', 'near', 'other'].map((name, i) => ({
      name, state: name === 'other' ? 'pending' : 'fail', url: `https://github.com/o/r/actions/runs/7/job/${String(i + 1)}`,
    }));
    const log = ok([`##[group]Run ${step}`, ...(shell ? ['shell: /usr/bin/bash -e {0}'] : []), '##[endgroup]', output].join('\n'));
    const reruns = () => s.h.calls.filter((c) => c[1] === 'rerun');
    const comments = () => s.h.calls.filter((c) => c[0] === 'pr' && c[1] === 'comment');
    try {
      for (const error of ['HTTP 404: log not available yet', 'HTTP 504: gateway timeout', 'connection reset']) {
        s.h.logs[logKey] = err(error);
        s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs'] = err(error);
        await s.watch.tick();
        expect({ fixes: s.started, reruns: reruns(), comments: comments() }).toEqual({ fixes: [], reruns: [], comments: [] });
        expect(s.said.at(-1)).toContain(`could not read near failure — ${error}`);
      }
      s.h.logs[logKey] = log;
      s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs'] = log;
      await s.watch.tick();
      expect({ reruns: reruns(), comments: comments() }).toEqual({ reruns: [], comments: [] });
      expect(s.started).toHaveLength(1);
      expect(kept(s)?.tries['ci:gates']).toBe(1);
      expect(kept(s)?.facts?.checks).toMatchObject([{ name: 'gates', state: 'fail' }, { name: 'near', state: 'fail' }, { name: 'other', state: 'pending' }]);
      expect(s.said.filter((line) => line.includes('gates failed (to rerun it: gh run rerun 7 --failed)'))).toHaveLength(1);
    } finally {
      clock.mockRestore();
      closeStand(s);
    }
  });

  it.each([0, 3])('bounds unreadable job-log waits with %s log reads already spent', async (spent) => {
    const s = await stand();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    let watch = s.watch;
    const key = `${kept(s)?.pushed ?? ''}:log:7`;
    const logKey = 'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs';
    s.store.keepPr(s.id, { tries: { [key]: spent } });
    s.h.logs[logKey] = err('HTTP 404: job log unavailable');
    s.h.checks = [
      { name: 'gates', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' },
      { name: 'other', state: 'pending', url: 'https://github.com/o/r/actions/runs/7/job/2' },
    ];
    try {
      await watch.tick();
      for (let attempt = spent; attempt < 3; attempt++) {
        expect(s.started).toEqual([]);
        expect(kept(s)).toMatchObject({ tries: { [key]: attempt } });
        // Polling and restarting cannot reset the deadline or consume another attempt.
        void watch.stop();
        watch = createPrWatch(s.deps);
        await watch.tick();
        expect(kept(s)).toMatchObject({ tries: { [key]: attempt } });
        expect(s.started).toEqual([]);
        clock.mockReturnValue(start + (attempt - spent + 1) * 60_000);
        await watch.tick();
        expect(kept(s)).toMatchObject({ tries: { [key]: attempt + 1 } });
      }
      expect(s.started).toHaveLength(1);
      const fix = s.store.task(s.started[0] ?? '');
      if (!fix.ok || fix.value === null) throw new Error('no unreadable-log fix');
      expect(fix.value.brief).toContain('CI check `gates` failed');
      expect(fix.value.brief).toContain('Job log could not be read: HTTP 404: job log unavailable');
      expect(fix.value.brief).not.toContain('CI check `other` failed');
      expect(kept(s)?.tries['ci:gates']).toBe(1);
      expect(kept(s)?.facts?.checks).toMatchObject([{ state: 'fail' }, { state: 'pending' }]);
      expect(s.h.calls.filter((c) => c[1] === 'rerun')).toEqual([]);
      const reads = s.h.calls.filter((c) => c.join(' ') === logKey).length;
      await watch.tick();
      expect(s.started).toHaveLength(1);
      expect(s.h.calls.filter((c) => c.join(' ') === logKey)).toHaveLength(reads);
    } finally {
      void watch.stop();
      s.store.close();
      clock.mockRestore();
    }
  });

  it('says a CI evidence save failure and still files the fix for a red check', async () => {
    const s = await stand();
    const keepPr = s.store.keepPr.bind(s.store);
    const save = vi.spyOn(s.store, 'keepPr').mockImplementation((id, patch) =>
      patch.seen?.some((mark) => mark.includes(':failure:')) === true ? err(new Error('evidence save refused')) : keepPr(id, patch));
    s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/5/logs'] = ok('##[group]Run oven-sh/setup-bun@v2\n##[endgroup]\n##[error]Unexpected HTTP response: 504');
    s.h.checks = [{ name: 'install', state: 'fail', url: 'https://github.com/o/r/actions/runs/9/job/5' }];
    try {
      await s.watch.tick();
      expect(s.said.filter((line) => line.includes('could not keep CI evidence — evidence save refused'))).toHaveLength(1);
      expect(s.started).toHaveLength(1);
      expect(s.h.calls.filter((c) => c[1] === 'rerun' || (c[0] === 'pr' && c[1] === 'comment'))).toEqual([]);
    } finally {
      save.mockRestore();
      closeStand(s);
    }
  });

  it.each(['command', 'later action'])('files each red job’s failed %s while its run is still in progress', async (kind) => {
    const s = await stand();
    const gates = ['Clone found (typescript):', ' - src/a.ts [1:1 - 9:2]', ' - src/b.ts [3:1 - 11:2]', '##[error]Process completed with exit code 1.'];
    const near = [...Array.from({ length: 16 }, (_, i) => `test output ${String(i)}`), 'FAIL src/tell-queued.test.ts > queued notice', 'AssertionError: expected queued to be running', 'Expected: running', '##[error]Process completed with exit code 1.'];
    const jobLog = (lines: readonly string[]): string => [
      '##[group]Set up job', 'successful setup output', '##[endgroup]',
      ...(kind === 'later action' ? ['##[group]Run npm test', 'shell: /usr/bin/bash -e {0}', '##[endgroup]', 'tests passed'] : []),
      `##[group]Run ${kind === 'command' ? 'failed check' : 'actions/upload-artifact@v4'}`,
      ...(kind === 'command' ? ['shell: /usr/bin/bash -e {0}'] : []), '##[endgroup]',
      ...lines, '##[group]Post checkout', ...Array<string>(25).fill('cleanup output'), '##[error]cleanup also failed',
    ].map((line) => `2026-11-08T04:37:53.0000000Z \u001b[31m${line}\u001b[0m`).join('\r\n');
    s.h.logs = {
      'run view 7 --log-failed': err('run 7 is still in progress; logs will be available when it is complete'),
      'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs': ok(jobLog(gates)),
      'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs': ok(jobLog(near)),
      'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/4/logs': err('job log unavailable'),
      'run view 8 --log-failed': ok([...Array<string>(25).fill('old run output'), 'legacy run failure'].join('\n')),
    };
    s.h.checks = [
      { name: 'gates', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' },
      { name: 'near', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/2' },
      { name: 'other', state: 'pending', url: 'https://github.com/o/r/actions/runs/7/job/3' },
      { name: 'unavailable', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/4' },
      { name: 'legacy', state: 'fail', url: 'https://github.com/o/r/actions/runs/8' },
    ];
    try {
      await s.watch.tick();
      expect(s.started).toHaveLength(1);
      const filed = s.store.task(s.started[0] ?? '');
      if (!filed.ok || filed.value === null) throw new Error('no fix task');
      const brief = parseBriefLine(filed.value.brief).task;
      const excerpt = (name: string): string[] => {
        const section = brief.split(`- CI check \`${name}\` failed`)[1]?.split('\n- CI check ')[0] ?? '';
        return (section.match(/^ {4}.*$/gmu) ?? []).map((line) => line.slice(4));
      };
      expect(excerpt('gates')).toEqual(gates);
      expect(excerpt('near')).toEqual(near);
      expect(brief).not.toContain('- CI check `unavailable` failed');
      expect(excerpt('legacy')).toEqual([...Array<string>(19).fill('old run output'), 'legacy run failure']);
      expect(brief).toContain('put it in your lessons as `check <name>: <command>`');
      expect(s.h.calls.filter((c) => c[0] === 'run')).toEqual([['run', 'view', '8', '--log-failed']]);
      expect(s.h.calls.filter((c) => c[1] === '--allow-escape-sequences')).toEqual(
        ['1', '2', '4'].map((job) => ['api', '--allow-escape-sequences', `repos/{owner}/{repo}/actions/jobs/${job}/logs`]),
      );
      expect(kept(s)?.facts?.checks.find((c) => c.name === 'other')?.state).toBe('pending');
      expect(s.said.some((line) => line.includes('could not read unavailable failure — job log unavailable'))).toBe(true);
    } finally {
      void s.watch.stop();
      s.store.close();
    }
  });

  it.each(['failed', 'done'] as const)('preserves the running fix and its threads when a sibling ends %s without publishing', async (state) => {
    await withRedPr(async (s, pr) => {
      const sibling = s.started[0] ?? '';
      const tracked = s.store.addTask('Fix the other review finding', 'implement');
      if (!tracked.ok) throw tracked.error;
      s.store.updateTask(tracked.value, { state: 'running', reviewOf: s.id });
      s.store.keepPr(s.id, { fixing: tracked.value, answering: [{ key: 'thread:other', thread: 'T-other' }] });
      expect((state === 'done' ? fakeDone(s.store, sibling, { branch: null }) : s.store.updateTask(sibling, { state, branch: null })).ok).toBe(true);
      if (state === 'failed') {
        s.bus.emit({ type: 'task.failed', taskId: sibling, message: 'worker failed' });
      } else {
        s.bus.emit({ type: 'task.done', taskId: sibling, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: true, reviewOf: s.id });
      }
      await expect.poll(() => kept(s)?.state, { timeout: LANDED_MS }).toBe('stopped');
      expect(kept(s)).toMatchObject({ fixing: tracked.value, answering: [{ key: 'thread:other', thread: 'T-other' }], pushed: pr.pushed });
      expect(s.said.at(-1)).toContain(state === 'failed' ? `fix #${sibling} failed` : `fix #${sibling} did not push — the fix has no branch`);
    });
  });

  it.each([
    ['missing branch', 'the fix has no branch'],
    ['conflicting changes', 'the fix conflicts with'],
    ['push rejection', 'pre-receive hook declined'],
    // Full-auto filed and pushes this fix unasked: with the jail off its workers ran unconfined, so it is held.
    ['the jail off', 'nothing was pushed on its own: the jail is off (BRIEFY_JAIL=off)'],
  ])('reports %s without claiming publication or changing the remote head', async (failure, reason) => {
    if (failure === 'the jail off') onTestFinished(() => { vi.unstubAllEnvs(); });
    await withRedPr(async (s, pr) => {
      const fixId = s.started[0] ?? '';
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      if (failure === 'conflicting changes') {
        writeFileSync(join(s.path, 'FIX.md'), 'the teammate fixed it differently\n');
        git(s.path, ['add', 'FIX.md']);
        git(s.path, ['commit', '-q', '-m', 'Keep the teammate fix']);
        git(s.path, ['push', '-q', 'origin', `HEAD:refs/heads/${pr.branch}`]);
      } else if (failure === 'push rejection') {
        writeFileSync(join(origin, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      } else if (failure === 'the jail off') {
        vi.stubEnv('BRIEFY_JAIL', 'off');
      }
      const before = git(origin, ['rev-parse', pr.branch]).trim();
      if (failure === 'missing branch') {
        expect(fakeDone(s.store, fixId, { branch: null }).ok).toBe(true);
        s.bus.emit({ type: 'task.done', taskId: fixId, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: true, reviewOf: s.id });
      } else {
        await fixLands(s, fixId, [], pr.pushed);
      }
      // GitHub answers, so a push it did not take is sent once more on the next look.
      if (failure === 'push rejection') { await expect.poll(() => kept(s)?.tries[`push:${fixId}`], { timeout: LANDED_MS }).toBe(1); await s.watch.tick(); }
      await expect.poll(() => s.said.find((line) => line.includes(`fix #${fixId} did not push`)), { timeout: LANDED_MS }).toContain(reason);
      expect(kept(s)).toMatchObject({ state: 'stopped', pushed: pr.pushed, fixing: '' });
      expect(kept(s)?.seen.some((mark) => mark.startsWith(`publishing:${fixId}:`))).toBe(false);
      expect(git(origin, ['rev-parse', pr.branch]).trim()).toBe(before);
      expect(s.said.some((line) => line.includes(`pushed fix #${fixId}`))).toBe(false);
    });
  });

  it.each(['older', 'tracked'])('publishes both sibling follow-ups when the %s fix finishes first', async (first) => {
    await withRedPr(async (s, pr) => {
      const second = s.store.addTask('Fix the other review finding', 'implement');
      if (!second.ok) throw second.error;
      s.store.keepPr(s.id, { fixing: second.value, answering: [{ key: 'thread:other', thread: 'T-other' }] });
      const fixes = [...s.started, second.value].map((id, index) => {
        const branch = `fix/sibling-${id}`;
        const wt = mkdtempSync(join(tmpdir(), 'briefy-sibling-'));
        git(s.repo, ['worktree', 'add', '-q', '-b', branch, wt, pr.pushed]);
        const file = `FIX-${String(index)}.md`;
        writeFileSync(join(wt, file), `finding ${String(index)} fixed\n`);
        git(wt, ['add', file]);
        git(wt, ['commit', '-q', '-m', 'Fix the review finding']);
        s.store.updateTask(id, { state: 'running', branch, reviewOf: s.id, summary: 'fixed' });
        return { id, branch, sha: git(wt, ['rev-parse', 'HEAD']).trim(), file };
      });
      const ordered = first === 'older' ? fixes : [...fixes].reverse();
      for (const [index, fix] of ordered.entries()) {
        expect(fakeDone(s.store, fix.id).ok).toBe(true);
        s.bus.emit({ type: 'task.done', taskId: fix.id, summary: 'fixed', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: fix.branch, firstDone: true, reviewOf: s.id });
        if (first === 'tracked') continue;
        await expect.poll(() => s.said.filter((line) => line.includes('pushed fix')).length, { timeout: LANDED_MS }).toBe(index + 1);
        if (index === 0) {
          expect(kept(s)).toMatchObject({ state: 'open', fixing: second.value, answering: [{ key: 'thread:other', thread: 'T-other' }] });
          expect(s.h.calls.filter((c) => c.includes('t=T-other'))).toHaveLength(0);
          s.h.said = [{ key: 'comment:99', body: 'Keep the other fix running', author: 'ana', bot: false, trusted: true, thread: '', path: '' }];
          await new Promise<void>((resolve) => setImmediate(resolve));
          await s.watch.tick();
          expect(s.started).toHaveLength(1);
          expect(prState(s)).toBe('open');
        }
      }
      await expect.poll(() => s.said.filter((line) => line.includes('pushed fix')).length, { timeout: LANDED_MS }).toBe(2);
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      const head = git(origin, ['rev-parse', pr.branch]).trim();
      expect(kept(s)).toMatchObject({ pushed: head, fixing: '', answering: [] });
      const replies = s.h.calls.filter((c) => c.includes('t=T-other'));
      expect(replies).toHaveLength(1);
      const trackedHead = first === 'older' ? head : git(s.repo, ['rev-parse', `fix/sibling-${second.value}`]).trim();
      expect(replies[0]?.find((arg) => arg.startsWith('b='))).toContain(`Fixed in ${trackedHead.slice(0, 8)}. ${OWN_MARK}`);
      for (const fix of fixes) {
        expect(git(s.repo, ['merge-base', fix.sha, head]).trim()).toBe(fix.sha);
        expect(git(origin, ['show', `${head}:${fix.file}`]).trim()).toBe(`finding ${String(fixes.indexOf(fix))} fixed`);
      }
      s.h.said = [];
      expect(await mergeOnGreen(s)).toEqual([]);
      expect(prState(s)).toBe('open');
      expect(s.said.at(-1)).toContain('not the commit its completion evidence verified');
      // The composed head is new work: its own completed verification is needed before merging it.
      expect(fakeDone(s.store, s.id).ok).toBe(true);
      expect(await mergeOnGreen(s)).toEqual(['pr', 'merge', '12', '--squash', '--match-head-commit', head, '--repo', 'github.com/o/r']);
      expect(prState(s)).toBe('merged');
    });
  });

  // Wave 5: every merged task left its branch on GitHub. Deleted there through the API, never `gh pr merge --delete-branch`,
  // which deletes the local branch too and switches the checkout it runs in.
  it.each(['deleted', 'refused', 'protected'] as const)('drops its head branch on GitHub once merged, never a local one, and says a delete that did not happen (%s)', async (way) => {
    const s = await stand();
    try {
      s.h.drop = way === 'refused' ? err('gh: Reference does not exist (HTTP 422)') : ok('');
      s.h.guarded = way === 'protected';
      const branch = kept(s)?.branch ?? '';
      git(s.repo, ['update-ref', `refs/remotes/origin/${branch}`, branch]);
      const local = (): readonly string[] => [git(s.repo, ['symbolic-ref', 'HEAD']), git(s.repo, ['rev-parse', branch]), git(s.repo, ['worktree', 'list', '--porcelain'])];
      const before = local();
      expect((await mergeOnGreen(s))[1]).toBe('merge');
      expect(prState(s)).toBe('merged');
      expect(s.h.calls.filter((c) => c.includes('DELETE'))).toEqual(way === 'protected' ? [] : [['api', '--hostname', 'github.com', `repos/o/r/git/refs/heads/${branch}`, '-X', 'DELETE']]);
      expect(local()).toEqual(before);
      expect(git(s.repo, ['for-each-ref', `refs/remotes/origin/${branch}`]) === '').toBe(way === 'deleted');
      expect(s.said.filter((l) => l.includes(`did not delete its branch ${branch} on GitHub`))).toHaveLength(way === 'deleted' ? 0 : 1);
    } finally {
      closeStand(s);
    }
  });

  it('merges the PR of work asked for as separate commits by a merge commit, whatever the setting, and by the repository’s own way where it names one', async () => {
    onTestFinished(() => { holdSettings({}); });
    for (const [declared, way] of [[undefined, '--merge'], ['squash', '--squash']] as const) {
      const s = await stand({ beforePr: (r) => {
        recording(r.store).bus.emit({ type: 'task.created', taskId: r.id, brief: 'add a file', compiled: null, commits: 'separate' });
        if (declared === undefined) return;
        writeFileSync(join(r.repo, '.briefy.json'), JSON.stringify({ checks: [], merge: declared }));
        git(r.repo, ['commit', '-q', '-am', 'land by squash']);
      } });
      holdSettings({ [s.repo]: { way: 'squash' } });
      try {
        expect((await mergeOnGreen(s))[3]).toBe(way);
      } finally {
        closeStand(s);
      }
    }
  });

  it('merges by a merge commit where the request cannot be read, and says so', async () => {
    const s = await stand();
    const read = s.store.events.bind(s.store);
    // Only the request's read fails: a completion's reads the whole log for the same event.
    const events = vi.spyOn(s.store, 'events').mockImplementation((...at) => (at[2]?.join() === 'task.created' && at[1] < Number.MAX_SAFE_INTEGER ? err(new Error('disk I/O error')) : read(...at)));
    try {
      expect((await mergeOnGreen(s))[3]).toBe('--merge');
      expect(s.said.join('\n')).toContain('PR #12: whether separate commits were asked for could not be read (disk I/O error)');
    } finally {
      events.mockRestore();
      closeStand(s);
    }
  });

  it('leaves the Merge method setting out of a pull request nobody asked to land as separate commits', async () => {
    onTestFinished(() => { holdSettings({}); });
    const s = await stand();
    holdSettings({ [s.repo]: { way: 'merge' } });
    try {
      expect((await mergeOnGreen(s))[3]).toBe('--squash');
    } finally {
      closeStand(s);
    }
  });

  it('red CI → fix → pushed candidate → green → merged without inventing a gate command', async () => {
    const s = await lintRed();
    const configBefore = readFileSync(join(s.repo, '.briefy.json'), 'utf8');
    expect(s.started).toHaveLength(1);
    expect(s.said.at(-1)).toContain('lint failed (to rerun it: gh run rerun 7 --failed) — fixing it in #');
    const fixId = s.started[0] ?? '';
    await fixLands(s, fixId, ['check lint: npm run lint']);
    expect(s.said.at(-1)).toContain('pushed fix');
    expect(s.said.at(-1)).not.toContain('now runs before every PR');
    expect(readFileSync(join(s.repo, '.briefy.json'), 'utf8')).toBe(configBefore);
    // A fix's lesson is kept nowhere (2026-12-13): it rides the report alone.
    expect(candidateOf(s, 'check lint: npm run lint')).toBeUndefined();
    expect(await mergeOnGreen(s)).toEqual(['pr', 'merge', '12', '--squash', '--match-head-commit', kept(s)?.pushed, '--repo', 'github.com/o/r']);
    expect(prState(s)).toBe('merged');
    // The fix went out inside the PR, so it is merged with it — it read `done` for good, a row waiting on a merge (2026-11-26).
    expect(s.store.task(fixId)).toMatchObject({ value: { state: 'merged' } });
    void s.watch.stop();
  });

  it.each([
    ['Keep merge attribution and the complete original title', 'Keep merge attribution and the complete original title (#12)'],
    ['Keep merge attribution and every agent trailer on planned work', 'Keep merge attribution and every agent trailer on… (#12)'],
  ])('planned-work merges use the PR title and carry each trailer once: %s', async (title, subject) => {
    const agents = ['Agent One <one@example.test>', 'Agent Two <two@example.test>'].map((identity) => {
      const line = coauthorLine(identity);
      if (!line.ok) throw new Error(line.error);
      return line.value;
    });
    const s = await stand({ beforePr: (r) => {
      const message = `Keep merge attribution\n\n${[BRIEFY_COAUTHOR, ...agents, taskTrace(r.id)].join('\n')}`;
      git(r.path, ['commit', '--amend', '-q', '-m', message]);
      git(r.path, ['commit', '--allow-empty', '-q', '-m', message]);
      // The commits above moved the tip: the work is verified again, as a real task is before its PR.
      expect(fakeDone(r.store, r.id).ok).toBe(true);
    } });
    try {
      asPlanned(s);
      s.h.title = title;
      const merge = await mergeOnGreen(s);
      expect(merge).toEqual([
        'pr', 'merge', '12', '--merge', '--match-head-commit', kept(s)?.pushed, '--repo', 'github.com/o/r',
        '--subject', subject, '--body', [BRIEFY_COAUTHOR, ...agents, taskTrace(s.id)].join('\n'),
      ]);
      expect(merge[merge.indexOf('--subject') + 1]?.length).toBeLessThanOrEqual(60);
      expect(merge[merge.indexOf('--body') + 1]?.split('\n').filter((line) => line === BRIEFY_COAUTHOR)).toHaveLength(1);
      expect(prState(s)).toBe('merged');
    } finally {
      closeStand(s);
    }
  });

  it.each(['GitHub', 'merge gate'])('repairs repeated red %s checks with prior commits and fresh logs, then stops and says it is the person’s', async (source) => {
    const s = await stand();
    const gate = source === 'merge gate' ? vi.spyOn(prGate, 'gateMerge') : undefined;
    const check = (round: number): void => {
      const failure = `AssertionError: repair ${String(round)} still loses the queued notice`;
      if (gate !== undefined) {
        s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
        gate.mockResolvedValue([{ name: 'test (merged with main)', state: 'fail', url: '', tail: failure }]);
      } else {
        const job = String(round + 1);
        s.h.checks = [{ name: 'test', state: 'fail', url: `https://github.com/o/r/actions/runs/7/job/${job}` }];
        s.h.logs[`api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/${job}/logs`] = ok(failure);
      }
    };
    const commits: string[] = [];
    try {
      check(0);
      await s.watch.tick();
      for (let round = 1; round <= REVIEW.fixRounds; round += 1) {
        expect(s.started).toHaveLength(round);
        const id = s.started[round - 1] ?? '';
        await fixLands(s, id, []);
        commits.push(git(s.repo, ['rev-parse', `fix/pr-${id}`]).trim());
        check(round);
        if (round === 1 && source === 'GitHub') {
          s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs'] = err('job log unavailable');
          await s.watch.tick();
          expect(kept(s)).toMatchObject({ state: 'open', fixing: '' });
          expect(s.started).toHaveLength(1);
          expect(s.said.at(-1)).toContain('could not read test failure — job log unavailable');
          await s.watch.tick();
          await s.watch.tick();
          // Read again every tick, and said once while the PR stays as it was.
          expect(s.said.filter((line) => line.includes('could not read test failure — job log unavailable'))).toHaveLength(1);
          expect(kept(s)?.seen.filter((key) => key.includes(':log:7:after:'))).toHaveLength(1);
          check(round);
        }
        await s.watch.tick();
        if (round < REVIEW.fixRounds) await repairContinues(s, round, commits);
      }
      expect(prState(s)).toBe('stopped');
      expect(s.started).toHaveLength(REVIEW.fixRounds);
      const told = `still fails after ${String(REVIEW.fixRounds)} repairs, so Briefy stopped here: it is yours.`;
      expect(s.said.at(-1)).toContain(told);
      const comments = (): number => s.h.calls.filter((c) => c[1] === 'comment' && c.some((arg) => arg.includes(told))).length;
      expect(comments()).toBe(1);
      // It is said once: the next reads of a stopped PR repeat nothing and file nothing.
      await watchTicks(s.watch, 2);
      expect([comments(), s.started.length, prState(s)]).toEqual([1, REVIEW.fixRounds, 'stopped']);
    } finally {
      gate?.mockRestore();
      closeStand(s);
    }
  });

  it('a comment is fixed and answered, while its inferred lesson is kept nowhere', async () => {
    const s = await commentedOnce('name the flag in kebab-case');
    const fixId = s.started[0] ?? '';
    expect(taskIn(s.store, fixId)?.origin).toMatchObject({ kind: 'pr-fix', ref: s.id, facts: { others: true } });
    await fixLands(s, fixId, ['name every CLI flag in kebab-case']);
    expect(s.h.calls.some((c) => c[1] === 'comment' && (c.at(-1) ?? '').startsWith('Fixed in'))).toBe(true);
    const kept = s.store.byKind('feedback', s.repo);
    expect(kept.ok ? kept.value.map((m) => m.text) : []).not.toContain('name every CLI flag in kebab-case');
    expect(candidateOf(s, 'name every CLI flag in kebab-case')).toBeUndefined();
    expect(s.cards).toEqual([]);
    void s.watch.stop();
  });

  it('a fix of a red check alone quotes nobody, so it stays the work of whoever opened the PR', async () => {
    const s = await redOnce();
    expect(taskIn(s.store, s.started[0] ?? '')?.origin).toEqual({ kind: 'pr-fix', ref: s.id });
    void s.watch.stop();
  });

  it('a long comment reaches its fix whole, and one past the most says how to read the rest', async () => {
    const long = `${'The retry loop drops the last error. '.repeat(100)}Keep it, and rethrow it after the third try.`;
    const s = await commentedOnce(long, 'x'.repeat(7_000)), { brief } = repairTask(s, 0);
    void s.watch.stop();
    expect(brief).toContain(long);
    expect(brief).toMatch(/\[\d+ of 7000 characters shown; the rest: gh api repos\/\{owner\}\/\{repo\}\/issues\/12\/comments --paginate --jq '/u);
  });

  it('keeps a standing PR lesson as user authority only after an actual user answer', async () => {
    const { s, id } = await lessonReady();
    const fix = s.store.task(id), pr = kept(s);
    if (!fix.ok || fix.value === null || pr === null) throw new Error('missing fix');
    const ask = vi.spyOn(s.deps.asker, 'ask').mockResolvedValue('y');
    try {
      await prFix.landFix({ ...s.deps, auto: () => false }, pr, fix.value);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0]?.[0]).toContain('Keep it as a standing line?');
      expect(s.store.byKind('feedback', s.repo)).toMatchObject({ value: [expect.objectContaining({ text: 'name every CLI flag in kebab-case', provenance: 'user', source: 'github:pr-12' })] });
      expect(candidateOf(s, 'name every CLI flag in kebab-case')).toBeUndefined();
    } finally { ask.mockRestore(); closeStand(s); }
  });

  it('a protected branch stops at "waiting on approval", once', async () => {
    const s = await stand();
    s.h.review = 'REVIEW_REQUIRED';
    await s.watch.tick();
    await waits(s, 'waiting on approval');
    expect(s.said.filter((l) => l.includes('waiting on approval'))).toHaveLength(1);
    noMerge(s);
  });

  // 13 of the 69 merges of 7–9 November were of heads GitHub had listed no check on, two of them repaired from a red one.
  it.each([{ what: 'none listed', skipped: [] }, { what: 'one skipped at once', skipped: ['sign'] }])('never merges a head no check ran on while the repo has a CI, and says what it waits on ($what)', async ({ skipped }) => {
    const s = await stand({ workflows: true });
    s.h.skipped = [...skipped];
    try {
      await watchTicks(s.watch, 2);
      expect([mergeCommands(s), prState(s)]).toEqual([[], 'open']);
      const late = await restartWatch(s.watch, { ...s.deps, quietMs: 0 });
      expect([mergeCommands(s), prState(s)]).toEqual([[], 'waiting']);
      expect(s.said.filter((l) => l.includes('waits — no CI check has run on the commit Briefy pushed'))).toHaveLength(1);
      expect(s.said.join('\n')).not.toContain('green');
      s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
      await watchTicks(late, 2);
      expect([mergeCommands(s).length, prState(s)]).toEqual([1, 'merged']);
      await late.stop();
    } finally { closeStand(s); }
  });

  it('reads the PR once more right before the merge: a check that went red meanwhile is fixed, not merged over', async () => {
    const s = await stand({ auto: false, answer: 'merge' });
    s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
    s.bus.subscribe((e) => { if (e.type === 'question.asked') s.h.checks = [{ name: 'test', state: 'fail', url: '' }]; });
    try {
      await s.watch.tick();
      expect([mergeCommands(s), prState(s)]).toEqual([[], 'open']);
    } finally { closeStand(s); }
  });

  it('a merge GitHub refuses is said in its own words, taken back, and asked for again only once the base moved', async () => {
    const s = await stand();
    s.h.merge = err('GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest)');
    try {
      await watchTicks(s.watch, 4);
      // GitHub asks for it again: once more as it stands, then only once something has changed.
      expect([mergeCommands(s).length, prState(s)]).toEqual([2, 'waiting']);
      expect(s.said.at(-1)).toContain('GitHub would not merge it: GraphQL: Base branch was modified.');
      expect(mergeSent(s)).toBe(false);
      expectTaskDone(s);
      s.h.merge = ok('');
      git(s.repo, ['commit', '-q', '--allow-empty', '-m', 'another landed']);
      git(s.repo, ['push', '-q', 'origin', 'HEAD:main']);
      await watchTicks(s.watch, 2);
      expect([mergeCommands(s).length, prState(s)]).toEqual([3, 'merged']);
    } finally { closeStand(s); }
  });

  it('a conflict GitHub refused a merge on is still read, and gets its fix', async () => {
    const s = await stand();
    s.h.merge = err('X Pull request o/r#512 is not mergeable: the merge commit cannot be cleanly created.');
    try {
      await s.watch.tick();
      s.h.conflict = true;
      await s.watch.tick();
      expect([mergeCommands(s).length, s.started.length]).toEqual([1, 1]);
    } finally { closeStand(s); }
  });

  it('a merge that was never sent leaves nothing behind, and the next read sends it', async () => {
    const s = await stand();
    const title = 'pr view 12 --repo github.com/o/r --json title --jq .title';
    s.h.logs[title] = err('error connecting to api.github.com');
    try {
      asPlanned(s);
      await s.watch.tick();
      expect([mergeCommands(s), prState(s)]).toEqual([[], 'open']);
      expect(mergeSent(s)).toBe(false);
      s.h.logs = {};
      await watchTicks(s.watch, 2);
      expect([mergeCommands(s).length, prState(s)]).toEqual([1, 'merged']);
    } finally { closeStand(s); }
  });

  it('a merge whose answer was lost is said once, never sent again, and a PR closed meanwhile is recorded closed', async () => {
    const s = await stand();
    s.h.merge = err('error connecting to api.github.com');
    try {
      await watchTicks(s.watch, 3);
      expect(s.said.filter((l) => l.includes('has not said yet whether it merged this'))).toHaveLength(1);
      expect([mergeCommands(s).length, prState(s)]).toEqual([1, 'open']);
      s.h.state = 'CLOSED';
      await watchTicks(s.watch, 2);
      expect([mergeCommands(s).length, prState(s)]).toEqual([1, 'closed']);
      expectTaskDone(s);
    } finally { closeStand(s); }
  });

  it('reconciles a response-lost merge after restart without sending another command', async () => {
    const s = await stand();
    s.h.merge = err('error connecting to api.github.com');
    let next: PrWatch | undefined;
    try {
      await tickPendingMerge(s);
      s.h.state = 'MERGED';
      next = await restartWatch(s.watch, s.deps);
      expect(prState(s)).toBe('merged');
      expect(mergeCommands(s)).toHaveLength(1);
      expect(s.store.task(s.id)).toMatchObject({ value: { state: 'merged' } });
      expect(requiredPr(s).seen).toContain(`merged-as:${requiredPr(s).pushed}`);
    } finally { await next?.stop(); await s.watch.stop(); s.store.close(); }
  });

  it('does not call a queued GitHub merge completed until authoritative readback is merged', async () => {
    const { s, news } = await queuedMerge();
    try {
      await watchTicks(s.watch, 3);
      expectQueuedMerge(s, news.seen);
      expect(mergeSent(s)).toBe(true);
      s.h.state = 'MERGED';
      await watchTicks(s.watch, 2);
      expect(prState(s)).toBe('merged');
      expect(news.seen).toEqual(['task.merged']);
      expect(mergeCommands(s)).toHaveLength(1);
    } finally { await news.close(); }
  });

  it.each(['request', 'owner', 'stop', 'progress'])('records the queued merge, and the work only where it is still what was merged (%s changed)', async (change) => {
    const { s, news } = await queuedMerge();
    try {
      await s.watch.tick();
      if (change === 'request') expect(s.store.updateTask(s.id, { brief: 'a different request' }).ok).toBe(true);
      if (change === 'owner') expect(s.store.updateTask(s.id, { ownerToken: 'new-owner', ownerRevision: 1 }).ok).toBe(true);
      if (change === 'stop') expect(s.store.updateTask(s.id, { stopRevision: 1, stopReason: 'owner stopped' }).ok).toBe(true);
      if (change === 'progress') expect(s.store.keepPr(s.id, { answering: [{ key: 'new-thread', thread: 'new-thread' }] }).ok).toBe(true);
      s.h.state = 'MERGED';
      await watchTicks(s.watch, 2);
      expect([prState(s), mergeCommands(s).length, news.seen]).toEqual(['merged', 1, change === 'progress' ? ['task.merged'] : []]);
      if (change !== 'progress') expectTaskDone(s);
      if (change === 'progress') expect(requiredPr(s).answering).toEqual([{ key: 'new-thread', thread: 'new-thread' }]);
    } finally { await news.close(); }
  });

  // Full-auto merges on GitHub only where `/github merge` said so, and only on GitHub's own green.
  it.each([
    { said: 'pr', checks: true, merged: false },
    { said: 'merge', checks: false, merged: false },
    { said: 'merge', checks: true, merged: true },
  ] as const)('merges on GitHub where this repo said $said, with a GitHub check $checks: $merged', async ({ said, checks, merged }) => {
    const s = await stand({ publishing: { now: () => Promise.resolve(said), keep: () => Promise.resolve() } });
    if (checks) s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
    await s.watch.tick();
    expect(s.h.calls.some((c) => c[1] === 'merge')).toBe(merged);
    if (!merged) expect(s.said.at(-1)).toMatch(/ — merge it when you like · /u);
    void s.watch.stop();
  });

  // With the jail off the workers ran unconfined: full-auto's own merge on GitHub stops at the open PR, and says why.
  it('holds its merge on GitHub at the open PR while the jail is off', async () => {
    const s = await stand();
    vi.stubEnv('BRIEFY_JAIL', 'off');
    try {
      await s.watch.tick();
      expect(s.h.calls.some((c) => c[1] === 'merge')).toBe(false);
      expect(s.said.at(-1)).toContain('not merged: nothing was merged on its own: the jail is off (BRIEFY_JAIL=off)');
    } finally { vi.unstubAllEnvs(); void s.watch.stop(); }
  });

  // PR #19 (2026-10-28 04:34): merged on GitHub past the merge queue, and main was red until it was reverted.
  it('with the merge queue on, a green PR into main is never merged on GitHub, and says why once', async () => {
    const s = await stand();
    git(s.repo, ['config', 'briefy.queue', 'on']);
    await s.watch.tick();
    await s.watch.tick();
    expect(s.said.filter((l) => l.includes('the merge queue is on'))).toHaveLength(1);
    noMerge(s);
  });

  it.each(['queued', 'running', 'verifying', 'paused', 'blocked', 'done', 'failed', 'dropped', 'merged'])('records the external PR fact without certifying changed local task state %s', async (state) => {
    const s = await stand();
    try {
      expect(s.store.updateTask(s.id, { brief: 'a changed request', state: 'queued' }).ok).toBe(true);
      if (state === 'verifying') expect(s.store.updateTask(s.id, { state: 'running' }).ok).toBe(true);
      expect((state === 'done' ? fakeDone(s.store, s.id) : s.store.updateTask(s.id, { state })).ok).toBe(true);
      expect(await mergedOnGitHub(s)).toBe('merged');
      expect(requiredPr(s).seen).toContain(`merged-as:${requiredPr(s).pushed}`);
      // Finished again on the very commit GitHub merged, it is the work that landed.
      expect(s.store.task(s.id)).toMatchObject({ ok: true, value: { state: state === 'done' ? 'merged' : state } });
    } finally { closeStand(s); }
  });
});

describe('the PR watch, on any other dial', () => {
  it('asks before each step: a fix, then the merge', async () => {
    const s = await redOnce({ auto: false, answer: 'fix' });
    expect(s.cards.at(-1)?.text).toContain('PR #12: test failed — fix it?');
    expect(s.started).toHaveLength(1);
    void s.watch.stop();
  });

  it('"leave it" is never asked again for that commit', async () => {
    const s = await stand({ auto: false, answer: 'leave it' });
    s.h.checks = [{ name: 'test', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' }];
    s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs'] = ok('##[group]Run npm test\nshell: bash\n##[endgroup]\n##[error]Assertion failed');
    s.store.keepPr(s.id, { seen: [`${kept(s)?.pushed ?? ''}:failure:{"name":"test","url":"","failure":"invalid"}`] });
    await s.watch.tick();
    await s.watch.tick();
    expect(s.cards).toHaveLength(1);
    expect(s.started).toHaveLength(0);
    expect(s.said.some((line) => line.includes('invalid saved CI evidence; reading the job again'))).toBe(true);
    expect(s.h.calls.filter((c) => c[1] === '--allow-escape-sequences')).toHaveLength(1);
    void s.watch.stop();
  });

  it('green asks to merge, and "not now" merges nothing', async () => {
    const s = await stand({ auto: false, answer: 'not now' });
    await s.watch.tick();
    expect(s.cards.at(-1)?.text).toContain('merge it on GitHub?');
    noMerge(s);
  });
});

/** The stand under cards nobody answers, beside a second PR of the same repo (#13) that its owner closed on GitHub. */
const unanswered = async (s: Stood) => {
  await s.watch.stop();
  const asker = createAsker(s.bus);
  s.store.ensureTask('86', 'Another change', 'implement');
  expect(s.store.keepPr('86', { repo: s.repo, number: 13, url: 'https://github.com/o/r/pull/13', branch: 'other', base: 'main', pushed: 'head' }).ok).toBe(true);
  const gh: Gh = (cwd, args) => args.includes('n=13')
    ? Promise.resolve(ok(JSON.stringify({ data: { repository: { pullRequest: { state: 'CLOSED', headRefOid: 'head' } } } })))
    : s.deps.gh(cwd, args);
  const deps: PrWatchDeps = { ...s.deps, asker, gh };
  const up = (): readonly string[] => asker.pending().map((card) => card.text);
  const answer = (word: string, off?: Off, by: 'owner' | 'phone' = 'owner'): void => { asker.answer(asker.pending()[0]?.questionId ?? '', word, by, off === undefined ? undefined : { off }); };
  // Whose answer a card got is read back from the store, where the daemon's bus keeps it.
  const lines = keepingIn(s.store);
  s.bus.subscribe((e) => { if (e.type === 'question.answered') lines.emit(e); });
  const watch = createPrWatch(deps);
  await watch.tick();
  await watch.tick();
  return { s, deps, watch, up, answer };
};
type Unanswered = Awaited<ReturnType<typeof unanswered>>;

/** The other PR was read under the one card that is up. */
const readBeside = (c: Unanswered, card: string): void => {
  expect(c.up()).toHaveLength(1);
  expect(c.up()[0]).toContain(card);
  expect(c.s.store.prOf('86')).toMatchObject({ value: { state: 'closed' } });
};
const FAILING: PrCheck = { name: 'test', state: 'fail', url: '' };
const carded = async (card: 'merge' | 'fix'): Promise<Unanswered> => {
  const s = await stand({ auto: false });
  if (card === 'fix') s.h.checks = [FAILING];
  return unanswered(s);
};
const CARDS = { merge: 'merge it on GitHub?', fix: 'test failed — fix it?' } as const;

describe('a PR card nobody answers', () => {
  it.each(['merge', 'fix'] as const)('holds up no other PR, and a stop takes the %s card down with nothing decided', async (kind) => {
    const c = await carded(kind);
    let watch = c.watch;
    try {
      readBeside(c, CARDS[kind]);
      await watch.stop();
      expect(c.up()).toEqual([]);
      expect(requiredPr(c.s).seen.filter((mark) => /:ready$|:ci:/u.test(mark))).toEqual([]);
      expect(prState(c.s)).toBe('open');
      watch = await restartWatch(watch, c.deps);
      expect(c.up()).toHaveLength(1);
      expect(c.up()[0]).toContain(CARDS[kind]);
      expect(c.s.started).toEqual([]);
      expect(mergeCommands(c.s)).toEqual([]);
    } finally { await closeWatch(watch, c.s); }
  });

  it.each(['merge', 'fix'] as const)('acts once on the answer its %s card gets later', async (kind) => {
    const c = await carded(kind);
    try {
      c.answer(kind);
      await expect.poll(() => kind === 'merge' ? prState(c.s) : c.s.started.length, { timeout: LANDED_MS }).toBe(kind === 'merge' ? 'merged' : 1);
      await watchTicks(c.watch, 2);
      expect([c.up().length, c.s.started.length, mergeCommands(c.s).length]).toEqual([0, Number(kind === 'fix'), Number(kind === 'merge')]);
    } finally { await closeWatch(c.watch, c.s); }
  });

  it('sends no merge for a phone cut off while its answer waited for the gate', async () => {
    const c = await carded('merge'), phone = new AbortController(), { entered, release, gate } = pausedMergeGate();
    try {
      c.answer('merge', whyCut(phone.signal));
      await entered.promise;
      phone.abort();
      release.resolve([]);
      await c.watch.stop();
      expect([prState(c.s), mergeCommands(c.s)]).toEqual(['open', []]);
    } finally { release.resolve([]); gate.mockRestore(); await closeWatch(c.watch, c.s); }
  });

  it('files no repair on the yes of a phone cut off before it was filed, says so, and asks again', async () => {
    const c = await carded('fix'), phone = new AbortController();
    try {
      c.answer('fix', whyCut(phone.signal), 'phone');
      phone.abort();
      await expect.poll(() => c.s.said.at(-1), { timeout: LANDED_MS }).toContain('no repair was filed — the phone that said yes was cut off');
      await c.watch.tick();
      expect([c.s.started.length, requiredPr(c.s).fixing, c.up().length]).toEqual([0, '', 1]);
    } finally { await closeWatch(c.watch, c.s); }
  });

  it.each([['phone', true], ['owner', false]] as const)('pushes no repair a phone said yes to once that phone is cut off, and the user’s own all the same: %s', async (by, held) => {
    const c = await carded('fix'), { s } = c, head = requiredPr(s).pushed;
    try {
      c.answer('fix', whyCut(undefined), by);
      await expect.poll(() => s.started.length, { timeout: LANDED_MS }).toBe(1);
      const fix = s.started[0] ?? '';
      markCutOff(s.store, fix);
      await fixLands(s, fix, []);
      expect([taskIn(s.store, fix)?.origin?.facts?.phone === true, onOrigin(s) === head]).toEqual([held, held]);
      expect(s.said.some((line) => line.includes(`fix #${fix} did not push — a phone that was cut off started it`))).toBe(held);
    } finally { await closeWatch(c.watch, s); }
  });

  it('files no repair on an answer that comes after its PR stopped', async () => {
    const c = await carded('fix');
    try {
      expect(c.s.store.keepPr(c.s.id, { state: 'stopped', fromStates: ['open'] }).ok).toBe(true);
      c.answer('fix');
      await expect.poll(() => c.s.said.at(-1), { timeout: LANDED_MS }).toContain('no repair was filed');
      await c.watch.stop();
      expect([prState(c.s), requiredPr(c.s).fixing, c.s.started.length]).toEqual(['stopped', '', 0]);
    } finally { await closeWatch(c.watch, c.s); }
  });

  it.each(['MERGED', 'CLOSED', 'moved', 'stopped'] as const)('comes down when its PR is %s meanwhile', async (change) => {
    const c = await carded('merge');
    try {
      if (change === 'moved') {
        commitMore(c.s.path);
        git(c.s.path, ['push', '-q', 'origin', `HEAD:refs/heads/${requiredPr(c.s).branch}`]);
      } else if (change === 'stopped') expect(c.s.store.keepPr(c.s.id, { state: 'stopped', fromStates: ['open'] }).ok).toBe(true);
      else c.s.h.state = change;
      await c.watch.tick();
      expect(c.up()).toEqual([]);
      await watchTicks(c.watch, 2);
      expect(prState(c.s)).toBe(change === 'moved' ? 'open' : change.toLowerCase());
      expect(c.up()).toEqual([]);
      expect(mergeCommands(c.s)).toEqual([]);
    } finally { await closeWatch(c.watch, c.s); }
  });

  /** A finished repair whose landing waits on a card. Only its last lesson may become one: the first names Briefy's own
   *  check, and the second installs, which a check that runs with no network cannot. */
  const repairCard = async () => {
    const s = await redOnce({ auto: false, answer: 'fix' });
    const id = s.started[0] ?? '';
    await s.watch.stop();
    fixReady(s, id, ['check lint (merged with main): npm run lint', 'check lint: npm ci && npm run lint', 'check lint: `npm run lint`']);
    s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
    return { s, id, c: await unanswered(s) };
  };

  it('a repair’s lesson card names CI’s own check, never one of Briefy’s or one that installs, and holds up no other PR and no stop', async () => {
    const { s, c } = await repairCard();
    let watch = c.watch;
    try {
      readBeside(c, 'CI\'s lint was missing from the local gate. Run `npm run lint` before every PR?');
      await watch.stop();
      expect(c.up()).toEqual([]);
      watch = await restartWatch(watch, c.deps);
      expect(kept(s)).toMatchObject({ state: 'open', fixing: '' });
      expect(c.up()).toHaveLength(0);
    } finally { await closeWatch(watch, s); }
  });
});

describe('a stopped PR', () => {
  const stoppedPr = async (): Promise<Stood> => {
    const s = await stand();
    expect(s.store.keepPr(s.id, { state: 'stopped', fromStates: ['open'] }).ok).toBe(true);
    return s;
  };

  it('is left to its owner, read now and then for what they make of it', async () => {
    const s = await stoppedPr();
    const later = Date.now() + LATER_MS, clock = vi.spyOn(Date, 'now');
    const lines = s.said.length, reads = (): number => s.h.calls.length;
    const before = reads();
    try {
      await s.watch.tick();
      const first = reads() - before;
      await watchTicks(s.watch, 3);
      expect(reads() - before).toBe(first);
      clock.mockImplementation(() => later);
      await s.watch.tick();
      expect(first).toBeGreaterThan(0);
      expect(reads() - before).toBe(first * 2);
      expect([prState(s), s.said.length, s.started.length, mergeCommands(s).length]).toEqual(['stopped', lines, 0, 0]);
    } finally { clock.mockRestore(); closeStand(s); }
  });

  it.each([{ state: 'MERGED', moved: false }, { state: 'MERGED', moved: true }, { state: 'CLOSED', moved: false }] as const)('is recorded $state once its owner does that on GitHub (their own commit on it: $moved)', async ({ state, moved }) => {
    const s = await stoppedPr();
    try {
      if (moved) {
        commitMore(s.path);
        git(s.path, ['push', '-q', 'origin', `HEAD:refs/heads/${requiredPr(s).branch}`]);
      }
      s.h.state = state;
      await s.watch.tick();
      expect(prState(s)).toBe(state.toLowerCase());
      expect(s.store.task(s.id)).toMatchObject({ value: { state: state === 'MERGED' && !moved ? 'merged' : 'done' } });
      expect(mergeCommands(s)).toEqual([]);
    } finally { closeStand(s); }
  });

  it('is never recorded merged from another repository’s PR of the same number', async () => {
    const s = await stoppedPr();
    try {
      expect(s.store.keepPr(s.id, { url: 'https://github.com/o/before-the-move/pull/12' }).ok).toBe(true);
      expect(await mergedOnGitHub(s)).toBe('stopped');
    } finally { closeStand(s); }
  });
});

/** Drain real evidence-backed landings, including the asynchronous child scan and the base follow-up. */
const drainMergedSource = async (source: 'goal tasks' | 'base notice'): Promise<void> => {
  const s = await stand();
  const id = source === 'goal tasks' ? await goalPr(s) : s.id;
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
  const actual = goalTasks.goalTasksMerged;
  const tasks = vi.spyOn(goalTasks, 'goalTasksMerged').mockImplementation(async (...args) => {
    entered.resolve(undefined); await release.promise; return actual(...args);
  });
  const sync = vi.spyOn(baseSync, 'syncBase').mockImplementation(async () => {
    if (source === 'base notice') { entered.resolve(undefined); await release.promise; }
    return 'base synchronization finished';
  });
  s.h.state = 'MERGED';
  const closing = vi.spyOn(s.store, 'close');
  let pass = Promise.resolve();
  try {
    pass = s.watch.tick();
    await entered.promise;
    let stopped = false;
    const drain = s.watch.stop().then(() => { stopped = true; });
    expect(s.watch.drain()).toBe(s.watch.stop());
    await settled();
    expect([stopped, closing.mock.calls.length]).toEqual([false, 0]);
    release.resolve(undefined);
    await Promise.all([pass, drain]);
    expect(s.store.prOf(id)).toMatchObject({ value: { state: 'merged' } });
    if (source === 'goal tasks') expect(s.store.task(s.id)).toMatchObject({ value: { state: 'merged' } });
    expect([tasks.mock.calls.length, sync.mock.calls.length, stopped]).toEqual([Number(source === 'goal tasks'), 1, true]);
    const calls = s.h.calls.length;
    await s.watch.tick();
    expect(s.h.calls).toHaveLength(calls);
    s.store.close();
    expect(closing).toHaveBeenCalledTimes(1);
  } finally { release.resolve(undefined); await pass; await s.watch.stop(); tasks.mockRestore(); sync.mockRestore(); if (closing.mock.calls.length === 0) s.store.close(); }
};

describe('the captured GitHub merge boundary', () => {
  it('refuses a changed request after the user approves the earlier request', async () => {
    const s = await stand({ auto: false });
    const answer = vi.spyOn(s.deps.asker, 'ask').mockImplementation(() => {
      expect(s.store.updateTask(s.id, { brief: 'a different request' }).ok).toBe(true);
      return Promise.resolve('merge');
    });
    try {
      await s.watch.tick();
      expect(mergeCommands(s)).toHaveLength(0);
      expectTaskDone(s);
      expect(mergeSent(s)).toBe(false);
    } finally { answer.mockRestore(); await closeWatch(s.watch, s); }
  });

  it('asks once about a merge its checks had no packages for, and once more after the install’s retry time, a restart or a moved base', async () => {
    const s = await stand({ auto: false, answer: 'merge' });
    const gate = vi.spyOn(prGate, 'gateMerge').mockResolvedValue([{ name: 'test (merged with main)', state: 'pending', url: '', tail: 'no packages here' }]);
    const real = Date.now.bind(Date), clock = vi.spyOn(Date, 'now'), counts = (): readonly number[] => [gate.mock.calls.length, s.cards.length];
    let fresh: PrWatch | undefined;
    try {
      await watchTicks(s.watch, 3);
      expect([gate.mock.calls.length, s.cards.length, prState(s), s.started, mergeCommands(s)]).toEqual([1, 1, 'waiting', [], []]);
      expect(s.said.filter((line) => line.includes('waits — test (merged with main): no packages here. Install the project\'s packages in your main checkout'))).toHaveLength(1);
      clock.mockImplementation(() => real() + 11 * 60_000);
      await watchTicks(s.watch, 3);
      expect(counts()).toEqual([2, 2]);
      await s.watch.stop();
      fresh = createPrWatch(s.deps);
      await watchTicks(fresh, 3);
      expect(counts()).toEqual([3, 3]);
      gate.mockResolvedValue([{ name: 'test (merged with main)', state: 'pass', url: '', tail: 'on the task’s packages' }]);
      git(s.repo, ['commit', '-q', '--allow-empty', '-m', 'the base moves']);
      git(s.repo, ['push', '-q', 'origin', 'main']);
      await watchTicks(fresh, 2);
      expect([gate.mock.calls.length, prState(s), s.said.some((line) => line.includes('on the task’s packages'))]).toEqual([4, 'merged', true]);
    } finally { clock.mockRestore(); gate.mockRestore(); await fresh?.stop(); await closeWatch(s.watch, s); }
  });

  it('sends nothing where the work was stopped while the merged-tree checks ran', async () => {
    const s = await stand();
    const gate = vi.spyOn(prGate, 'gateMerge').mockImplementationOnce(() => {
      expect(s.store.updateTask(s.id, { stopRevision: 1, stopReason: 'stop now' }).ok).toBe(true);
      return Promise.resolve([]);
    });
    try { await expectNoMergeDispatch(s); } finally { gate.mockRestore(); await closeWatch(s.watch, s); }
  });

  it('sends nothing where its mark could not be kept', async () => {
    const s = await stand();
    const keep = s.store.keepPr.bind(s.store);
    const refuse = vi.spyOn(s.store, 'keepPr').mockImplementation((id, patch) => patch.seen?.some((mark) => mark.includes(':merge-sent:')) === true ? err(new Error('write failed')) : keep(id, patch));
    try {
      await expectNoMergeDispatch(s);
      expectTaskDone(s);
    } finally { refuse.mockRestore(); await closeWatch(s.watch, s); }
  });

  it('keeps a merged readback unrecorded when local work confirmation fails', async () => {
    const s = await stand();
    const write = s.store.writeRowEvent.bind(s.store);
    const refuse = vi.spyOn(s.store, 'writeRowEvent').mockImplementation((row, event, publish) =>
      event.type === 'task.merged' ? err(new Error('local confirmation failed')) : write(row, event, publish));
    try {
      await tickPendingMerge(s);
      expect(s.store.events(s.id, 20, ['task.merged'])).toEqual({ ok: true, value: [] });
      expect(mergeCommands(s)).toHaveLength(1);
      refuse.mockRestore();
      await s.watch.tick();
      expect(prState(s)).toBe('merged');
      expect(mergeCommands(s)).toHaveLength(1);
    } finally { refuse.mockRestore(); await closeWatch(s.watch, s); }
  });
});

const drainSpecialSource = async (source: string): Promise<boolean> => {
  if (source !== 'goal tasks' && source !== 'base notice') return false;
  await drainMergedSource(source);
  return true;
};

describe('goal merge confirmation', () => {
  it('keeps the child, goal and PR unchanged when the merged goal cannot be committed', async () => {
    const s = await stand();
    const id = await goalPr(s);
    const write = s.store.writeRowEvent.bind(s.store);
    const refused = vi.spyOn(s.store, 'writeRowEvent').mockImplementation((row, event, publish) =>
      event.type === 'goal.merged' ? err(new Error('goal confirmation failed')) : write(row, event, publish));
    try {
      s.h.state = 'MERGED';
      await s.watch.tick();
      expect(s.store.prOf(id)).toMatchObject({ value: { state: 'open' } });
      expect(s.store.goal(id)).toMatchObject({ value: { state: 'done' } });
      expectTaskDone(s);
      expect(s.store.recent(['goal.merged'], 10, s.repo)).toEqual({ ok: true, value: [] });
      refused.mockRestore();
      await s.watch.tick();
      expect(s.store.prOf(id)).toMatchObject({ value: { state: 'merged' } });
      expect(s.store.goal(id)).toMatchObject({ value: { state: 'merged' } });
      expect(s.store.task(s.id)).toMatchObject({ value: { state: 'merged' } });
    } finally { refused.mockRestore(); await closeWatch(s.watch, s); }
  });
});

const externalPrReply = (pr: PrRow): string => {
  const repo = new URL(pr.url).pathname.split('/').slice(1, 3).join('/');
  return JSON.stringify({ number: pr.number, html_url: pr.url, body: '', state: 'closed', merged_at: '2026-11-10T10:00:00Z', merge_commit_sha: pr.pushed, head: { ref: pr.branch, sha: pr.pushed, repo: { full_name: repo } }, base: { ref: pr.base, sha: 'b'.repeat(40), repo: { full_name: repo } } });
};

describe('a merge made outside Briefy', () => {
  it.each([true, false])('is the work’s only where GitHub merged the head Briefy pushed (%s)', async (same) => {
    const store = seedStore([]);
    try {
      expect(store.keepPr('1', { repo: '/r', number: 12, url: 'https://github.com/o/r/pull/12', branch: 'feat/task-1', base: 'main', pushed: 'c'.repeat(40) }).ok).toBe(true);
      const row = store.prOf('1');
      if (!row.ok || row.value === null) throw new Error('no PR row');
      const pr = row.value, head = same ? pr.pushed : 'd'.repeat(40);
      const gh: Gh = () => Promise.resolve(ok(externalPrReply({ ...pr, pushed: head })));
      const finish = vi.fn<Parameters<typeof observeExternalMerge>[3]>(() => Promise.resolve(true));
      await observeExternalMerge({ store, gh, cwd: '/r' }, pr, vi.fn(), finish);
      expect(finish.mock.calls).toEqual([[pr, { work: same, mergedSha: head }]]);
    } finally { store.close(); }
  });

  it('refuses external work confirmation when a concurrent writer already changed the PR to merged', async () => {
    const s = await stand();
    try {
      await s.watch.stop();
      const pr = requiredPr(s);
      expect(s.store.keepPr(s.id, { state: 'merged' }).ok).toBe(true);
      expect(await recordMergedPr(s.deps, pr, { briefy: false })).toBe(false);
      expectTaskDone(s);
      expect(s.store.events(s.id, 10, ['task.merged'])).toEqual({ ok: true, value: [] });
    } finally { await closeWatch(s.watch, s); }
  });
});

describe('delivery authority after awaited checks', () => {
  it.each(['jail off', 'dial changed'] as const)('starts no GitHub merge when %s arrives during the merged-tree gate', async (change) => {
    const dial = { auto: true }, s = await stand(dial);
    const { entered, release, gate } = pausedMergeGate();
    const ticking = s.watch.tick();
    try {
      await entered.promise;
      if (change === 'dial changed') dial.auto = false;
      else vi.stubEnv('BRIEFY_JAIL', 'off');
      release.resolve([]);
      await ticking;
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
      expect(prState(s)).toBe('open');
      expect(s.store.task(s.id)).toMatchObject({ value: { state: 'done' } });
      expect(s.said.some((line) => line.includes(change === 'jail off' ? 'jail is off' : 'delivery authorization changed'))).toBe(true);
    } finally { release.resolve([]); await ticking; gate.mockRestore(); vi.unstubAllEnvs(); await closeWatch(s.watch, s); }
  });

  it('records a remote merge while holding local sync with the jail off', async () => {
    const s = await stand();
    s.h.queued = true;
    try {
      await s.watch.tick();
      const before = git(s.repo, ['rev-parse', 'HEAD']).trim();
      vi.stubEnv('BRIEFY_JAIL', 'off');
      s.h.state = 'MERGED';
      await s.watch.tick();
      expect({ pr: prState(s), task: s.store.task(s.id) }).toMatchObject({ pr: 'merged', task: { ok: true, value: { state: 'merged' } } });
      expect(git(s.repo, ['rev-parse', 'HEAD']).trim()).toBe(before);
      expect(s.said.at(-1)).toContain('local sync held');
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); await closeWatch(s.watch, s); }
  });
});

it('starts no merge if the dial changes as its mark is kept, right before it is sent', async () => {
  const dial = { auto: true }, s = await stand(dial), keep = s.store.keepPr.bind(s.store);
  let changed = false;
  const read = vi.spyOn(s.store, 'keepPr').mockImplementation((id, patch) => {
    if (!changed && patch.seen?.some((mark) => mark.includes(':merge-sent:')) === true) {
      changed = true;
      dial.auto = false;
    }
    return keep(id, patch);
  });
  try {
    await watchTicks(s.watch, 2);
    expect(changed).toBe(true);
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
    expect(prState(s)).toBe('open');
    // Nothing was sent, so no attempt is left to settle: the PR is read again, and the dial still stops it.
    expect(mergeSent(s)).toBe(false);
    await s.watch.tick();
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
  } finally { read.mockRestore(); await closeWatch(s.watch, s); }
});

/** Where the PR's branch stands on origin. */
const onOrigin = (s: Stood): string => git(s.repo, ['ls-remote', 'origin', `refs/heads/${kept(s)?.branch ?? ''}`]).split('\t')[0] ?? '';

describe('an open pull request of work a cut-off phone started', () => {
  const HELD = 'a phone that was cut off started it: merge its pull request #';

  it('is not merged unasked, and says where the user merges it', async () => {
    const s = await stand();
    markCutOff(s.store, s.id);
    expect(await mergeOnGreen(s)).toEqual([]);
    expect(s.said.at(-1)).toContain(HELD);
    noMerge(s);
  });

  it.each([
    ['turns red, is left for the user', { checks: [{ name: 'test', state: 'fail', url: '' }] }, true],
    ['gets a comment, is left for the user', { said: [{ key: 'comment:55', body: 'name the flag', author: 'ana', bot: false, trusted: true, thread: '', path: '' }] }, true],
    ['turns red, is repaired where no phone was cut off', { checks: [{ name: 'test', state: 'fail', url: '' }] }, false],
  ] satisfies readonly (readonly [string, Partial<Stand['h']>, boolean])[])('that %s on full-auto', async (_what, seen, cut) => {
    const s = await stand();
    if (cut) markCutOff(s.store, s.id);
    Object.assign(s.h, seen);
    await s.watch.tick();
    await s.watch.tick();
    expect([s.started.length, s.said.filter((line) => line.includes('left for you')).length, s.cards]).toEqual(cut ? [0, 1, []] : [1, 0, []]);
    await s.watch.stop();
  });

  it.each(['before', 'as its commits are read'] as const)('is not pushed to by a repair: cut off %s', async (when) => {
    const s = await redOnce(), fix = s.started[0] ?? '', head = requiredPr(s).pushed;
    fixReady(s, fix, []);
    if (when === 'before') markCutOff(s.store, s.id);
    else cutOffAsPushReads(s.store, () => s.id);
    await s.watch.tick();
    expect(s.said.some((line) => line.includes(`fix #${fix} did not push — ${HELD}`))).toBe(true);
    expect([onOrigin(s), requiredPr(s).state]).toEqual([head, 'stopped']);
    await s.watch.stop();
  });
});

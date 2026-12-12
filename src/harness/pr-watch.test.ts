// Row 1, steps 4–8, end to end on a real repo with a bare `origin` and a `gh` that answers like GitHub: red CI is
// fixed, the fix pushed and learnt from, green merges on full-auto, and the stops hold — the repo's protection,
// the owner's own rule, and the same failure twice.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { publicationGh } from './pr-publication-fixture.js';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBus, type EventBus } from '../core/events.js';
import { createAsker } from './ask.js';
import { err, ok, type Result } from '../core/result.js';
import { createCurator } from '../memory/curator.js';
import { answering, bareOrigin, commitMore, git, prLines, readyTask, type Ready } from './task-fixture.js';
import { observeExternalMerge } from './pr-merge.js';
import { recordMergedPr } from './pr-merge-landed.js';
import { createPrWatch, type PrWatch, type PrWatchDeps } from './pr-watch.js';
import * as prGate from './pr-gate.js';
import { planPublication, readPublication, savePublication } from './pr-publication.js';
import { prTask } from './pr-open.js';
import type { Gh } from './gh.js';
import { OWN_MARK, readFailure, readFailures, type PrCheck, type PrSaid } from './pr-read.js';
import { sweptOnto } from './landed.js';
import { keepFilmer } from './pr-video.js';
import type { PrRow, Store, TaskRow } from '../memory/store.js';
import { seedStore } from '../memory/fixture.js';
import { shownPrs } from '../memory/store-prs.js';
import { prsResult } from '../core/rpc.js';
import { boardOf } from '../ui/screens/board-model.js';
import { frameInput } from '../evals/frame-fixture.js';
import { BRIEFY_COAUTHOR, coauthorLine, taskTrace } from '../workers/coauthor.js';
import { parseBriefLine } from '../core/intent.js';
import { REVIEW } from '../core/budgets.js';
import { incidentsOf, markOf } from './root-cause.js';
import { fileHeal } from './main-watch.js';
import { fileFix } from './pr-fix.js';
import * as prFix from './pr-fix.js';
import * as goalTasks from './goal-tasks.js';
import * as baseSync from './base-sync.js';
import { settled } from './fixture.js';
import * as logging from '../core/log.js';
import * as results from './results.js';
import { approvedGoalDone, recordExistingGoalParts } from './accepted-goal-fixture.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';

const LANDED_MS = 10_000;
const POLL_MS = 20;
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
      const saved = goal.finish?.();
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

  it.each([
    { sharedIncident: true, independent: false, starts: 0, mainNotices: 1, after: ['is done with no pull request — still waiting for main to be repaired'] },
    { sharedIncident: true, independent: true, starts: 1, mainNotices: 1, after: [] },
    { sharedIncident: false, independent: false, starts: 1, mainNotices: 0, after: [] },
  ])('respects main’s incident boundary on the PR ($sharedIncident, extra cause: $independent)', async ({ sharedIncident, independent, starts, mainNotices, after }) => {
    const store = seedStore([]);
    const card = answering('fix');
    const started = vi.fn();
    const repo = '/r';
    const head = 'a'.repeat(40);
    const shared = 'Error: shared setup crashed\n ❯ setup src/setup.ts:8:1';
    const headers = 'FAIL src/a.test.ts\nFAIL src/b.test.ts';
    const main = `${sharedIncident ? headers : 'FAIL src/a.test.ts'}\n${shared}`;
    const own = 'FAIL src/c.test.ts\nAssertionError: independent change lost the notice\n ❯ src/c.test.ts:12:1';
    const repairs = fileHeal({ store, bus: card.bus, cwd: repo, start: () => undefined }, {
      branch: 'main', sha: 'b'.repeat(40), subject: 'setup', red: [{ name: 'test', evidence: main, alone: { files: ['src/a.test.ts'], run: 'bun test' } }],
    });
    const heal = repairs?.get('src/a.test.ts');
    if (heal === undefined) throw new Error('main repair missing');
    store.ensureTask('84', 'Ship the change', 'implement');
    store.keepPr('84', { repo, number: 12, url: 'https://example.test/pull/12', branch: 'change', base: 'main', pushed: head });
    const checks = [{ name: 'test', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/7/job/1', __typename: 'CheckRun' }];
    const gh = vi.fn<Gh>((_cwd, args) => Promise.resolve(ok(args[0] === 'api' && args.includes('graphql')
      ? JSON.stringify({ data: { repository: { pullRequest: {
        state: 'OPEN', headRefOid: head, mergeStateStatus: 'CLEAN',
        commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
      } } } })
      : `${sharedIncident ? headers : 'FAIL src/b.test.ts'}\n${shared}${independent ? `\n${own}` : ''}`)));
    const lines = prLines(card.bus);
    const notices = (): readonly string[] => lines.filter((line) => line.includes(`main repair #${heal}`));
    const deps: PrWatchDeps = { store, bus: card.bus, asker: card.asker, curator: createCurator(store, card.bus, repo), cwd: repo, repo, gh, start: started, auto: () => true, everyMs: 3_600_000 };
    let watch = createPrWatch(deps);
    try {
      await watch.tick();
      expect(started).toHaveBeenCalledTimes(starts);
      expect(notices()).toHaveLength(mainNotices);
      expect(store.task(heal)).toMatchObject({ ok: true, value: { reviewOf: null } });
      expect(store.prOf('84')).toMatchObject({ ok: true, value: { state: 'open', facts: { checks: [{ state: 'fail' }] } } });
      if (independent) {
        const id: unknown = started.mock.calls[0]?.[0];
        if (typeof id !== 'string') throw new Error('missing independent repair');
        const task = store.task(id);
        if (!task.ok || task.value === null) throw new Error('missing independent task');
        expect(task.value.brief).toContain('independent change lost the notice');
        expect(task.value.brief).not.toContain('shared setup crashed');
      } else if (sharedIncident) {
        // The old PR run stays a base failure after its main repair finishes and the daemon restarts.
        expect(fakeDone(store, heal).ok).toBe(true);
      }
      void watch.stop();
      watch = createPrWatch(deps);
      await watch.tick();
      // …and a repair done with no pull request is said once, the wait unmoved.
      expect([started.mock.calls.length, notices().slice(mainNotices)]).toEqual([starts, after.map((off) => `PR #12: test: main repair #${heal} ${off} · https://example.test/pull/12`)]);
    } finally {
      void watch.stop();
      store.close();
    }
  });

  it('refuses unusable failure-log inputs before calling the CLI', async () => {
    const gh = vi.fn<Gh>(() => Promise.resolve(ok('')));
    const check: PrCheck = { name: 'setup', state: 'fail', url: 'https://github.com/o/r/actions/runs/0/job/1' };
    expect(await readFailure(gh, ' ', check)).toEqual(err('reading a failed check needs a repo'));
    expect(await readFailure(gh, '/r', check)).toEqual(ok({ tail: '', infrastructure: false, run: '' }));
    expect(gh).not.toHaveBeenCalled();
  });

  it.each([
    { step: 'actions/checkout@v4', output: '##[error]HTTP response: 504', infrastructure: true },
    { step: 'npm run typecheck\nshell: /usr/bin/bash -e {0}', output: '##[error]src/a.ts: error TS2322', infrastructure: false },
  ])('retries unreadable job logs before caching evidence for $step', async ({ step, output, infrastructure }) => {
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
      state: infrastructure ? 'pending' : 'fail', failure: { tail: output, infrastructure, run: '7' },
    });
    expect(recovered.runs).toEqual(infrastructure ? [{ id: '7', pending: true }] : []);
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

const sharedRepair = (s: Ready, id: string, state: PrRow['state']): void => {
  s.store.keepPr(s.id, { state, seen: [...requiredPr(s).seen, `root:${id}`] });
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
  await captureGoalPublication(s, goal.value);
  return goal.value;
};

const pendingRepair = (s: Stand, id: string, kind = 'ordinary'): void => {
  if (kind === 'shared') sharedRepair(s, id, 'open');
  fixReady(s, id, []);
  s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
};

/** Every such git command fails in these words; every other one runs. `ran`: how many were tried. */
const failingGit = (verb: string, words: string) => {
  const run = results.git;
  let tried = 0;
  const spy = vi.spyOn(results, 'git').mockImplementation((cwd, args) => {
    if (args[0] !== verb) return run(cwd, args);
    tried += 1;
    return Promise.resolve(err(words));
  });
  return { spy, ran: () => tried };
};
const BAD_GATEWAY = 'The requested URL returned error: 502';
/** How often a push is sent while its remote answers a fetch and drops the push. */
const PUSH_ATTEMPTS = 20;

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

const stand = async (o: { readonly auto?: boolean; readonly rule?: string; readonly answer?: string; readonly workflows?: boolean; readonly publishing?: PrWatchDeps['publishing']; readonly beforePr?: (r: Ready) => void } = {}): Promise<Stand & { readonly cards: readonly { readonly text: string }[] }> => {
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
  if (o.rule !== undefined) r.store.insertMemory({ kind: 'rule', text: o.rule, source: 'test' });
  expect((await prTask({ store: r.store, bus, gh }, r.repo, r.id)).ok).toBe(true);
  const started: string[] = [];
  const deps: PrWatchDeps = { store: r.store, bus, asker: card.asker, curator: createCurator(r.store, bus, r.repo), cwd: r.repo, repo: r.repo, auto: () => o.auto ?? true, start: (id) => { started.push(id); }, gh, everyMs: 3_600_000, ...(o.publishing === undefined ? {} : { publishing: o.publishing }) };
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

/** A trusted reviewer comment with its repair filed, using the same PR fixture as red CI. */
const commentedOnce = async (body: string): Promise<Stood> => {
  const s = await stand();
  s.h.said = [{ key: 'comment:55', body, author: 'ana', bot: false, trusted: true, thread: '', path: '' }];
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
const tickPendingMerge = async (s: Stand) => {
  await watchTicks(s.watch, 2);
  expectMergePending(s);
  return readPublication(s.store, s.repo, s.id);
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

const repairTask = (s: Stand, index: number): TaskRow => {
  const id = s.started[index];
  if (id === undefined) throw new Error(`no repair at ${String(index)}`);
  const found = s.store.task(id);
  if (!found.ok || found.value === null) throw new Error(`missing repair task ${id}`);
  return found.value;
};

const JOB_LOG = 'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs';
const redCase = (file: string): string => `FAIL src/${file}.test.ts\nAssertionError: ${file} lost its notice\n ❯ src/${file}.test.ts:12:1`;

/** Main is red on that case and a repair of it is open; the PR's own run is red on it too. */
const redOnMain = (s: Stand, file: string): string => {
  const evidence = redCase(file);
  const sha = git(s.repo, ['rev-parse', 'origin/main']).trim();
  const heal = fileHeal({ store: s.store, bus: s.bus, cwd: s.repo, start: () => undefined }, {
    branch: 'main', sha, subject: 'setup', red: [{ name: 'test', evidence, alone: { files: [`src/${file}.test.ts`], run: 'bun test' } }],
  })?.get(`src/${file}.test.ts`);
  if (heal === undefined) throw new Error('main repair missing');
  s.h.checks = [{ name: 'test', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' }];
  s.h.logs[JOB_LOG] = ok(evidence);
  return heal;
};

/** A PR told to wait for main's repair of the one case its run is red on. */
const waitingOnMain = async (o: Parameters<typeof stand>[0] = {}): Promise<{ readonly s: Stood; readonly heal: string }> => {
  const s = await stand(o);
  const heal = redOnMain(s, 'a');
  await s.watch.tick();
  expect([s.started, s.said.filter((line) => line.includes(`waiting on main repair #${heal}`)).length]).toEqual([[], 1]);
  return { s, heal };
};

/** Somebody's commit on GitHub's main. */
const mainMoves = (s: Stand): void => {
  git(s.repo, ['commit', '-q', '--allow-empty', '-m', 'main moves']);
  git(s.repo, ['push', '-q', 'origin', 'main']);
};

/** Another PR of the same head, told to wait as the first was. */
const secondPr = async (s: Stand): Promise<void> => {
  s.store.ensureTask('90', 'Another change', 'implement');
  s.store.keepPr('90', { ...requiredPr(s), number: 13 });
  await s.watch.tick();
  expect(s.started).toEqual([]);
};

/** Main's repair's own PR merged on GitHub: into `base`, as `sha` or as the newest commit of main. */
const healMerges = async (s: Stand, heal: string, o: { readonly base?: string; readonly sha?: string } = {}): Promise<void> => {
  mainMoves(s);
  expect(fakeDone(s.store, heal).ok).toBe(true);
  s.store.keepPr(heal, { repo: s.repo, branch: 'heal', base: o.base ?? 'main' });
  const pr = s.store.prOf(heal);
  if (!pr.ok || pr.value === null) throw new Error('missing repair PR');
  expect(await recordMergedPr(s.deps, pr.value, { briefy: false, work: false, mergedSha: o.sha ?? git(s.repo, ['rev-parse', 'main']).trim() })).toBe(true);
};

/** Two completed repair rounds, with readable commit evidence, without running another worker. */
const exhaustedPr = (s: Stand, pr: PrRow, workId = pr.workId): PrRow => {
  const seen = Array.from({ length: REVIEW.fixRounds }, () => {
    const repair = s.store.addTask('Completed CI repair', 'implement');
    if (!repair.ok) throw repair.error;
    expect(fakeDone(s.store, repair.value, { reviewOf: workId, repo: s.repo }).ok).toBe(true);
    return `fix:${repair.value}:${pr.pushed}:${pr.pushed}`;
  });
  s.store.keepPr(workId, { ...pr, state: 'open', fixing: '', seen, tries: Object.fromEntries(s.h.checks.map((c) => [`ci:${c.name}`, REVIEW.fixRounds])) });
  const found = s.store.prOf(workId);
  if (!found.ok || found.value === null) throw new Error('missing exhausted PR');
  return found.value;
};

/** The same setup failure can be printed under different red test files. */
const sharedCase = (s: Stand): { readonly pr: PrRow; readonly evidence: string; readonly signature: string } => {
  const pr = kept(s);
  if (pr === null) throw new Error('missing PR');
  const evidence = 'FAIL src/a.test.ts\nError: shared setup crashed\n ❯ setup src/setup.ts:8:1';
  const incident = incidentsOf(evidence)[0];
  if (incident === undefined) throw new Error('missing incident');
  return { pr, evidence, signature: incident.signature };
};

const failedChecks = (s: Stand, evidence: string): readonly PrCheck[] => {
  const checks: readonly PrCheck[] = [{ name: 'test', state: 'fail', url: 'job-url', tail: evidence }];
  s.h.checks = [...checks];
  return checks;
};

/** A repair on a different owner's branch: its base includes code neither target PR asked for. */
const sharedHome = (s: Stand, pr: PrRow, kind: string, signature: string): { readonly id: string; readonly owner: string; readonly base: string; readonly finish: () => void } => {
  const owner = s.store.addTask('Original repair owner', 'implement');
  if (!owner.ok) throw owner.error;
  const source = mkdtempSync(join(tmpdir(), 'briefy-shared-repair-'));
  git(s.repo, ['worktree', 'add', '-q', '-b', 'shared-source', source, pr.pushed]);
  writeFileSync(join(source, 'SOURCE.md'), 'another change\n');
  git(source, ['add', 'SOURCE.md']);
  git(source, ['commit', '-q', '-m', 'An unrelated source change']);
  const base = git(source, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(source, 'ROOT.md'), 'setup repaired\n');
  git(source, ['add', 'ROOT.md']);
  git(source, ['commit', '-q', '-m', 'Repair the shared setup']);
  const brief = `Repair (${markOf(signature)}) the shared setup`;
  const task = kind !== 'goal';
  const home = task ? s.store.addTask(brief, 'implement') : s.store.addGoal(brief);
  if (!home.ok) throw home.error;
  if (task) s.store.updateTask(home.value, { state: 'running', branch: 'shared-source', base: kind === 'legacy task' ? null : base, reviewOf: kind.startsWith('unowned task') ? null : owner.value, repo: kind === 'unowned task without repo' ? null : s.repo });
  else s.store.updateGoal(home.value, { state: 'running', branch: 'shared-source', base, repo: s.repo });
  return { id: home.value, owner: owner.value, base, finish: () => {
    if (task) { expect(fakeDone(s.store, home.value).ok).toBe(true); return; }
    // A goal filed with no work of its own has no accepted parts: it is approved through the real door, then finished.
    approvedGoalDone({ store: s.store, bus: createBus() }, home.value, '');
  } };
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

const reopenWatch = (s: Stand): PrWatch => {
  void s.watch.stop();
  s.store.keepPr(s.id, { state: 'open', fixing: '' });
  return createPrWatch(s.deps);
};

const rootTakesOver = async (s: Stand, green: () => void): Promise<void> => {
  expect(prState(s)).toBe('stopped');
  const roots = s.started.map((_, index) => repairTask(s, index)).filter((t) => t.brief.includes('root-cause:'));
  expect(roots).toHaveLength(1);
  const root = roots[0];
  if (root === undefined) throw new Error('no root-cause task');
  expect(root.brief).toContain('of a failure that repeated on 2 tasks');
  expect(root.brief).toContain(`AssertionError: repair ${String(REVIEW.fixRounds)} still loses the queued notice`);
  expect(s.said.at(-1)).toContain(`root-cause task #${root.id}`);
  expect(s.h.calls.some((c) => c[1] === 'comment' && c.some((arg) => arg.includes(`root-cause task #${root.id}`)))).toBe(true);
  expect(s.said.some((line) => line.includes('it is yours'))).toBe(false);
  // Even a restart and an externally reopened row must reuse the persisted root-cause mark.
  const restarted = reopenWatch(s);
  try {
    await restarted.tick();
    await restarted.tick();
    expect(s.started).toHaveLength(REVIEW.fixRounds + 1);
    expect(prState(s)).toBe('stopped');
    expect(kept(s)?.fixing).toBe(root.id);
    await fixLands(s, root.id, []);
    expect(prState(s)).toBe('open');
    green();
    await restarted.tick();
    expect(prState(s)).toBe('open');
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
    expect(fakeDone(s.store, s.id).ok).toBe(true);
    await restarted.tick();
    expect(prState(s)).toBe('merged');
    expect(requiredPr(s).seen).toContain(`merged-as:${requiredPr(s).pushed}`);
  } finally {
    void restarted.stop();
  }
};

describe('a PR told to wait for main’s repair', () => {
  it('brings the repaired main in with one fix, over ticks and a restart, for each PR that waited', async () => {
    const { s, heal } = await waitingOnMain();
    await secondPr(s);
    await healMerges(s, heal);
    let watch = s.watch;
    try {
      await watchTicks(watch, 2);
      expect(s.started).toHaveLength(2);
      expect([0, 1].map((i) => repairTask(s, i).reviewOf).sort()).toEqual([s.id, '90'].sort());
      const brief = parseBriefLine(repairTask(s, 0).brief).task;
      expect(brief).toContain(`main repair #${heal} merged`);
      expect(brief).toContain('Merge origin/main into your checkout');
      expect(s.said).toContainEqual(expect.stringContaining(`test failed (main repair #${heal} merged) — fixing it in #`));
      watch = await restartWatch(watch, s.deps);
      expect(s.started).toHaveLength(2);
    } finally {
      await closeWatch(watch, s);
    }
  });

  it('keeps waiting, said once, on a repair done with no pull request, with one open, and with one closed', async () => {
    const { s, heal } = await waitingOnMain();
    try {
      expect(fakeDone(s.store, heal).ok).toBe(true);
      mainMoves(s);
      await watchTicks(s.watch, 2);
      s.store.keepPr(heal, { repo: s.repo, branch: 'heal', base: 'main', state: 'open' });
      await s.watch.tick();
      s.store.keepPr(heal, { state: 'closed', fromStates: ['open'] });
      await watchTicks(s.watch, 2);
      expect(s.started).toEqual([]);
      const told = s.said.filter((line) => line.includes('still waiting for main'));
      expect(told).toHaveLength(2);
      expect(told[0]).toContain(`main repair #${heal} is done with no pull request`);
      expect(told[1]).toContain(`main repair #${heal} had its pull request closed`);
    } finally {
      closeStand(s);
    }
  });

  it.each(['failed', 'dropped'] as const)('starts nothing for two waiting PRs when the repair is %s and main moves for another reason', async (state) => {
    const { s, heal } = await waitingOnMain();
    await secondPr(s);
    let watch = s.watch;
    try {
      s.store.updateTask(heal, { state, fromStates: ['queued'] });
      mainMoves(s);
      git(s.repo, ['fetch', '-q', 'origin']);
      await watchTicks(watch, 2);
      watch = await restartWatch(watch, s.deps);
      expect(s.started).toEqual([]);
      expect(s.said.filter((line) => line.includes(`main repair #${heal} ${state} — still waiting`))).toHaveLength(2);
    } finally {
      await closeWatch(watch, s);
    }
  });

  it.each(['a goal branch', 'a merge the base does not hold'] as const)('starts nothing for a repair merged as %s', async (what) => {
    const { s, heal } = await waitingOnMain();
    try {
      await healMerges(s, heal, what === 'a goal branch' ? { base: 'briefy/g5' } : { sha: requiredPr(s).pushed });
      await watchTicks(s.watch, 2);
      expect(prState(s)).toBe('open');
      expect(s.started).toEqual([]);
    } finally {
      closeStand(s);
    }
  });

  it('starts no fix on a base it could not fetch, and tries again on the next look', async () => {
    const { s, heal } = await waitingOnMain();
    await healMerges(s, heal);
    const fetching = failingGit('fetch', BAD_GATEWAY);
    try {
      await watchTicks(s.watch, 2);
      expect([s.started, fetching.ran()]).toEqual([[], 2]);
      expect(s.said.filter((line) => line.includes('could not fetch main'))).toHaveLength(1);
      fetching.spy.mockRestore();
      await watchTicks(s.watch, 2);
      expect(s.started).toHaveLength(1);
    } finally {
      fetching.spy.mockRestore();
      closeStand(s);
    }
  });

  it('waits again for main’s next cause on the head the fix pushed', async () => {
    const { s, heal } = await waitingOnMain();
    try {
      await healMerges(s, heal);
      await s.watch.tick();
      const next = redOnMain(s, 'b');
      await fixLands(s, s.started[0] ?? '', []);
      await watchTicks(s.watch, 2);
      expect(s.started).toHaveLength(1);
      expect(s.said.filter((line) => line.includes(`waiting on main repair #${next}`))).toHaveLength(1);
      expect(prState(s)).toBe('open');
    } finally {
      closeStand(s);
    }
  });

  it('asks first off full-auto, and takes a no for that head', async () => {
    const { s, heal } = await waitingOnMain({ auto: false, answer: 'leave it' });
    try {
      await healMerges(s, heal);
      await watchTicks(s.watch, 2);
      expect(s.cards.map((card) => card.text)).toEqual([`PR #12: test failed (main repair #${heal} merged) — fix it?`]);
      expect(s.started).toEqual([]);
    } finally {
      closeStand(s);
    }
  });

  it.each(['closed', 'stopped'] as const)('leaves a %s PR alone once main is repaired', async (state) => {
    const { s, heal } = await waitingOnMain();
    try {
      s.store.keepPr(s.id, { state, fromStates: ['open'] });
      await healMerges(s, heal);
      await watchTicks(s.watch, 2);
      expect([s.started, prState(s)]).toEqual([[], state]);
    } finally {
      closeStand(s);
    }
  });
});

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
    await captureGoalPublication(s, id);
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

  it.each(['ordinary', 'shared', 'sibling', 'owner-advanced'])('resumes a pushed %s repair after its receipt fails while retaining its pushed commit', async (kind) => {
    const s = await redOnce();
    let watch = s.watch;
    const repair = repairTask(s, 0);
    const original = requiredPr(s);
    if (kind === 'shared') sharedRepair(s, repair.id, 'stopped');
    let tracked = '';
    if (kind === 'sibling') {
      const task = s.store.addTask('Repair the other finding', 'implement');
      if (!task.ok) throw task.error;
      tracked = task.value;
      s.store.updateTask(tracked, { state: 'running', reviewOf: s.id });
      s.store.keepPr(s.id, { fixing: tracked });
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

  it.each([
    { name: 'deleted thread', read: ok('[{"data":{"node":null}}]') },
    { name: 'GraphQL errors', read: ok('[{"errors":[{"message":"not accessible"}],"data":{"node":{"comments":{"nodes":[]}}}}]') },
    { name: 'malformed readback', read: ok('not JSON') },
    { name: 'read failure', read: err('Resource not accessible') },
    { name: 'post failure', read: ok('[{"data":{"node":{"comments":{"nodes":[]}}}}]') },
  ])('records a pushed repair despite $name and still replies to its other thread', async ({ read }) => {
    const { s, id } = await replyReady();
    s.store.keepPr(s.id, { answering: [{ key: 'thread:gone', thread: 'T-gone' }, { key: 'thread:review', thread: 'T-review' }] });
    const gh: Gh = (cwd, args) => {
      if (args.includes('thread=T-gone')) return Promise.resolve(read);
      if (args.includes('t=T-gone')) return Promise.resolve(err('Thread no longer accepts replies'));
      return s.deps.gh(cwd, args);
    };
    let watch = createPrWatch({ ...s.deps, gh });
    try {
      await watch.tick();
      expectRecordedRepair(s, id);
      expect(requiredPr(s).answering).toEqual([]);
      expect(requiredPr(s).seen.some((mark) => mark.startsWith(`publishing:${id}:`))).toBe(false);
      expect(s.h.replies.map((r) => r.thread)).toEqual(['T-review']);
      expect(s.said.filter((line) => line.includes(`pushed fix #${id}`))).toEqual([expect.stringContaining('replied on 1 comment')]);
      const pushed = git(s.repo, ['ls-remote', 'origin', requiredPr(s).branch]).split('\t')[0];
      expect(requiredPr(s).pushed).toBe(pushed);
      watch = await restartWatch(watch, { ...s.deps, gh });
      expect(s.h.replies).toHaveLength(1);
      expect(s.said.filter((line) => line.includes('could not land'))).toEqual([]);
    } finally { await closeWatch(watch, s); }
  });

  it.each([{ kind: 'ordinary' }, { kind: 'shared' }])('hands a terminal $kind publication failure back once across ticks and recovery', async ({ kind }) => {
    const s = await redOnce();
    const id = s.started[0] ?? '';
    pendingRepair(s, id, kind);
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
      const other = s.store.addTask('Repair another finding', 'implement');
      if (!other.ok) throw other.error;
      tracked = other.value;
      s.store.updateTask(tracked, { state: 'running', reviewOf: s.id });
      sharedRepair(s, id, 'stopped');
      s.store.keepPr(s.id, { fixing: tracked });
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
    try {
      await watch.tick();
      settledPr();
      await watch.tick();
      await watch.stop();
      watch = createPrWatch(deps);
      s.bus.emit({ type: 'task.done', taskId: id, summary: 'repaired', confidence: 1, workerId: 'fake', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: s.id });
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

  it.each(['push', 'dropped push', 'dropped fetch', 'cut fetch', 'readback', 'reply'])('settles an offline %s across recovery without losing a pushed repair', async (stage) => {
    const { s, id } = await replyReady();
    const verb = stage.split(' ').at(-1), waiting = verb === 'push' || verb === 'fetch';
    const words = stage === 'push' ? 'Could not resolve host: github.com' : stage.startsWith('cut') ? 'Recv failure: Connection reset by peer' : BAD_GATEWAY;
    const offline = failingGit(waiting ? verb : '', words).spy;
    let unreachable = true;
    const gh: Gh = (cwd, args) => {
      const selected = stage === 'readback' ? args.includes('--paginate') : args.some((arg) => arg.startsWith('Fixed in'));
      return !waiting && unreachable && selected ? Promise.resolve(err('Could not resolve host: github.com')) : s.deps.gh(cwd, args);
    };
    const deps = { ...s.deps, gh };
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
      if (!waiting) expectRecordedRepair(s, id);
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
    { kind: 'refusal that says nothing', words: "failed to push some refs to 'https://github.com/o/r.git'", spent: 0, sent: 1 },
    { kind: 'refusal that names a ref lock', words: '! [remote rejected] feat/x -> feat/x (cannot lock ref)', spent: 0, sent: 1 },
    { kind: 'dropped connection', words: BAD_GATEWAY, spent: PUSH_ATTEMPTS - 1, sent: 2 },
    { kind: 'network word on a remote that answers', words: 'connect ECONNREFUSED 127.0.0.1:5432', spent: PUSH_ATTEMPTS, sent: 1 },
  ])('stops at a push hook’s $kind, and never sends it without bound', async ({ words, spent, sent }) => {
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

  it.each(['ordinary', 'shared'])('re-plans an unpushed %s reservation after the owner advances the remote', async (kind) => {
    const s = await redOnce();
    const id = s.started[0] ?? '';
    const original = requiredPr(s);
    if (kind === 'shared') sharedRepair(s, id, 'open');
    pendingRepair(s, id);
    const gitRun = results.git;
    const interrupt = vi.spyOn(results, 'git').mockImplementation((cwd, args) => args[0] === 'push'
      ? Promise.reject(new Error('Could not resolve host: github.com (interrupted before pushing the reservation)')) : gitRun(cwd, args));
    let watch = s.watch;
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
    { step: 'oven-sh/setup-bun@v2', output: '##[error]Error: Unexpected HTTP response: 504', shell: false, nextJob: '4' },
    { step: 'actions/checkout@v4', output: '##[error]Service unavailable', shell: false, nextJob: '1' },
    { step: 'curl https://example.test/tool', output: 'Downloading tool\n##[error]HTTP response: 503', shell: true, nextJob: '4' },
    { step: 'npm ci', output: 'Downloading package\n##[error]Request timed out', shell: true, nextJob: '4' },
    { step: 'wget https://example.test/tool', output: 'Downloading tool\n##[error]read ECONNRESET', shell: true, nextJob: '4' },
  ])('waits and bounds failed-job reruns for $step: $output, then fixes repository failures', async ({ step, output, shell, nextJob }) => {
    const s = await stand();
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    let watch = s.watch;
    const logKey = 'api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs';
    s.h.checks = ['gates', 'near', 'other'].map((name, i) => ({
      name, state: name === 'other' ? 'pending' : 'fail', url: `https://github.com/o/r/actions/runs/7/job/${String(i + 1)}`,
    }));
    s.h.logs[logKey] = ok([
      `##[group]Run ${step}`, ...(shell ? ['shell: /usr/bin/bash -e {0}'] : []), '##[endgroup]', output,
    ].join('\n'));
    s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs'] = s.h.logs[logKey];
    const reruns = () => s.h.calls.filter((c) => c[1] === 'rerun');
    const comments = () => s.h.calls.filter((c) => c[0] === 'pr' && c[1] === 'comment');
    const unreadableLogs = async (): Promise<void> => {
      const logs = { ...s.h.logs };
      for (const error of ['HTTP 404: log not available yet', 'HTTP 504: gateway timeout', 'connection reset']) {
        s.h.logs[logKey] = err(error);
        s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/2/logs'] = err(error);
        await watch.tick();
        expect({ fixes: s.started, reruns: reruns(), comments: comments() }).toEqual({ fixes: [], reruns: [], comments: [] });
        expect(kept(s)?.tries).toEqual({});
        expect(kept(s)).toMatchObject({ fixing: '', facts: { checks: [
          { name: 'gates', state: 'fail' }, { name: 'near', state: 'fail' }, { name: 'other', state: 'pending' },
        ] } });
        expect(s.said.at(-1)).toContain(`could not read near failure — ${error}`);
      }
      s.h.logs = logs;
    };
    try {
      await unreadableLogs();
      await watch.tick();
      expect(s.started).toEqual([]);
      expect(reruns()).toEqual([]);
      expect(comments()).toEqual([['pr', 'comment', '12', '--body', expect.stringContaining('waiting on an outside service')]]);
      now += 120_000;
      await watch.tick();
      expect(reruns()).toEqual([]);
      expect(s.h.calls.filter((c) => c[1] === '--allow-escape-sequences')).toHaveLength(8);
      s.h.checks[2] = { name: 'other', state: 'pass', url: 'https://github.com/o/r/actions/runs/7/job/3' };
      void watch.stop();
      watch = createPrWatch(s.deps);
      for (let i = 0; i < 5; i++) {
        now += 120_000;
        await watch.tick();
      }
      expect(reruns()).toEqual(Array.from({ length: 3 }, () => ['run', 'rerun', '7', '--failed']));
      expect(s.started).toEqual([]);
      expect(comments()).toHaveLength(2);
      expect(comments()[1]?.at(-1)).toContain('automatic retries exhausted');
      expect(s.h.calls.filter((c) => c[1] === '--allow-escape-sequences')).toHaveLength(8);
      expect(kept(s)?.tries['ci:gates']).toBeUndefined();
      expect(kept(s)).toMatchObject({ facts: { checks: [{ name: 'gates', state: 'fail' }, { name: 'near', state: 'fail' }, { name: 'other', state: 'pass' }] } });
      // A new job URL invalidates evidence; a pending observation also invalidates a reused URL.
      if (nextJob === '1') {
        s.h.checks[0] = { name: 'gates', state: 'pending', url: 'https://github.com/o/r/actions/runs/7/job/1' };
        await watch.tick();
        expect(s.started).toEqual([]);
      }
      s.h.checks[0] = { name: 'gates', state: 'fail', url: `https://github.com/o/r/actions/runs/7/job/${nextJob}` };
      s.h.logs[`api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/${nextJob}/logs`] = ok('##[group]Run npm run typecheck\nshell: /usr/bin/bash -e {0}\n##[endgroup]\nsrc/a.ts: error TS2322\n##[error]Process completed with exit code 1.');
      await watch.tick();
      expect(s.started).toHaveLength(1);
      const fix = s.store.task(s.started[0] ?? '');
      if (!fix.ok || fix.value === null) throw new Error('no repository fix');
      expect(fix.value.brief).toContain('src/a.ts: error TS2322');
      expect(fix.value.brief).not.toContain('CI check `near` failed');
      expect(s.h.calls.filter((c) => c[1] === '--allow-escape-sequences')).toHaveLength(9);
      expect(kept(s)?.tries['ci:gates']).toBe(1);
    } finally {
      clock.mockRestore();
      void watch.stop();
      s.store.close();
    }
  });

  it.each([0, 2, 3])('bounds unreadable job-log waits with %s outside-service attempts already spent', async (spent) => {
    const s = await stand();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    let watch = s.watch;
    const key = `${kept(s)?.pushed ?? ''}:infra:7`;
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

  it.each(['comment', 'rerun', 'evidence'])('reports an outside-service %s failure without filing a fix', async (operation) => {
    const s = await stand();
    const clock = vi.spyOn(Date, 'now');
    const keepPr = s.store.keepPr.bind(s.store);
    const save = vi.spyOn(s.store, 'keepPr').mockImplementation((id, patch) =>
      operation === 'evidence' && patch.seen?.some((mark) => mark.includes(':failure:')) === true
        ? err(new Error('outside-service request refused')) : keepPr(id, patch));
    const failedCall = operation === 'comment'
      ? `pr comment 12 --body CI run 9 is waiting on an outside service. Briefy waits one minute, then reruns only failed jobs, up to 3 times. ${OWN_MARK}`
      : 'run rerun 9 --failed';
    s.h.logs[failedCall] = err('outside-service request refused');
    s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/5/logs'] = ok('##[group]Run oven-sh/setup-bun@v2\n##[endgroup]\n##[error]Unexpected HTTP response: 504');
    s.h.checks = [{ name: 'install', state: 'fail', url: 'https://github.com/o/r/actions/runs/9/job/5' }];
    try {
      await s.watch.tick();
      const later = Date.now() + 120_000;
      clock.mockReturnValue(later);
      await s.watch.tick();
      expect(s.started).toEqual([]);
      expect(s.said.at(-1)).toContain(operation === 'evidence' ? 'could not keep CI evidence' : operation === 'comment' ? 'could not post outside-service wait' : 'could not rerun failed jobs');
      expect(s.said.at(-1)).toContain('outside-service request refused');
      expect(s.h.calls.filter((c) => c[1] === 'rerun')).toHaveLength(operation === 'rerun' ? 1 : 0);
    } finally {
      save.mockRestore();
      clock.mockRestore();
      void s.watch.stop();
      s.store.close();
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

  // The live demo of 2026-09-26: a fix of the gate's own red check named it as a lesson, `npm ci` and all, and it was
  // declared — every PR after it ran an install in a jail with no network.
  it('learns no check from Briefy’s own gate, and none that installs', async () => {
    const s = await lintRed();
    await fixLands(s, s.started[0] ?? '', ['check lint (merged with main): npm run lint', 'check lint: npm ci && npm run lint']);
    expect(s.said.at(-1)).not.toContain('now runs before every PR');
    void s.watch.stop();
  });

  it('red CI → fix → pushed candidate → green → merged without inventing a gate command', async () => {
    const s = await lintRed();
    const configBefore = readFileSync(join(s.repo, '.briefy.json'), 'utf8');
    expect(s.started).toHaveLength(1);
    expect(s.said.at(-1)).toContain('lint failed — fixing it in #');
    const fixId = s.started[0] ?? '';
    await fixLands(s, fixId, ['check lint: npm run lint']);
    expect(s.said.at(-1)).toContain('pushed fix');
    expect(s.said.at(-1)).not.toContain('now runs before every PR');
    expect(readFileSync(join(s.repo, '.briefy.json'), 'utf8')).toBe(configBefore);
    expect(candidateOf(s, 'check lint: npm run lint')).toMatchObject({ provenance: 'worker', source: `task:${fixId}` });
    expect(await mergeOnGreen(s)).toEqual(['pr', 'merge', '12', '--squash', '--match-head-commit', kept(s)?.pushed, '--repo', 'github.com/o/r']);
    expect(prState(s)).toBe('merged');
    // The fix went out inside the PR, so it is merged with it — it read `done` for good, a row waiting on a merge (2026-11-26).
    expect(s.store.task(fixId)).toMatchObject({ value: { state: 'merged' } });
    void s.watch.stop();
  });

  it.each([
    ['Keep merge attribution', 'Keep merge attribution (#12)'],
    ['Keep merge attribution and the complete original title', 'Keep merge attribution and the complete original title (#12)'],
    ['Keep merge attribution and every agent trailer on planned work', 'Keep merge attribution and every agent trailer (#12)'],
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

  it.each(['GitHub', 'merge gate'])('repairs repeated red %s checks with prior commits and fresh logs, then files one root cause', async (source) => {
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
          expect(s.said.filter((line) => line.includes('could not read test failure — job log unavailable'))).toHaveLength(3);
          expect(kept(s)?.seen.filter((key) => key.includes(':infra:7:after:'))).toHaveLength(1);
          check(round);
        }
        await s.watch.tick();
        if (round < REVIEW.fixRounds) await repairContinues(s, round, commits);
      }
      await rootTakesOver(s, () => {
        gate?.mockResolvedValue([]);
        s.h.checks = [{ name: 'test', state: 'pass', url: '' }];
      });
    } finally {
      gate?.mockRestore();
      closeStand(s);
    }
  });

  it.each(['unreadable commit', 'missing second repair'])('stops and reports a bound escalation with %s', async (failure) => {
    await withRedPr(async (s, pr) => {
      const repair = repairTask(s, 0);
      expect(fakeDone(s.store, repair.id).ok).toBe(true);
      s.store.keepPr(s.id, {
        fixing: '', tries: { 'ci:test': REVIEW.fixRounds },
        seen: [`fix:${repair.id}:${pr.pushed}:${failure === 'unreadable commit' ? '0'.repeat(40) : pr.pushed}`],
      });
      await s.watch.tick();
      expect(prState(s)).toBe('stopped');
      expect(s.said.at(-1)).toContain('stopped at the repair bound — root-cause filing failed');
      expect(s.said.at(-1)).toContain(failure === 'unreadable commit' ? `could not read fix #${repair.id}` : 'root-cause filing needs two distinct repair tasks');
      expect(s.started).toHaveLength(1);
      const notices = s.said.length;
      await s.watch.tick();
      void s.watch.stop();
      const restarted = createPrWatch(s.deps);
      try {
        await restarted.tick();
        expect(s.said).toHaveLength(notices);
        expect(s.started).toHaveLength(1);
        expect(s.said.some((line) => line.includes('it is yours'))).toBe(false);
      } finally {
        void restarted.stop();
      }
    });
  });

  it.each(['marked task', 'quoted task', 'quoted goal'])('attaches existing root-cause work from a %s to the exhausted PR', async (home) => {
    await withRedPr(async (s, pr) => {
      const message = `PR #${String(pr.number)} CI check \`test\` remains red after repair`;
      const brief = home === 'marked task' ? `Find the cause (${markOf(`failed: ${message}`)})` : message;
      const existing = home === 'quoted goal' ? s.store.addGoal(brief) : s.store.addTask(brief, 'implement');
      const second = s.store.addTask('Another completed CI repair', 'implement');
      if (!existing.ok) throw existing.error;
      if (!second.ok) throw second.error;
      const ids = [repairTask(s, 0).id, second.value];
      const seen = ids.map((id) => {
        expect(fakeDone(s.store, id, { reviewOf: s.id }).ok).toBe(true);
        return `fix:${id}:${pr.pushed}:${pr.pushed}`;
      });
      s.store.keepPr(s.id, {
        fixing: '', tries: { 'ci:test': REVIEW.fixRounds }, seen,
      });
      const checkHome = (): void => {
        expect(kept(s)).toMatchObject({ state: 'stopped', fixing: existing.value });
        expect(kept(s)?.seen).toContain(`root:${existing.value}`);
        if (home !== 'quoted goal') expect(s.store.task(existing.value)).toMatchObject({ ok: true, value: { reviewOf: null, repo: null } });
        expect(s.started).toHaveLength(1);
        expect(s.said.at(-1)).toContain(`root-cause work ${home === 'quoted goal' ? '' : '#'}${existing.value} already carries it`);
        // A stopped PR is still read for its owner's merge; nothing else follows the comment.
        expect(s.h.calls.filter((call) => call.at(-1) !== 'repos/o/r/pulls/12').at(-1)).toEqual(['pr', 'comment', String(pr.number), '--body', expect.stringContaining('already carries it')]);
        expect(s.said.some((line) => line.includes('it is yours'))).toBe(false);
      };
      await s.watch.tick();
      checkHome();
      const restarted = reopenWatch(s);
      try {
        await restarted.tick();
        await restarted.tick();
        checkHome();
      } finally {
        void restarted.stop();
      }
    });
  });

  it('groups six failed jobs by incident and recovers independent root repairs after restart', async () => {
    const s = await stand();
    let watch = s.watch;
    try {
      const pr = kept(s);
      if (pr === null) throw new Error('missing PR');
      const files = ['a', 'b', 'c', 'd', 'e', 'f'];
      const shared = `${files.map((file) => `FAIL src/${file}.test.ts`).join('\n')}\nError: shared setup crashed\n ❯ setup src/setup.ts:8:1`;
      const independent = 'FAIL src/own.test.ts\nAssertionError: independent notice lost\n ❯ src/own.test.ts:12:1';
      s.h.checks = files.map((file, i) => {
        const job = String(i + 1);
        s.h.logs[`api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/${job}/logs`] = ok(`${shared}${i === 0 ? `\n${independent}` : ''}`);
        return { name: `test-${file}`, state: 'fail', url: `https://github.com/o/r/actions/runs/7/job/${job}` };
      });
      exhaustedPr(s, pr);
      await watch.tick();
      expect(s.started).toHaveLength(2);
      const roots = s.started.map((_, i) => repairTask(s, i));
      const sharedRoot = roots.find((r) => r.brief.includes('shared setup crashed'));
      const ownRoot = roots.find((r) => r.brief.includes('independent notice lost'));
      if (sharedRoot === undefined || ownRoot === undefined) throw new Error('missing independent root repairs');
      expect(sharedRoot.id).not.toBe(ownRoot.id);
      for (const file of ['a', 'b', 'c', 'd', 'e', 'f']) {
        expect(sharedRoot.brief).toContain(`test-${file}`);
        expect(sharedRoot.brief).toContain(`src/${file}.test.ts`);
      }
      expect(sharedRoot.brief).not.toContain('independent notice lost');
      expect(ownRoot.brief).not.toContain('shared setup crashed');
      s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
      // No completion event: the existing watch tick must recover each finished branch after a restart.
      for (const [index, root] of roots.entries()) {
        void watch.stop();
        fixReady(s, root.id, [], { from: pr.pushed, file: `FIX-${root.id}.md` });
        watch = createPrWatch(s.deps);
        await watch.tick();
        expect(s.said).toContainEqual(expect.stringContaining(`pushed fix #${root.id}`));
        expect(prState(s)).toBe(index === 0 ? 'stopped' : 'open');
      }
      expect(s.started).toHaveLength(2);
      expect(kept(s)?.fixing).toBe('');
    } finally {
      void watch.stop();
      s.store.close();
    }
  });

  it('keeps an attached incident when filing an independent repair fails', async () => {
    const s = await stand();
    try {
      const { pr, evidence } = sharedCase(s);
      const checks = failedChecks(s, `${evidence}\nFAIL src/other.test.ts\nError: other setup failed\n ❯ src/other.ts:9:1`);
      const exhausted = exhaustedPr(s, pr);
      const original = s.store.addTask.bind(s.store);
      const add = vi.spyOn(s.store, 'addTask');
      add.mockImplementationOnce(original).mockReturnValueOnce(err(new Error('repair queue unavailable')));
      await fileFix(s.deps, exhausted, { kind: 'fix', checks, said: [], conflict: false, keys: [`${pr.pushed}:ci:test`] });
      expect(s.started).toHaveLength(1);
      const root = repairTask(s, 0);
      expect(kept(s)).toMatchObject({ state: 'stopped', fixing: root.id });
      expect(kept(s)?.seen).toContain(`root:${root.id}`);
      expect(s.said.at(-1)).toContain('repair queue unavailable');
      add.mockRestore();
    } finally {
      closeStand(s);
    }
  });

  it.each(['task', 'goal', 'unowned task', 'unowned task without repo'])('reuses a shared %s for two PRs without taking its ownership or unrelated code', async (kind) => {
    const s = await stand();
    try {
      const { pr, evidence, signature } = sharedCase(s);
      const second = s.store.addTask('Another PR', 'implement');
      if (!second.ok) throw second.error;
      const home = sharedHome(s, pr, kind, signature);
      git(s.repo, ['push', '-q', 'origin', `${pr.pushed}:refs/heads/second-pr`]);
      const checks = failedChecks(s, evidence);
      for (const [i, workId] of [s.id, second.value].entries()) {
        const exhausted = exhaustedPr(s, { ...pr, number: 12 + i, branch: i === 0 ? pr.branch : 'second-pr' }, workId);
        await fileFix(s.deps, exhausted, { kind: 'fix', checks, said: [], conflict: false, keys: [`${pr.pushed}:ci:test`] });
        expect(s.store.prOf(workId)).toMatchObject({ ok: true, value: { state: 'stopped', fixing: home.id } });
        const linked = s.store.prOf(workId);
        expect(linked.ok ? linked.value?.seen : []).toContain(`root:${home.id}`);
        if (kind !== 'goal') {
          expect(s.store.task(home.id)).toMatchObject({ ok: true, value: {
            reviewOf: kind.startsWith('unowned task') ? null : home.owner,
            repo: kind === 'unowned task without repo' ? null : s.repo, base: home.base,
          } });
        }
      }
      expect(s.started).toEqual([]);
      home.finish();
      s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
      await s.watch.tick();
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      const targets: readonly (readonly [string, string])[] = [[s.id, pr.branch], [second.value, 'second-pr']];
      for (const [workId, branch] of targets) {
        expect(s.store.prOf(workId)).toMatchObject({ ok: true, value: { state: 'open', fixing: '' } });
        expect(git(origin, ['show', `${branch}:ROOT.md`]).trim()).toBe('setup repaired');
        expect(git(origin, ['ls-tree', '--name-only', branch])).not.toContain('SOURCE.md');
      }
    } finally {
      closeStand(s);
    }
  });

  it('reports a shared repair with no recorded base without pushing unrelated code or retrying forever', async () => {
    const s = await stand();
    try {
      const { pr, evidence, signature } = sharedCase(s);
      const home = sharedHome(s, pr, 'legacy task', signature);
      home.finish();
      const checks = failedChecks(s, evidence);
      const exhausted = exhaustedPr(s, pr);
      await fileFix(s.deps, exhausted, { kind: 'fix', checks, said: [], conflict: false, keys: [`${pr.pushed}:ci:test`] });
      await s.watch.tick();
      expect(kept(s)).toMatchObject({ state: 'stopped', fixing: '', pushed: pr.pushed });
      expect(s.said.at(-1)).toContain('shared repair has no recorded base');
      expect(s.started).toEqual([]);
      const origin = git(s.repo, ['remote', 'get-url', 'origin']).trim();
      expect(git(origin, ['rev-parse', pr.branch]).trim()).toBe(pr.pushed);
      const notices = s.said.length;
      await s.watch.tick();
      expect(s.said).toHaveLength(notices);
    } finally {
      closeStand(s);
    }
  });

  it.each(['completed mark', 'open quote'])('gives each PR its own root-cause repair despite another PR’s %s', async (prior) => {
    const s = await stand();
    try {
      const base = kept(s);
      if (base === null) throw new Error('no PR');
      s.h.checks = [{ name: 'test', state: 'fail', url: 'https://github.com/o/r/actions/runs/7/job/1' }];
      s.h.logs['api --allow-escape-sequences repos/{owner}/{repo}/actions/jobs/1/logs'] = ok('AssertionError: queued notice lost');
      for (const [index, number] of [63, 73].entries()) {
        const work = index === 0 ? ok(s.id) : s.store.addTask('Ship the next PR', 'implement');
        if (!work.ok) throw work.error;
        const seen = Array.from({ length: REVIEW.fixRounds }, () => {
          const repair = s.store.addTask(`Repair PR #${String(number)}`, 'implement');
          if (!repair.ok) throw repair.error;
          expect(fakeDone(s.store, repair.value, { reviewOf: work.value, repo: s.repo }).ok).toBe(true);
          return `fix:${repair.value}:${base.pushed}:${base.pushed}`;
        });
        expect(s.store.keepPr(work.value, { ...base, number, state: 'open', fixing: '', seen, tries: { 'ci:test': REVIEW.fixRounds } }).ok).toBe(true);
        await s.watch.tick();
        expect(s.started).toHaveLength(index + 1);
        const root = repairTask(s, index);
        expect(root).toMatchObject({ reviewOf: work.value, repo: s.repo });
        expect(root.brief).toContain(`PR #${String(number)} CI check \`test\` remains red after repair`);
        expect(root.brief).toContain('of a failure that repeated on 2 tasks');
        expect(root.brief).toContain('AssertionError: queued notice lost');
        expect(s.store.prOf(work.value)).toMatchObject({ ok: true, value: { state: 'stopped', fixing: root.id } });
        expect(s.said.at(-1)).toContain(`PR #${String(number)}: test is still red`);
        expect(s.h.calls).toContainEqual(['pr', 'comment', String(number), '--body', expect.stringContaining(`root-cause task #${root.id}`)]);
        // Repeat the observation after reopening: the same PR still gets only one root task.
        expect(s.store.keepPr(work.value, { state: 'open', fixing: '' }).ok).toBe(true);
        await s.watch.tick();
        await s.watch.tick();
        expect(s.started).toHaveLength(index + 1);
        expect(s.store.prOf(work.value)).toMatchObject({ ok: true, value: { state: 'stopped', fixing: root.id } });
        if (prior === 'completed mark') {
          // Resume watching before observing closure; only its completed receipt should reach the next PR.
          expect(s.store.keepPr(work.value, { state: 'open', fixing: '' }).ok).toBe(true);
          expect(s.store.keepPr(work.value, { state: 'closed' }).ok).toBe(true);
          expect(fakeDone(s.store, root.id).ok).toBe(true);
        } else {
          // Also exercise quotedOpen independently of the persisted hash mark.
          expect(s.store.updateTask(root.id, { brief: root.brief.replace(/root-cause:[0-9a-f]{8}/u, '') }).ok).toBe(true);
        }
      }
      expect(s.said.some((line) => line.includes('it is yours'))).toBe(false);
    } finally {
      closeStand(s);
    }
  });

  it('a comment is fixed and answered, while its inferred lesson stays a worker candidate', async () => {
    const s = await commentedOnce('name the flag in kebab-case');
    const fixId = s.started[0] ?? '';
    await fixLands(s, fixId, ['name every CLI flag in kebab-case']);
    expect(s.h.calls.some((c) => c[1] === 'comment' && (c.at(-1) ?? '').startsWith('Fixed in'))).toBe(true);
    const kept = s.store.byKind('feedback', s.repo);
    expect(kept.ok ? kept.value.map((m) => m.text) : []).not.toContain('name every CLI flag in kebab-case');
    expect(candidateOf(s, 'name every CLI flag in kebab-case')).toMatchObject({ source: `task:${fixId}`, provenance: 'worker', confidence: 0.5 });
    expect(s.cards).toEqual([]);
    void s.watch.stop();
  });

  it('keeps a standing PR lesson as owner authority only after an actual owner answer', async () => {
    const { s, id } = await lessonReady();
    const fix = s.store.task(id), pr = kept(s);
    if (!fix.ok || fix.value === null || pr === null) throw new Error('missing fix');
    const ask = vi.spyOn(s.deps.asker, 'ask').mockResolvedValue('y');
    try {
      await prFix.landFix({ ...s.deps, auto: () => false }, pr, fix.value);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0]?.[0]).toContain('Keep it as a standing line?');
      expect(s.store.byKind('feedback', s.repo)).toMatchObject({ value: [expect.objectContaining({ text: 'name every CLI flag in kebab-case', provenance: 'user', source: 'github:pr-12' })] });
      expect(candidateOf(s, 'name every CLI flag in kebab-case')).toMatchObject({ provenance: 'worker', source: `task:${id}` });
    } finally { ask.mockRestore(); closeStand(s); }
  });

  it('a fix the app runs is filmed, the PR as it was against the fix, and posted under Briefy’s mark', async () => {
    const s = await stand();
    const took: string[][] = [];
    keepFilmer(s.repo, { why: () => Promise.resolve(''), take: (w) => { took.push([w.base, w.branch]); return Promise.resolve(ok({ attach: ['--attach', '/tmp/b.mp4', '--attach', '/tmp/a.mp4'], section: 'the players', line: 'before/after video · $0.00', drop: () => Promise.resolve() })); } });
    const was = kept(s)?.pushed ?? '';
    s.h.said = [{ key: 'comment:56', body: 'the button is the wrong colour', author: 'ana', bot: false, trusted: true, thread: '', path: '' }];
    await s.watch.tick();
    await fixLands(s, s.started[0] ?? '', []);
    for (const end = Date.now() + LANDED_MS; Date.now() < end && !s.said.some((l) => l.includes('posted')); ) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const post = s.h.calls.find((c) => c[1] === 'comment' && c.includes('--attach')) ?? [];
    expect(took).toEqual([[was, kept(s)?.pushed ?? '']]);
    expect(post).toEqual(expect.arrayContaining(['--attach', '/tmp/b.mp4', '/tmp/a.mp4']));
    expect(post[post.indexOf('--body') + 1]).toContain(OWN_MARK);
    expect(s.said.at(-1)).toContain('before/after video · $0.00 posted');
    void s.watch.stop();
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
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed', sha: requiredPr(s).pushed } });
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
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed' } });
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
      expect(s.said.filter((l) => l.includes('merge is unconfirmed'))).toHaveLength(1);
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
      expect(await tickPendingMerge(s)).toMatchObject({ value: { state: 'creating', merge: { number: 12 } } });
      s.h.state = 'MERGED';
      next = await restartWatch(s.watch, s.deps);
      expect(prState(s)).toBe('merged');
      expect(mergeCommands(s)).toHaveLength(1);
      expect(s.store.task(s.id)).toMatchObject({ value: { state: 'merged' } });
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed', merge: { mergedSha: requiredPr(s).pushed } } });
    } finally { await next?.stop(); await s.watch.stop(); s.store.close(); }
  });

  it('does not call a queued GitHub merge completed until authoritative readback is merged', async () => {
    const { s, news } = await queuedMerge();
    try {
      await watchTicks(s.watch, 3);
      expectQueuedMerge(s, news.seen);
      const pending = readPublication(s.store, s.repo, s.id);
      expect(pending).toMatchObject({ value: { state: 'creating', merge: { number: 12, baseSha: git(s.repo, ['rev-parse', 'main']).trim() } } });
      if (!pending.ok || pending.value?.merge === undefined) throw new Error('missing merge intent');
      expect(JSON.parse(pending.value.merge.publication)).toMatchObject({ state: 'confirmed', sha: requiredPr(s).pushed });
      s.h.state = 'MERGED';
      await watchTicks(s.watch, 2);
      expect(prState(s)).toBe('merged');
      expect(news.seen).toEqual(['task.merged']);
      expect(mergeCommands(s)).toHaveLength(1);
    } finally { await news.close(); }
  });

  it.each(['request', 'owner', 'stop', 'progress'])('holds queued merge confirmation when %s changed', async (change) => {
    const { s, news } = await queuedMerge();
    try {
      await s.watch.tick();
      if (change === 'request') expect(s.store.updateTask(s.id, { brief: 'a different request' }).ok).toBe(true);
      if (change === 'owner') expect(s.store.updateTask(s.id, { ownerToken: 'new-owner', ownerRevision: 1 }).ok).toBe(true);
      if (change === 'stop') expect(s.store.updateTask(s.id, { stopRevision: 1, stopReason: 'owner stopped' }).ok).toBe(true);
      if (change === 'progress') expect(s.store.keepPr(s.id, { answering: [{ key: 'new-thread', thread: 'new-thread' }] }).ok).toBe(true);
      s.h.state = 'MERGED';
      await watchTicks(s.watch, 2);
      expectQueuedMerge(s, news.seen);
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'creating' } });
      if (change === 'progress') expect(requiredPr(s).answering).toEqual([{ key: 'new-thread', thread: 'new-thread' }]);
    } finally { await news.close(); }
  });

  // The owner, 2026-12-11: full-auto merges on GitHub only where `/github merge` said so, and only on GitHub's own green.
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

  it('the owner’s "never merge to main" stops it at the open PR', async () => {
    const s = await stand({ rule: 'never merge to main' });
    await s.watch.tick();
    expect(s.h.calls.some((c) => c[1] === 'merge')).toBe(false);
    expect(s.said.at(-1)).toContain('not merged');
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
      expect(s.store.task(s.id)).toMatchObject({ ok: true, value: { state } });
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
  const answer = (word: string): void => { asker.answer(asker.pending()[0]?.questionId ?? '', word, 'owner'); };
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

  /** A finished repair whose landing waits on that card. */
  const repairCard = async (kind: string) => {
    const s = await redOnce({ auto: false, answer: 'fix' });
    const id = s.started[0] ?? '';
    await s.watch.stop();
    if (kind === 'push permission') {
      const rule = s.store.insertMemory({ kind: 'rule', text: 'ask me before you push', source: 'the owner' });
      if (!rule.ok) throw rule.error;
      expect(s.store.setRatchet(rule.value, 'ask', []).ok).toBe(true);
    }
    fixReady(s, id, ['check lint: `npm run lint`']);
    s.h.checks = [{ name: 'test', state: 'pending', url: '' }];
    return { s, id, c: await unanswered(s) };
  };

  it.each(['stopped', 'closed'] as const)('a push allowed after its PR is %s sends nothing', async (state) => {
    const { s, id, c } = await repairCard('push permission');
    const { spy, ran } = failingGit('push', BAD_GATEWAY);
    try {
      readBeside(c, `push the fix #${id}`);
      expect(s.store.keepPr(s.id, { state, fromStates: ['open'] }).ok).toBe(true);
      c.answer('allow');
      await c.watch.tick();
      await c.watch.stop();
      expect([ran(), prState(s)]).toEqual([0, state]);
    } finally { spy.mockRestore(); await closeWatch(c.watch, s); }
  });

  it.each(['lesson', 'push permission'])('a repair’s %s card holds up no other PR and no stop', async (kind) => {
    const { s, id, c } = await repairCard(kind);
    let watch = c.watch;
    try {
      const pushed = kind === 'lesson';
      readBeside(c, pushed ? 'was missing from the local gate' : `push the fix #${id}`);
      await watch.stop();
      expect(c.up()).toEqual([]);
      watch = await restartWatch(watch, c.deps);
      expect(kept(s)).toMatchObject({ state: 'open', fixing: pushed ? '' : `landing:${id}` });
      expect(c.up()).toHaveLength(pushed ? 0 : 1);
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

/** A published goal retains its own proof/intent, rather than borrowing its child's receipt. */
const captureGoalPublication = async (s: Stand, id: string): Promise<void> => {
  const read = s.store.prOf(id);
  if (!read.ok || read.value === null) throw new Error('missing goal PR');
  const pr = read.value;
  const intent = await planPublication(s.deps, s.deps.gh, s.repo, { workId: id, branch: pr.branch, head: pr.branch, base: pr.base, update: { pr, remoteBody: '', body: () => '' } });
  if (!intent.ok) throw new Error(intent.error);
  expect(savePublication(s.deps, { ...intent.value, state: 'confirmed' }, 'planned').ok).toBe(true);
};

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
  it('refuses a changed request after the owner approves the earlier request', async () => {
    const s = await stand({ auto: false });
    const answer = vi.spyOn(s.deps.asker, 'ask').mockImplementation(() => {
      expect(s.store.updateTask(s.id, { brief: 'a different request' }).ok).toBe(true);
      return Promise.resolve('merge');
    });
    try {
      await s.watch.tick();
      expect(mergeCommands(s)).toHaveLength(0);
      expectTaskDone(s);
      const intent = readPublication(s.store, s.repo, s.id);
      expect(intent).toMatchObject({ value: { state: 'confirmed' } });
      expect(intent.ok && intent.value?.merge).toBeUndefined();
    } finally { answer.mockRestore(); await closeWatch(s.watch, s); }
  });

  it.each(['stop', 'progress'])('refuses changed %s while the merged-tree checks are pending', async (change) => {
    const s = await stand();
    const gate = vi.spyOn(prGate, 'gateMerge').mockImplementationOnce(() => {
      if (change === 'stop') expect(s.store.updateTask(s.id, { stopRevision: 1, stopReason: 'stop now' }).ok).toBe(true);
      else expect(s.store.keepPr(s.id, { answering: [{ key: 'new review', thread: 'new review' }] }).ok).toBe(true);
      return Promise.resolve([]);
    });
    try {
      await expectNoMergeDispatch(s);
      if (change === 'progress') expect(requiredPr(s).answering).toEqual([{ key: 'new review', thread: 'new review' }]);
    } finally { gate.mockRestore(); await closeWatch(s.watch, s); }
  });

  it('dispatches nothing when the merge intent cannot commit', async () => {
    const s = await stand();
    const keep = s.store.keepReceipt.bind(s.store);
    const refuse = vi.spyOn(s.store, 'keepReceipt').mockImplementation((receipt) =>
      receipt.name === 'pr-publication' ? err(new Error('receipt write failed')) : keep(receipt));
    try {
      await expectNoMergeDispatch(s);
      expectTaskDone(s);
    } finally { refuse.mockRestore(); await closeWatch(s.watch, s); }
  });

  it('rolls a merged readback and its receipt back when local work confirmation fails', async () => {
    const s = await stand();
    const write = s.store.writeRowEvent.bind(s.store);
    const refuse = vi.spyOn(s.store, 'writeRowEvent').mockImplementation((row, event, publish) =>
      event.type === 'task.merged' ? err(new Error('local confirmation failed')) : write(row, event, publish));
    try {
      expect(await tickPendingMerge(s)).toMatchObject({ value: { state: 'creating' } });
      expect(s.store.events(s.id, 20, ['task.merged'])).toEqual({ ok: true, value: [] });
      expect(mergeCommands(s)).toHaveLength(1);
      refuse.mockRestore();
      await s.watch.tick();
      expect(prState(s)).toBe('merged');
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed' } });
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

describe('external merge publication identity', () => {
  it.each(['valid', 'base', 'number', 'target', 'head ref', 'repo', 'legacy'] as const)('requires the retained publication PR identity (%s)', async (change) => {
    const s = await stand();
    try {
      await s.watch.stop();
      const pr = changedExternalPr(s, change);
      const gh: Gh = () => Promise.resolve(ok(externalPrReply(pr)));
      const certifications: boolean[] = [];
      const finish = vi.fn<Parameters<typeof observeExternalMerge>[3]>((_pr, intent) => { certifications.push(intent !== null); return Promise.resolve(true); });
      await observeExternalMerge({ ...s.deps, gh }, pr, vi.fn(), finish);
      expect(finish).toHaveBeenCalledTimes(1);
      expect(certifications).toEqual([change === 'valid']);
      expect(finish.mock.lastCall?.[2]).toBe(pr.pushed);
      expectTaskDone(s);
    } finally { await closeWatch(s.watch, s); }
  });

  it('refuses external work confirmation when a concurrent writer already changed the PR to merged', async () => {
    const s = await stand();
    try {
      await s.watch.stop();
      const pr = requiredPr(s), intent = readPublication(s.store, s.repo, s.id);
      if (!intent.ok || intent.value === null) throw new Error('missing merge intent');
      expect(s.store.keepPr(s.id, { state: 'merged' }).ok).toBe(true);
      expect(await recordMergedPr(s.deps, pr, { briefy: false, external: intent.value })).toBe(false);
      expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed' } });
      expectTaskDone(s);
      expect(s.store.events(s.id, 10, ['task.merged'])).toEqual({ ok: true, value: [] });
    } finally { await closeWatch(s.watch, s); }
  });
});

const changedExternalPr = (s: Stand, change: string): PrRow => {
  if (change === 'base') expect(s.store.keepPr(s.id, { base: 'other-base' }).ok).toBe(true);
  if (change === 'number') expect(s.store.keepPr(s.id, { number: 13, url: 'https://github.com/o/r/pull/13' }).ok).toBe(true);
  if (change === 'target') expect(s.store.keepPr(s.id, { url: 'https://github.com/other/r/pull/12' }).ok).toBe(true);
  if (change === 'head ref') expect(s.store.keepPr(s.id, { branch: 'another-head-ref' }).ok).toBe(true);
  if (change === 'repo') expect(s.store.keepPr(s.id, { repo: '/a-different-repository' }).ok).toBe(true);
  if (change === 'legacy') dropInitialPublicationIdentity(s);
  return requiredPr(s);
};

const dropInitialPublicationIdentity = (s: Stand): void => {
  const found = s.store.findReceipt(`pr-publication:${s.id}`);
  if (!found.ok || found.value === null) throw new Error('missing publication');
  const intent = readPublication(s.store, s.repo, s.id);
  if (!intent.ok || intent.value === null) throw new Error('invalid publication');
  const { published, ...legacy } = intent.value;
  expect(published).toEqual({ number: 12, url: 'https://github.com/o/r/pull/12' });
  expect(s.store.keepReceipt({ ...found.value, body: JSON.stringify(legacy) }).ok).toBe(true);
};


describe('delivery authority after awaited checks', () => {
  it.each(['new deny', 'jail off', 'dial changed'] as const)('starts no GitHub merge when %s arrives during the merged-tree gate', async (change) => {
    const dial = { auto: true }, s = await stand(dial);
    const { entered, release, gate } = pausedMergeGate();
    const ticking = s.watch.tick();
    try {
      await entered.promise;
      if (change === 'new deny') expect(s.store.insertMemory({ kind: 'rule', text: 'never merge to main', source: 'the owner' }).ok).toBe(true);
      else if (change === 'dial changed') dial.auto = false;
      else vi.stubEnv('BRIEFY_JAIL', 'off');
      release.resolve([]);
      await ticking;
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
      expect(prState(s)).toBe('open');
      expect(s.store.task(s.id)).toMatchObject({ value: { state: 'done' } });
      expect(s.said.some((line) => line.includes(change === 'jail off' ? 'jail is off' : 'delivery authorization changed'))).toBe(true);
    } finally { release.resolve([]); await ticking; gate.mockRestore(); vi.unstubAllEnvs(); await closeWatch(s.watch, s); }
  });

  it.each(['new deny', 'jail off'] as const)('records a remote merge while holding local sync under %s', async (change) => {
    const s = await stand();
    s.h.queued = true;
    try {
      await s.watch.tick();
      const before = git(s.repo, ['rev-parse', 'HEAD']).trim();
      if (change === 'new deny') expect(s.store.insertMemory({ kind: 'rule', text: 'never merge to main', source: 'the owner' }).ok).toBe(true);
      else vi.stubEnv('BRIEFY_JAIL', 'off');
      s.h.state = 'MERGED';
      await s.watch.tick();
      expect({ pr: prState(s), task: s.store.task(s.id) }).toMatchObject({ pr: 'merged', task: { ok: true, value: { state: 'merged' } } });
      expect(git(s.repo, ['rev-parse', 'HEAD']).trim()).toBe(before);
      expect(s.said.at(-1)).toContain('local sync held');
      expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); await closeWatch(s.watch, s); }
  });
});

it('spends a captured one-shot merge approval once across dispatch checks and the local follow-up', async () => {
  const s = await stand({ rule: 'ask me before merge to main' });
  const rules = s.store.byKind('rule');
  const rule = rules.ok ? rules.value.find((row) => row.text === 'ask me before merge to main') : undefined;
  if (rule === undefined) throw new Error('missing approval rule');
  expect(s.store.setRatchet(rule.id, 'ask', []).ok).toBe(true);
  expect(s.store.overridden(rule.id, 1, 'approve this captured merge')).toEqual({ ok: true, value: 1 });
  const consume = vi.spyOn(s.store, 'consumeOverride');
  try {
    await s.watch.tick();
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(1);
    expect(prState(s)).toBe('merged');
    expect(consume).toHaveBeenCalledTimes(1);
    expect(s.said.at(-1)).toContain('local sync held');
  } finally { consume.mockRestore(); await closeWatch(s.watch, s); }
});

it('starts no merge if authorization changes during the last read after its creating record committed', async () => {
  const s = await stand(), run = results.git;
  let changed = false;
  const read = vi.spyOn(results, 'git').mockImplementation(async (cwd, args) => {
    const result = await run(cwd, args), intent = readPublication(s.store, s.repo, s.id);
    if (!changed && args[0] === 'ls-remote' && intent.ok && intent.value?.merge !== undefined && intent.value.state === 'creating') {
      changed = true;
      expect(s.store.insertMemory({ kind: 'rule', text: 'never merge to main', source: 'the owner' }).ok).toBe(true);
    }
    return result;
  });
  try {
    await watchTicks(s.watch, 2);
    expect(changed).toBe(true);
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
    expect(prState(s)).toBe('open');
    // Nothing was sent, so no attempt is left to settle: the PR is read again, and the rule still stops it.
    expect(readPublication(s.store, s.repo, s.id)).toMatchObject({ value: { state: 'confirmed' } });
    await s.watch.tick();
    expect(s.h.calls.filter((call) => call[1] === 'merge')).toHaveLength(0);
  } finally { read.mockRestore(); await closeWatch(s.watch, s); }
});

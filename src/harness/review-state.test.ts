import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { taskIn } from '../memory/store.js';
import { bootHarness, filedTask, reportDone } from './fixture.js';
import { reviewRead } from './findings.js';
import { reviewerHarness, reviewRef, startedJob } from './review-fixture.js';
import { createReview } from './review.js';
import { fileReviewTask } from './review-session.js';
import { afterRestart } from './restart.js';
import * as recheck from './recheck.js';
import * as results from './results.js';
import * as branchDiff from './branch-diff.js';
import { commitFiles, fixtureRepo, headSha, until } from '../workers/fixture.js';
import { ASKED_AGAIN, LEFT_BEHIND } from '../memory/short-jobs.js';
import { captureReviewInput } from './clean-review.js';
import { currentReview, reviewedCodePath } from './review-state.js';
import { emptyReport } from '../workers/report.js';
import { DEFAULT_CONFIG } from '../core/config.js';

afterEach(() => { vi.restoreAllMocks(); });
const FOUND = { path: 'src/a.ts', line: 1, severity: 'must-fix', claim: 'standing blocker' };
const idle = async (loop: ReturnType<typeof createReview>, target: string): Promise<void> => {
  expect(await until(() => !loop.reviewing(target), 10_000)).toBe(true);
};
/** The task's branch at task-head and its fix's at `fixHead`, a commit on top of it. */
const chain = (fixHead = reviewRef('fix-head')): void => {
  vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
    if (args.includes('--revs-only')) return Promise.resolve(ok(`${args[3] === 'task-ref' ? reviewRef('task-head') : fixHead}\n${args[4] === 'task-ref' ? reviewRef('task-head') : fixHead}\n`));
    return Promise.resolve(args[0] === 'rev-parse' ? ok(`${args[1] === 'task-ref' ? reviewRef('task-head') : fixHead}\n`) : args[2] === args[3] || (args[2] === reviewRef('task-head') && args[3] === fixHead) ? ok('') : err('not an ancestor'));
  });
};

const documentationRead = (args: readonly string[]) => args[0] === 'diff' ? ok(args.includes('--name-only') ? 'README.md\0' : 'diff --git a/README.md b/README.md\n@@ -1 +1 @@\n-before\n+after\n') : undefined;

describe('immutable review verdicts', () => {
  // These documentation-only lifecycle fixtures mock Git; code-check execution is covered by the real-repo fixtures.
  beforeEach(() => { vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok([{ file: 'README.md', added: 1, removed: 0 }])); });

  it('files no automatic review of an unchanged commit after its clean review completes', async () => {
    const h = bootHarness();
    let head = reviewRef('resolution-head');
    vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(documentationRead(args) ?? (args[0] === 'rev-parse'
      ? ok(`${head}\n`) : args[2] === args[3] ? ok('') : err('not an ancestor'))));
    const target = filedTask(h, 'resolve the merge conflicts', {
      branch: 'resolution-ref', base: reviewRef('before-merge'), adapter: 'writer-cli', model: 'model-a',
    });
    const started: string[] = [];
    const makeLoop = () => createReview({
      store: h.store, bus: h.bus, repo: '/r', saved: 'on', save: () => Promise.resolve(),
      effort: () => 'high', reviewerFor: () => 'review-cli:model-b',
      start: (id) => { started.push(id); },
    });
    let loop = makeLoop();
    const clean = JSON.stringify(emptyReport({ summary: 'clean conflict resolution', confidence: 0.9, findings: [] }));
    const latest = (): string => {
      const id = started.at(-1);
      if (id === undefined) throw new Error('missing review');
      return id;
    };
    const again = async (): Promise<void> => {
      reportDone(h, target);
      reportDone(h, target);
      expect(await until(() => !loop.reviewing(target), 10_000)).toBe(true);
    };
    const complete = async (report: string, base = head): Promise<void> => {
      h.store.updateTask(latest(), {
        base, branch: 'review-ref', adapter: 'review-cli', model: 'model-b', report,
      });
      reportDone(h, latest());
      expect(await until(() => !loop.reviewing(target), 10_000)).toBe(true);
    };
    try {
      reportDone(h, target);
      reportDone(h, target);
      await idle(loop, target);
      expect(started).toHaveLength(1);
      const reviewId = latest();
      await complete(clean);
      await again();
      expect(started).toEqual([reviewId]);
      h.store.updateTask(target, { summary: 'ready for landing', costUsd: 1, lastAction: '' });
      expect(taskIn(h.store, target)?.review).toEqual({
        state: 'reviewed', blocking: 0, other: 0, confidence: 0.9, upTo: head,
      });
      expect(await reviewRead(h.store, '/r', target, undefined)).toEqual(ok(expect.stringContaining('nothing was found')));
      // The next daemon has only the durable verdict and the completed review row.
      loop.stop();
      loop = makeLoop();
      await again();
      expect(started).toEqual([reviewId]);

      head = reviewRef('new-resolution-head');
      await again();
      expect(started).toHaveLength(2);
      const stale = latest();
      await complete(clean, reviewRef('resolution-head'));
      expect(taskIn(h.store, target)?.review).toMatchObject({ state: 'failed', upTo: '' });
      expect(h.seen.filter((e) => e.type === 'task.reviewed').map((e) => e.reviewTaskId)).toEqual([reviewId]);
      await again();
      expect(started).toHaveLength(3);
      expect(latest()).not.toBe(stale);
      await complete(clean);
      await again();
      expect(started).toHaveLength(3);
      expect(taskIn(h.store, target)?.review).toMatchObject({ state: 'reviewed', blocking: 0, upTo: head });

      // An owner can request another pass; a new daemon adopts its queued row.
      expect(await loop.review(target, true)).toEqual(ok(expect.stringContaining(`reviews #${target}`)));
      expect(started).toHaveLength(4);
      loop.stop();
      loop = makeLoop();
      await again();
      expect(started).toHaveLength(4);
      for (const report of [
        JSON.stringify(emptyReport({ summary: 'could not read the change', confidence: 0, findings: [] })),
        JSON.stringify({ kind: 'report', summary: 'reviewed', confidence: 0.9, notes: '{}' }),
      ]) {
        const before = started.length;
        await complete(report);
        expect(taskIn(h.store, target)?.review).toMatchObject({ state: 'failed', upTo: '' });
        await again();
        expect(started).toHaveLength(before + 1);
      }
      await complete(clean);
      const finished = [...started];
      await again();
      expect(started).toEqual(finished);
      const settledReview = taskIn(h.store, target)?.review;
      expect([settledReview?.state, settledReview?.upTo]).toEqual(['reviewed', head]);
    } finally { loop.stop(); }
  });

  it.each(['decision', 'one-call', 'conclude'] as const)('reconsiders a changed head completed during a held %s', async (road) => {
    const h = bootHarness();
    let head = reviewRef('reviewed-head');
    let effort: 'high' | 'low' = 'high';
    let holdHead = false;
    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();
    vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
      const docs = documentationRead(args);
      if (docs !== undefined) return Promise.resolve(docs);
      if (args[0] !== 'rev-parse') return Promise.resolve(args[2] === args[3] ? ok('') : err('not an ancestor'));
      const read = head;
      if (!holdHead) return Promise.resolve(ok(`${read}\n`));
      holdHead = false;
      entered.resolve(undefined);
      return release.promise.then(() => ok(`${road === 'decision' ? read : head}\n`));
    });
    vi.spyOn(branchDiff, 'diffRead').mockImplementation(() => Promise.resolve(ok({
      text: '+new work', files: [], shown: 0, base: reviewRef('base'), head,
    })));
    const target = filedTask(h, 'resolve the merge conflicts', {
      branch: 'resolution-ref', base: reviewRef('base'), adapter: 'writer-cli', model: 'model-a',
    });
    const started: string[] = [];
    // A decision, one call or a conclude by the reviewer's own model: the old way, said off: own calls are on by default since the owner's decision 1 (2026-11-16).
    const loop = createReview({
      store: h.store, bus: h.bus, repo: '/r', config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/r': 'off' } }), saved: 'on', save: () => Promise.resolve(),
      effort: () => effort, reviewerFor: () => 'review-cli:model-b',
      start: (id) => { started.push(id); },
      rungs: () => [{ name: 'plan-session:model-b', ask: () => {
        entered.resolve(undefined);
        return release.promise.then(() => ok('{"findings":[]}'));
      } }],
    });
    const clean = JSON.stringify(emptyReport({ summary: 'clean resolution', confidence: 0.9, findings: [] }));
    const complete = (): void => {
      const id = started.at(-1);
      if (id === undefined) throw new Error('missing review');
      h.store.updateTask(id, { base: head, branch: 'review-ref', adapter: 'review-cli', model: 'model-b', report: clean });
      reportDone(h, id);
    };
    try {
      reportDone(h, target);
      await idle(loop, target);
      complete();
      await idle(loop, target);
      expect(taskIn(h.store, target)?.reviewFindings).toBe('[]');

      if (road === 'decision') {
        holdHead = true;
        reportDone(h, target);
      } else {
        head = reviewRef('intermediate-head');
        effort = road === 'one-call' ? 'low' : 'high';
        reportDone(h, target);
        if (road === 'conclude') {
          await idle(loop, target);
          holdHead = true;
          complete();
        }
      }
      await entered.promise;
      expect(loop.reviewing(target)).toBe(true);
      head = reviewRef('latest-head');
      effort = 'high';
      reportDone(h, target);
      reportDone(h, target);
      release.resolve(undefined);
      await idle(loop, target);
      expect(started).toHaveLength(road === 'conclude' ? 3 : 2);
      // Neither the held decision nor an older clean answer can settle the newer work.
      expect(h.seen.filter((e) => e.type === 'task.reviewed').map((e) => e.taskId)).toEqual([target]);
      complete();
      await idle(loop, target);
      expect(taskIn(h.store, target)?.review).toMatchObject({ state: 'reviewed', blocking: 0, upTo: reviewRef('latest-head') });
      const finished = [...started];
      reportDone(h, target);
      await idle(loop, target);
      expect(started).toEqual(finished);
    } finally { release.resolve(undefined); loop.stop(); }
  });

  it('refuses clearance without a saved immutable head', async () => {
    expect(await currentReview('/r', { branch: 'task-ref', worktree: null }, undefined))
      .toEqual(err('the review has no immutable input head; ask again for the current work'));
  });

  it('replays original evidence but refuses to clear a branch that has moved on', async () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
    const target = filedTask(r.h, 'change a', { branch: 'task-ref', base: reviewRef('base'), state: 'done', reviewFindings: JSON.stringify([FOUND]) });
    const of = taskIn(r.h.store, target);
    if (of === undefined) throw new Error('missing task');
    const filed = fileReviewTask({ ...r.job.session, start: () => undefined }, 'Review old work\n\nThe diff:\n+old evidence\n\nThis is a short reviewer job. Read only the supplied evidence.', 'review', {
      of, inputState: { reviewInput: captureReviewInput({ store: r.h.store, bus: r.h.bus, repo: '/r' }, of), base: reviewRef('old-base'), head: reviewRef('old-head'), answer: 'findings' }, against: 'writer-cli:model-a', persist: true,
    });
    if (!filed.ok) throw new Error(filed.error);
    startedJob(r.h.store, filed.value);
    afterRestart(r.h.store, r.h.bus, '', undefined);
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(documentationRead(args) ?? ok(`${reviewRef('new-head')}\n`)));
    const ended = Promise.withResolvers<undefined>();
    const loop = createReview({ ...r.job.session, repo: '/r', folder: '/r', config: r.job.config, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => 'review-cli:model-b', settled: () => { ended.resolve(undefined); } });
    try {
      expect(loop.recover(target).ok).toBe(true);
      await ended.promise;
      expect(branchDiff.reviewChanges).toHaveBeenCalledWith(r.h.store, '/r', target, { base: reviewRef('old-base'), head: reviewRef('old-head') });
      expect(r.starts[0]?.line).toContain('+old evidence');
      expect(r.starts[0]?.from).toBe(reviewRef('old-head'));
      expect(git.mock.calls.map((c) => c[1])).toEqual([['diff', '--no-ext-diff', '--no-textconv', `${reviewRef('base')}..${reviewRef('old-head')}`, '--'], ['rev-parse', 'task-ref']]);
      expect(taskIn(r.h.store, target)?.reviewFindings).toBe(JSON.stringify([FOUND]));
      expect(r.h.seen.filter((e) => e.type === 'task.reviewed')).toEqual([]);
      expect(r.h.seen.filter((e) => e.type === 'task.alert').map((e) => e.detail).join('\n')).toContain('cannot clear the newer work');
    } finally { loop.stop(); }
  });

  it('never answers /review with a review on record that predates the branch’s latest commit', async () => {
    const h = bootHarness();
    const reviewed = { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: reviewRef('old-head') } as const;
    const id = filedTask(h, 'change a', { branch: 'task-ref', base: reviewRef('base'), state: 'done', reviewFindings: JSON.stringify([FOUND]), review: reviewed });
    // The branch is at new-head; fix-head is a fix's commit that carries it, as a re-check that still blocks records.
    const git = vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(args[0] === 'rev-parse' ? ok(`${reviewRef('new-head')}\n`) : args[3] === reviewRef('fix-head') || args[2] === args[3] ? ok('') : err('not an ancestor')));
    const upTo = (head: string) => {
      h.store.updateTask(id, { review: { ...reviewed, upTo: head } });
      return reviewRead(h.store, '/r', id, undefined);
    };
    const standing = ok(expect.stringContaining('this is the review on record'));
    expect([await upTo(reviewRef('old-head')), await upTo(reviewRef('fix-head')), await upTo('')]).toEqual([null, standing, null]);
    expect(git.mock.calls.map((c) => c[1])).toEqual([['rev-parse', 'task-ref'], ['merge-base', '--is-ancestor', reviewRef('new-head'), reviewRef('old-head')], ['rev-parse', 'task-ref'], ['merge-base', '--is-ancestor', reviewRef('new-head'), reviewRef('fix-head')]]);
    // #2593 landed on #2568 after its review and was never re-checked: a record of the task's head is stale beside it.
    filedTask(h, 'fix what the review found', { branch: 'fix-ref', state: 'done', reviewOf: id });
    chain();
    const expectChain = async (): Promise<void> => {
      expect([await upTo(reviewRef('task-head')), await upTo(reviewRef('fix-head'))]).toEqual([null, standing]);
    };
    await expectChain();
    // …and stays stale once a newer fix of the chain failed: the finished one is still unread.
    filedTask(h, 'fix it again', { branch: 'next-ref', state: 'failed', reviewOf: id });
    await expectChain();
  });

  /** #2600 as the 17:41 restart left it: the re-check of fix F against task T's review, filed before v50 saved its
   *  request, its reviewer cut at the fix commit it read. `newer` is a later fix of the chain that never finished;
   *  `fail` a re-check that threw, or (a string) one that could not be made and said why, as #2600's vendor did. */
  const legacyRecheck = (o: { readonly fail?: Error | string; readonly newer?: string } = {}) => {
    const h = bootHarness();
    const target = filedTask(h, 'change a', { branch: 'task-ref', base: reviewRef('base'), state: 'done', reviewFindings: JSON.stringify([FOUND]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: reviewRef('task-head') } });
    const fix = filedTask(h, 'fix what the review found', { branch: 'fix-ref', state: 'done', reviewOf: target });
    if (o.newer !== undefined) filedTask(h, 'fix it again', { branch: 'next-ref', state: o.newer, reviewOf: target });
    const job = filedTask(h, `Review prefix\n\nRe-check fix #${fix} of task #${target}: what it changed\n\nThis is a short reviewer job. Read only the supplied evidence.`, { mode: 'review', reviewOf: target, base: reviewRef('fix-read') });
    startedJob(h.store, job);
    chain(reviewRef('fix-read'));
    const checked = vi.spyOn(recheck, 'recheckFix').mockImplementation((_repo, w) => o.fail instanceof Error ? Promise.reject(o.fail)
      : Promise.resolve({ found: [FOUND], by: 'review-cli:model-b', why: o.fail ?? '', head: o.fail === undefined ? w.job?.inputState?.head ?? '' : '' }));
    const started: string[] = [];
    const settled = Promise.withResolvers<undefined>();
    const loop = createReview({ store: h.store, bus: h.bus, repo: '/r', start: (_id, line) => { started.push(line); }, reviewerFor: () => '', saved: 'on', save: () => Promise.resolve(), settled: (id) => { if (id === target) settled.resolve(undefined); } });
    return { h, target, fix, job, checked, started, loop, settled: settled.promise };
  };

  it.each([{ newer: undefined }, { newer: 'failed' }, { newer: 'merged' }])('re-checks the fix a restart cut, at the commit its reviewer read, once (newer fix: $newer)', async ({ newer }) => {
    const { h, target, fix, job, checked, started, loop } = legacyRecheck(newer === undefined ? {} : { newer });
    try {
      expect(afterRestart(h.store, h.bus, '', undefined).reread).toEqual([target]);
      expect(loop.recover(target).ok).toBe(true);
      expect(await until(() => taskIn(h.store, job)?.summary === ASKED_AGAIN, 10_000)).toBe(true);
      expect(checked.mock.calls.map(([, w]) => [w.fix.id, w.of.id, w.job?.inputState?.head])).toEqual([[fix, target, reviewRef('fix-read')]]);
      expect(started.filter((line) => line.startsWith('Review the change'))).toEqual([]);
      expect(afterRestart(h.store, h.bus, '', undefined).reread).toEqual([]);
    } finally { loop.stop(); }
  });

  it.each([
    { how: 'thrown', fail: new Error('vendor down'), said: () => 'short job recovery: vendor down' },
    { how: 'said why', fail: 'vendor down', said: (fix: string) => `re-check of fix #${fix} could not settle it — vendor down` },
  ])('says a failed re-ask on the task and leaves the job for the next daemon to ask: $how', async ({ fail, said }) => {
    const { h, target, fix, job, loop, settled } = legacyRecheck({ fail });
    try {
      afterRestart(h.store, h.bus, '', undefined);
      expect(loop.recover(target).ok).toBe(true);
      await settled;
      expect(h.seen.flatMap((e) => e.type === 'task.alert' && e.taskId === target ? [e.detail] : [])).toContain(said(fix));
      expect(taskIn(h.store, job)?.summary).toBe(LEFT_BEHIND);
      expect(afterRestart(h.store, h.bus, '', undefined).reread).toEqual([target]);
    } finally { loop.stop(); }
  });

  it('keeps the original fix identity and refuses to take it when its target changed during the re-check', async () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
    const target = filedTask(r.h, 'the task', { branch: 'task-ref' });
    const fixed = filedTask(r.h, 'the fix', { branch: 'fix-ref', reviewOf: target });
    const of = taskIn(r.h.store, target), fix = taskIn(r.h.store, fixed);
    if (of === undefined || fix === undefined) throw new Error('missing task or fix');
    vi.spyOn(results, 'git').mockImplementation((_repo, args) => Promise.resolve(ok(args[0] === 'rev-parse' ? `${args[1] === 'task-ref' ? reviewRef('new-target') : args[1] ?? ''}\n` : '+saved fix')));
    const ask = vi.fn<Parameters<typeof recheck.recheckFix>[2]>(() => Promise.resolve(ok({ findings: [], by: 'review-cli:model-b' })));
    const result = await recheck.recheckFix('/r', { of, fix, had: [FOUND], job: { ...r.job, of, fix, inputState: { head: reviewRef('fix-head'), targetHead: reviewRef('old-target') } } }, ask);
    expect(ask.mock.calls).toHaveLength(1);
    expect(ask.mock.calls[0]?.[0]).toMatchObject({ diff: '+saved fix', inputState: { head: reviewRef('fix-head'), targetHead: reviewRef('old-target') } });
    expect(result).toEqual({ found: [FOUND], by: 'review-cli:model-b', why: 'the branch changed after this review was requested; its answer cannot clear the newer work', head: '' });
  });
});

// Decision 27 (2026-11-16): the clean check is aimed at the changed code. `head-guard.test.ts` sorted before
// `head-guard.ts`, and h-375's check writer was shown the worker's test alone.
describe('the code a clean check is aimed at', () => {
  it.each([
    { change: { 'src/guard.test.ts': 'it("ran")\n', 'src/guard.ts': 'export const guard = 1;\n' }, path: 'src/guard.ts' },
    { change: { 'src/guard.test.ts': 'it("ran")\n' }, path: 'src/guard.test.ts' },
    { change: { 'NOTES.md': 'prose\n' }, path: undefined },
  ])('checks $path: the changed code before its test, a test-only change still, prose never', async ({ change, path }) => {
    const repo = await fixtureRepo({ 'README.md': 'hello\n' }, 'base');
    const base = headSha(repo);
    await commitFiles(repo, change, 'change');
    expect(await reviewedCodePath(repo, base, headSha(repo))).toEqual(ok(path));
  });
});

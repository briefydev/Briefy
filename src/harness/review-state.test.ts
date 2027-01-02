import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { taskIn } from '../memory/store.js';
import { bootHarness, filedTask, reportDone } from './fixture.js';
import { reviewRead } from './findings.js';
import { reviewRef } from './review-fixture.js';
import { createReview } from './review.js';
import * as results from './results.js';
import * as branchDiff from './branch-diff.js';
import { commitFiles, gitSync, until, workedCheckout } from '../workers/fixture.js';
import { rmSync } from 'node:fs';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import { atReviewedHead, decidedBlock, reviewHead } from './review-state.js';
import { createBus } from '../core/events.js';
import { createCurator } from '../memory/curator.js';
import { emptyReport } from '../workers/report.js';
import { SMALL_CHANGE_LINES } from './review-size.js';
import { lockedBranch } from '../workers/head-fixture.js';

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

type Loop = Parameters<typeof createReview>[0];
/** The review loop on `h`'s store and bus in `/r`, its verdicts saved: the rest is the case's own. */
const loopOn = (h: Pick<ReturnType<typeof bootHarness>, 'store' | 'bus'>, more: Omit<Loop, 'store' | 'bus' | 'repo' | 'saved' | 'save'>): ReturnType<typeof createReview> =>
  createReview({ store: h.store, bus: h.bus, repo: '/r', saved: 'on', save: () => Promise.resolve(), ...more });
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
    const makeLoop = () => loopOn(h, {
      reviewerFor: () => 'review-cli:model-b',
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

      // The user can request another pass; a new daemon adopts its queued row.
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
    // The change's size picks the road (`review-size.ts depthOf`): past the quick read's lines a session, within them one call.
    let lines = SMALL_CHANGE_LINES + 1;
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
      text: '+new work', files: [{ file: 'src/a.ts', added: lines, removed: 0 }], shown: 1, base: reviewRef('base'), head,
    })));
    const target = filedTask(h, 'resolve the merge conflicts', {
      branch: 'resolution-ref', base: reviewRef('base'), adapter: 'writer-cli', model: 'model-a',
    });
    const started: string[] = [];
    const loop = loopOn(h, {
      reviewerFor: () => 'review-cli:model-b',
      // The one call is a short reviewer job, held as its worker would hold it; the sessions are the case's own to end.
      start: (id, line) => {
        if (!line.includes(SHORT_REVIEW)) { started.push(id); return; }
        entered.resolve(undefined);
        void release.promise.then(() => {
          h.store.updateTask(id, { adapter: 'review-cli', model: 'model-b', report: JSON.stringify({ kind: 'report', summary: 'reviewed', notes: '{"findings":[]}' }) });
          reportDone(h, id);
        });
      },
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
        lines = road === 'one-call' ? 1 : SMALL_CHANGE_LINES + 1;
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
      lines = SMALL_CHANGE_LINES + 1;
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
    const stale = vi.fn(), publish = vi.fn();
    await atReviewedHead('/r', { branch: 'task-ref', worktree: null }, { head: undefined, publish, stale });
    expect([stale.mock.calls, publish.mock.calls]).toEqual([[['the review has no immutable input head; ask again for the current work']], []]);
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
});

describe('what a quick review is told the repo decided', () => {
  it('each decision in the reviewed task’s own goal, with its numbers, and nothing where none was made', () => {
    const h = bootHarness();
    const [own, other] = ['own', 'other'].map((label) => { const made = h.store.addGoal(label); if (!made.ok) throw made.error; return made.value; });
    const id = filedTask(h, 'tighten the pitch', { repo: '/r', goalId: own ?? null });
    const row = taskIn(h.store, id);
    if (row === undefined) throw new Error('missing task');
    expect(decidedBlock({ store: h.store, repo: '/r' }, row)).toBe('');
    const keep = (text: string, why: string, tags?: string[]): void => { expect(createCurator(h.store, createBus(), '/r').propose({ text, why, kind: 'decision', source: 'test', ...(tags === undefined ? {} : { tags }) }).ok).toBe(true); };
    keep('PITCH = 3 over PITCH = 2', 'pitch 2 fails 22 of 27 captures (E44, 2026-09-17)');
    keep('PITCH = 5 over PITCH = 4', 'pitch 4 fails 9 of 27 captures (E44, 2026-09-17)', [`goal:${other ?? ''}`]);
    const said = decidedBlock({ store: h.store, repo: '/r' }, row);
    expect(said).toContain('- decided: PITCH = 3 over PITCH = 2 — why: pitch 2 fails 22 of 27 captures');
    expect(said).not.toContain('PITCH = 5');
    // A review of the user's own work is told of the decisions they keep, and not of another sender's.
    h.store.insertMemory({ text: 'PITCH = 7 over PITCH = 6', kind: 'decision', source: 'turn:t1', repo: '/r', owner: true });
    const ofOwn = decidedBlock({ store: h.store, repo: '/r', ownContext: (each) => each === id }, row);
    expect([ofOwn.includes('PITCH = 7'), ofOwn.includes('PITCH = 3')]).toEqual([true, false]);
  });
});

describe('the head a review reads', () => {
  it('is none where the branch did not take the checkout’s last commit, and the branch’s where the checkout is gone', async () => {
    const { repo, w } = await workedCheckout();
    await commitFiles(w.path, { 'a.txt': 'work\n' }, 'work');
    const lock = lockedBranch(w.path, w.branch), row = { branch: w.branch, worktree: w.path }, read = await reviewHead(repo, row);
    expect(read.ok ? '' : read.error.startsWith(`${w.branch} did not take the checkout's last commit (`)).toBe(true);
    rmSync(lock);
    rmSync(w.path, { recursive: true, force: true });
    expect(await reviewHead(repo, row)).toEqual(ok(gitSync(repo, ['rev-parse', w.branch])));
  });
});

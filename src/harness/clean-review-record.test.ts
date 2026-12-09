import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeDone } from './completion-fixture.js';
import { ok } from '../core/result.js';
import { createDisposition } from './disposition.js';
import * as checks from './checks.js';
import * as queue from './merge-queue.js';
import * as landing from './lands-on.js';
import { createReview } from './review.js';
import * as recheck from './recheck.js';
import { emptyReport } from '../workers/report.js';
import { commitFiles } from '../workers/fixture.js';
import { board, git, readyTask } from './task-fixture.js';
import { cachedCleanReviewHold, cachedPublicationReviewHold, publicationReviewBasis } from './clean-review-record.js';
import { reviewRead } from './findings.js';
import * as resultCalls from './results.js';
import { clearCarried } from './results.js';
import * as proof from './prove.js';
import { CLEAN_REVIEWER as BY, certifyCleanReview, cleanReviewRecord, startedJob } from './review-fixture.js';
import { endLeftShortJobs, fileReviewTask } from './review-session.js';

afterEach(() => { vi.restoreAllMocks(); });
const fixture = async (kind: 'code' | 'docs' = 'code') => {
  const w = await readyTask();
  await commitFiles(w.path, kind === 'code' ? { 'src/half.mjs': 'export const half = n => n / 2;\n' } : { 'README.md': 'usage\n' }, 'change');
  return cleanReviewRecord(w);
};
const expectHeld = async (w: Awaited<ReturnType<typeof fixture>>): Promise<void> => {
  expect(await cachedCleanReviewHold(w.store, w.repo, w.row)).toContain('no current executed');
};

describe('current evidence for stored clean code reviews', () => {
  it('holds historical clean code records at cache and delivery readers without buying proof', async () => {
    const w = await fixture();
    const ran = vi.spyOn(proof, 'proveClean');
    try {
      await expectHeld(w);
      expect(await reviewRead(w.store, w.repo, w.id, undefined)).toBeNull();
      expect(await clearCarried({ store: w.store }, w.repo, { id: w.id, kind: 'task', branch: w.row.branch ?? '' })).toMatchObject([{ id: w.id, unread: true }]);
      expect(ran).toHaveBeenCalledTimes(0);
    } finally { w.store.close(); }
  });

  it('reuses exact current executed evidence and holds steering that makes it stale', async () => {
    const w = await fixture();
    try {
      await certifyCleanReview(w);
      expect(await cachedCleanReviewHold(w.store, w.repo, w.row)).toBeNull();
      expect(await reviewRead(w.store, w.repo, w.id, undefined)).toMatchObject({ ok: true });
      expect(w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'preserve zero too', seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
      await expectHeld(w);
    } finally { w.store.close(); }
  });

  it('docs keeps its explicitly weaker execution contract', async () => {
    const w = await fixture('docs');
    try {
      expect(await cachedCleanReviewHold(w.store, w.repo, w.row)).toBeNull();
    } finally { w.store.close(); }
  });

  // A clean review with no check receipt is Briefy's own proof missing, said as a note: it no longer holds the merge.
  it('merges a clean review that has no check receipt', async () => {
    const w = await fixture();
    w.store.updateTask(w.id, { adapter: 'raw-openai', model: 'model-a' });
    vi.spyOn(checks, 'vouchingFor').mockResolvedValue(1);
    vi.spyOn(queue, 'queueOf').mockResolvedValue({ ref: null, waiting: null });
    vi.spyOn(landing, 'landingOf').mockResolvedValue(ok('main'));
    const merged = Promise.withResolvers<undefined>(), merge = vi.fn(() => { merged.resolve(undefined); return Promise.resolve(ok('merged')); });
    expect(w.store.appendEvent({ type: 'task.reviewed', taskId: w.id, reviewTaskId: '', adapter: BY, blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
    const loop = createDisposition({ ...w.d, cwd: w.repo, profile: () => 'full-auto', merge });
    try {
      await merged.promise;
      expect(merge).toHaveBeenCalledTimes(1);
    } finally { loop.stop(); w.store.close(); }
  });

  const ADDED = { path: 'src/half.mjs', line: 1, severity: 'must-fix', claim: 'the fix rounds an odd half away' };
  const HAD = { ...ADDED, claim: 'what the fix settled' };
  /** A fix lands on a reviewed task and its re-check answers `result`; `landed` waits for the loop's word on it. */
  const rechecked = async (result: (tip: string) => Awaited<ReturnType<typeof recheck.recheckFix>>) => {
    const w = await fixture();
    w.store.updateTask(w.id, { reviewFindings: JSON.stringify([HAD]) });
    const made = w.store.addTask('fix the earlier work', 'implement');
    if (!made.ok) throw made.error;
    const fix = made.value;
    expect(fakeDone(w.store, fix, { reviewOf: w.id, branch: w.row.branch, base: w.row.base, adapter: 'writer-cli', model: 'model-a', report: JSON.stringify(emptyReport()) }).ok).toBe(true);
    const checked = vi.spyOn(recheck, 'recheckFix').mockResolvedValue(result(w.head));
    const said: unknown[] = [], started = vi.fn();
    let done = Promise.withResolvers<undefined>();
    const loop = createReview({ ...w.d, start: started, saved: 'on', save: () => Promise.resolve(), reviewerFor: () => BY, settled: () => { done.resolve(undefined); } });
    w.d.bus.subscribe((event) => {
      if (event.type !== 'task.reviewed') return;
      said.push({ blocking: event.blocking, fixTaskId: event.fixTaskId });
      expect(w.store.appendEvent(event).ok).toBe(true);
    });
    const spoken = async (act: () => void): Promise<void> => {
      done = Promise.withResolvers<undefined>();
      act();
      await done.promise;
    };
    const landed = () => spoken(() => {
      w.d.bus.emit({ type: 'task.done', taskId: fix, reviewOf: w.id, summary: 'fixed', confidence: 1, workerId: 'fixer', kept: { facts: 0, decisions: 0 }, branch: w.row.branch ?? '', firstDone: false });
    });
    return { w, fix, checked, said, started, loop, landed, spoken };
  };
  const PROOF_FAILED = 'proof writer: the prover hit its limit';
  // The second: only the proof failed, so the task took the fix and its verdict is what the re-check said of that commit.
  // The third: the proof is held, so there is no verdict yet and the row says it is unread, what stood still on it.
  it.each([
    { result: () => ({ found: [], by: BY, why: 'the fix could not be taken', head: '' }), record: () => ({ review: { state: 'failed' } }), verdicts: [] },
    { result: (tip: string) => ({ found: [ADDED], by: BY, why: PROOF_FAILED, head: tip, rootHead: tip }), record: (tip: string) => ({ review: { state: 'reviewed', blocking: 1, upTo: tip }, reviewFindings: JSON.stringify([ADDED]) }), verdicts: [{ blocking: 1, fixTaskId: '' }] },
    { result: () => ({ found: [HAD], by: BY, why: 'proof writer: review refused: held', head: '', held: true as const }), record: () => ({ review: { state: 'failed' }, reviewFindings: JSON.stringify([HAD]) }), verdicts: [] },
  ])('keeps an unsettled recheck unread or standing, never clean', async ({ result, record, verdicts }) => {
    const { w, said, started, loop, landed } = await rechecked(result);
    try {
      await landed();
      expect(board(w.store, w.id)).toMatchObject(record(w.head));
      expect([said, started.mock.calls]).toEqual([verdicts, []]);
    } finally { await loop.drain(); w.store.close(); }
  });

  it.each([PROOF_FAILED, 'the branch changed after this review was requested'])('publishes no second verdict when an answered re-check is asked again unsettled: %s', async (why) => {
    const { w, fix, checked, said, loop, landed, spoken } = await rechecked((tip) => ({ found: [ADDED], by: BY, why: PROOF_FAILED, head: tip, rootHead: tip }));
    const of = board(w.store, fix);
    if (of === undefined) throw new Error('missing fix');
    const job = fileReviewTask({ ...w.d, start: () => undefined }, 'Re-check the saved fix.\n\nThis is a short reviewer job. Read only the supplied evidence.', 'review', { of, inputState: { head: w.head, answer: 'findings' }, persist: true, against: 'writer-cli:model-a' });
    if (!job.ok) throw new Error(job.error);
    startedJob(w.store, job.value);
    try {
      await landed();
      checked.mockResolvedValue({ found: [HAD], by: BY, why, head: '' });
      const [request] = endLeftShortJobs(w.store, w.d.bus);
      if (request === undefined) throw new Error('no saved re-check');
      await spoken(() => { expect(loop.recover(request).ok).toBe(true); });
      expect(checked).toHaveBeenCalledTimes(2);
      expect(said).toEqual([{ blocking: 1, fixTaskId: '' }]);
      expect(board(w.store, w.id)).toMatchObject({ review: { state: 'reviewed', blocking: 1, upTo: w.head }, reviewFindings: JSON.stringify([ADDED]) });
    } finally { await loop.drain(); w.store.close(); }
  });

  it('uses the same proof at publication and fingerprints later receipt invalidation', async () => {
    const w = await fixture();
    try {
      const at = { workId: w.id, head: w.head, evidence: undefined };
      expect(await cachedPublicationReviewHold(w.store, w.repo, at)).toContain('no current executed');
      await certifyCleanReview(w);
      expect(await cachedPublicationReviewHold(w.store, w.repo, at)).toBeNull();
      const before = publicationReviewBasis(w.store, at);
      w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'also preserve empty inputs', seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() });
      expect(publicationReviewBasis(w.store, at)).not.toBe(before);
      expect(await cachedPublicationReviewHold(w.store, w.repo, at)).toContain('no current executed');
    } finally { w.store.close(); }
  });

  it('checks claimed clean goal parts by their actual change, even when task metadata would waive review', async () => {
    const w = await fixture();
    try {
      const goal = w.store.addGoal('deliver the change');
      if (!goal.ok) throw goal.error;
      expect(w.store.updateGoal(goal.value, { repo: w.repo }).ok).toBe(true);
      expect(w.store.updateTask(w.id, { goalId: goal.value, brief: 'update README', report: JSON.stringify(emptyReport({ changes: [] })) }).ok).toBe(true);
      expect(await cachedPublicationReviewHold(w.store, w.repo, { workId: goal.value, head: w.head, evidence: undefined })).toContain('no current executed');
    } finally { w.store.close(); }
  });

  it.each(['base', 'owner', 'stop', 'steering', 'review'] as const)('holds a %s change while a historical prose diff is classified', async (kind) => {
    const w = await fixture('docs');
    const reached = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
    const readGit = resultCalls.git;
    vi.spyOn(resultCalls, 'git').mockImplementation(async (repo, args) => {
      if (args[0] === 'diff' && args.includes('--name-only') && args.includes(w.head)) { reached.resolve(undefined); await release.promise; }
      return readGit(repo, args);
    });
    const ran = vi.spyOn(proof, 'proveClean');
    const reading = cachedCleanReviewHold(w.store, w.repo, w.row);
    try {
      await reached.promise;
      if (kind === 'base') {
        await commitFiles(w.repo, { 'src/other.mjs': 'export const other = 1;\n' }, 'independent owner code');
        expect(w.store.updateTask(w.id, { base: git(w.repo, ['rev-parse', 'HEAD']).trim() }).ok).toBe(true);
      } else if (kind === 'owner') expect(w.store.updateTask(w.id, { ownerRevision: (w.row.ownerRevision ?? 0) + 1, ownerToken: 'successor' }).ok).toBe(true);
      else if (kind === 'stop') expect(w.store.updateTask(w.id, { stopRevision: (w.row.stopRevision ?? 0) + 1, stopReason: 'stopped by owner' }).ok).toBe(true);
      else if (kind === 'review') expect(w.store.updateTask(w.id, { review: { state: 'failed', blocking: 0, other: 0, confidence: null, upTo: '' } }).ok).toBe(true);
      else expect(w.store.appendEvent({ type: 'task.told', taskId: w.id, text: 'preserve a new case', seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
      release.resolve(undefined);
      expect(await reading).toContain('no current executed');
      expect(ran).toHaveBeenCalledTimes(0);
    } finally { release.resolve(undefined); await reading; w.store.close(); }
  });

  it('never treats an undisplayed lockfile change as prose', async () => {
    const w = await fixture('docs');
    try {
      await commitFiles(w.path, { 'package-lock.json': '{"lockfileVersion":3}\n' }, 'change lock');
      await expectHeld(w);
    } finally { w.store.close(); }
  });
});

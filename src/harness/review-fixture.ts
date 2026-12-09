import { createHash } from 'node:crypto';
// Review-family tests exercise the real task filing and completion path without a signed-in CLI.
import { DEFAULT_CONFIG, type OwnCallsWord } from '../core/config.js';
import type { Mode } from '../core/intent.js';
import { ok } from '../core/result.js';
import type { Rung } from './ladder.js';
import { recordedHarness, reportDone } from './fixture.js';
import type { ReviewerJob } from './review-session.js';
import type { Store, TaskRow } from '../memory/store.js';
import { expect, vi, type MockInstance } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { attempt } from '../core/result.js';
import * as checkLane from './check-lane.js';
import * as proof from './prove.js';
import { captureReviewInput, cleanReviewCheck } from './clean-review.js';
import { createBus } from '../core/events.js';
import { board, git, type Ready } from './task-fixture.js';
import type { ReviewCheck } from '../workers/review-check.js';

const GIT_SHA_LENGTH = 40;
/** Immutable identities for Git-stubbed review fixtures; actual check execution still uses real commits. */
export const reviewRef = (label: string): string => createHash('sha256').update(label).digest('hex').slice(0, GIT_SHA_LENGTH);

type Started = { readonly id: string; readonly line: string; readonly mode: Mode; readonly against: string; readonly from: string };
type ReviewHarness = { readonly h: ReturnType<typeof recordedHarness>; readonly job: ReviewerJob & Required<Pick<ReviewerJob, 'session'>>; readonly rung: Rung; readonly starts: readonly Started[]; readonly asked: readonly string[] };
type AnswerPlace = 'notes' | 'summary' | 'earlier';
const placedAnswer = (h: ReviewHarness['h'], id: string, text: string, place: AnswerPlace) => {
  if (place === 'earlier') {
    const split = 12;
    for (const part of ['{"progress":"reading"}\n', text.slice(0, split), text.slice(split)]) h.bus.emit({ type: 'worker.text', taskId: id, workerId: 'reviewer', text: part });
  }
  return { kind: 'report', summary: place === 'summary' ? text : 'reviewed', notes: place === 'notes' ? text : place === 'earlier' ? 'The test was in my previous message as JSON.' : '' };
};
export const reviewerHarness = (o: { readonly word: OwnCallsWord; readonly answer: string | ((prompt: string) => string); readonly answerIn?: AnswerPlace; readonly failure?: string; readonly model?: string; readonly reviewer?: string }): ReviewHarness => {
  const h = recordedHarness();
  const starts: Started[] = [];
  const asked: string[] = [];
  const answer = (prompt: string): string => typeof o.answer === 'string' ? o.answer : o.answer(prompt);
  const rung: Rung = { name: 'review-cli:model-b', ask: (prompt) => { asked.push(prompt); return Promise.resolve(ok(answer(prompt))); } };
  const job: ReviewHarness['job'] = {
    folder: '/r',
    config: () => ({ ...DEFAULT_CONFIG, ownCalls: { '/r': o.word } }),
    wrote: 'writer-cli:model-a',
    session: {
      store: h.store, bus: h.bus,
      reviewerFor: () => o.reviewer ?? 'review-cli:model-b',
      start: (id, line, mode, opts) => {
        starts.push({ id, line, mode, against: opts?.against ?? '', from: opts?.from ?? '' });
        if (o.failure !== undefined) { h.bus.emit({ type: 'task.failed', taskId: id, message: o.failure }); return; }
        h.store.updateTask(id, { adapter: 'review-cli', model: o.model ?? 'model-b', report: JSON.stringify(placedAnswer(h, id, answer(line), o.answerIn ?? 'notes')) });
        reportDone(h, id);
      },
    },
  };
  return { h, job, rung, starts, asked };
};

/** Assert real recorded calls and every filed session's role and writer exclusion in one place. */
export const assertReviewRoute = (r: ReviewHarness, word: OwnCallsWord, count: number, prompt?: string): void => {
  expect(r.asked).toHaveLength(word === 'off' ? count : 0);
  expect(r.starts).toHaveLength(word === 'on' ? count : 0);
  expect(r.starts.map((s) => [s.mode, s.against])).toEqual(Array.from({ length: word === 'on' ? count : 0 }, () => ['review', 'writer-cli:model-a']));
  if (prompt !== undefined) expect(word === 'on' ? r.starts[0]?.line : r.asked[0]).toContain(prompt);
};

/** A short job a worker had when the daemon stopped: a restart ends and replays only these; one no worker took is kept. */
export const startedJob = (store: Store, id: string): void => { store.updateTask(id, { state: 'running', workerId: 'lost-worker' }); };

/** A real newly written assertion; only its child-process boundary is replaced to avoid nested host jails. */
export const executedReviewCheck = (expression: string): { readonly ran: MockInstance<typeof checkLane.runCheck>; readonly answer: string; readonly check: ReviewCheck } => {
  const test = { file: 'proof/independent-review.cjs', content: `const assert = require('node:assert/strict');\n${expression}\n`, run: 'node proof/independent-review.cjs' };
  const ran = vi.spyOn(checkLane, 'runCheck').mockImplementation((cwd, jailed) => {
    expect(jailed.args.at(-1)).toBe(test.run);
    const path = join(cwd, test.file);
    const require = createRequire(path);
    const result = attempt(() => { runInNewContext(readFileSync(path, 'utf8'), { require }); });
    return Promise.resolve({ exit: result.ok ? 0 : 1, stdout: `${result.ok ? 'assertion passed' : result.error.message}\nbriefy-test-ran ${test.file}\nTests 1 ${result.ok ? 'passed' : 'failed'}`, stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
  });
  return { ran, answer: JSON.stringify({ tests: [{ n: 1, ...test }] }), check: test };
};

type CleanReviewRecord = Ready & { readonly head: string; readonly row: TaskRow; readonly d: Pick<Ready, 'store' | 'repo'> & { readonly bus: ReturnType<typeof createBus> } };

/** A clean code review on record at the worktree's tip, written by model-a and read by model-b. */
export const cleanReviewRecord = (w: Ready): CleanReviewRecord => {
  w.store.updateTask(w.id, { adapter: 'writer-cli', model: 'model-a' });
  const head = git(w.path, ['rev-parse', 'HEAD']).trim();
  w.store.updateTask(w.id, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } });
  const row = board(w.store, w.id);
  if (row === undefined) throw new Error('missing task');
  return { ...w, head, row, d: { store: w.store, repo: w.repo, bus: createBus() } };
};
export const CLEAN_REVIEWER = 'review-cli:model-b';
/** The receipt of one passing executed check of `row` at `head`, made through admission (`cleanReviewCheck`) as a
 *  clean verdict's is (decision 23); only the proof execution boundary is supplied by this fixture. */
export const passedCheckReceipt = async (d: Pick<Ready, 'store' | 'repo'> & { readonly bus: ReturnType<typeof createBus> }, row: TaskRow, at: { readonly head: string; readonly by: string }): Promise<string> => {
  vi.spyOn(proof, 'proveClean').mockResolvedValue({ by: at.by, proof: { claim: { path: 'src/half.mjs', line: 1, claim: 'half', suggestion: '' }, verdict: 'passed', test: { n: 1, file: 'proof/half.test.mjs', content: 'assert.equal(half(6),3)', run: 'test proof/half.test.mjs' }, evidence: 'Tests 1 passed' } });
  const result = await cleanReviewCheck(d, { input: captureReviewInput(d, row), row, head: at.head, by: at.by, job: { folder: d.repo, config: () => DEFAULT_CONFIG } });
  if (!result.ok || typeof result.value !== 'string') throw new Error(`missing test receipt: ${result.ok ? 'no receipt' : result.error}`);
  return result.value;
};
/** Seed a current receipt through admission, and the clean verdict that carries it. */
export const certifyCleanReview = async (w: ReturnType<typeof cleanReviewRecord>): Promise<void> => {
  const receipt = await passedCheckReceipt(w.d, w.row, { head: w.head, by: CLEAN_REVIEWER });
  expect(w.store.appendEvent({ type: 'task.reviewed', taskId: w.id, reviewTaskId: '', adapter: CLEAN_REVIEWER, blockers: 0, blocking: 0, fixTaskId: '', findings: [], checkReceipt: receipt, seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
};

import { createHash } from 'node:crypto';
// Review-family tests exercise the real task filing and completion path without a signed-in CLI.
import type { Mode } from '../core/intent.js';
import { recordedHarness, reportDone, type TestHarness } from './fixture.js';
import type { StartTask } from '../tools/types.js';
import { SHORT_REVIEW } from '../memory/short-jobs.js';
import type { ReviewerJob } from './review-session.js';
import type { Store, TaskRow } from '../memory/store.js';
import { expect, vi, type MockInstance } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { attempt } from '../core/result.js';
import * as checkLane from './check-lane.js';
import { board, git, type Ready } from './task-fixture.js';
import type { ReviewCheck } from '../workers/review-check.js';

const GIT_SHA_LENGTH = 40;
/** Immutable identities for Git-stubbed review fixtures; actual check execution still uses real commits. */
export const reviewRef = (label: string): string => createHash('sha256').update(label).digest('hex').slice(0, GIT_SHA_LENGTH);

type Started = { readonly id: string; readonly line: string; readonly mode: Mode; readonly against: string; readonly from: string };
type ReviewHarness = { readonly h: ReturnType<typeof recordedHarness>; readonly job: ReviewerJob & Required<Pick<ReviewerJob, 'session'>>; readonly starts: readonly Started[] };
type AnswerPlace = 'notes' | 'summary' | 'earlier';
const placedAnswer = (h: TestHarness, id: string, text: string, place: AnswerPlace): unknown => {
  // A whole report is the reviewer's answer as it is; anything else is the text of one.
  if (text.startsWith('{"kind":"report"')) return JSON.parse(text);
  if (place === 'earlier') {
    const split = 12;
    for (const part of ['{"progress":"reading"}\n', text.slice(0, split), text.slice(split)]) h.bus.emit({ type: 'worker.text', taskId: id, workerId: 'reviewer', text: part });
  }
  return { kind: 'report', summary: place === 'summary' ? text : 'reviewed', notes: place === 'notes' ? text : place === 'earlier' ? 'The test was in my previous message as JSON.' : '' };
};
/** The reviewer's worker finishing one job on `h`, its answer where its report puts it. */
const answered = (h: TestHarness, id: string, text: string, o: { readonly model?: string | undefined; readonly place?: AnswerPlace | undefined } = {}): void => {
  h.store.updateTask(id, { adapter: 'review-cli', model: o.model ?? 'model-b', report: JSON.stringify(placedAnswer(h, id, text, o.place ?? 'notes')) });
  reportDone(h, id);
};
/** A start that answers each short reviewer job on `h` with `answer` of its brief, and hands every other start — a
 *  full review session among them — to `rest`. */
export const answeringReviews = (h: TestHarness, answer: (line: string) => string, rest: StartTask = () => undefined): StartTask => (id, line, mode, opts) => {
  if (mode === 'review' && line.includes(SHORT_REVIEW)) answered(h, id, answer(line));
  else rest(id, line, mode, opts);
};
export const reviewerHarness = (o: { readonly answer: string | ((prompt: string) => string); readonly answerIn?: AnswerPlace; readonly failure?: string; readonly model?: string; readonly reviewer?: string }): ReviewHarness => {
  const h = recordedHarness();
  const starts: Started[] = [];
  const answer = (prompt: string): string => typeof o.answer === 'string' ? o.answer : o.answer(prompt);
  const job: ReviewHarness['job'] = {
    wrote: 'writer-cli:model-a',
    session: {
      store: h.store, bus: h.bus,
      reviewerFor: () => o.reviewer ?? 'review-cli:model-b',
      start: (id, line, mode, opts) => {
        starts.push({ id, line, mode, against: opts?.against ?? '', from: opts?.from ?? '' });
        if (o.failure !== undefined) { h.bus.emit({ type: 'task.failed', taskId: id, message: o.failure }); return; }
        answered(h, id, answer(line), { model: o.model, place: o.answerIn });
      },
    },
  };
  return { h, job, starts };
};

/** Assert every filed session's role and writer exclusion in one place. */
export const assertReviewRoute = (r: ReviewHarness, count: number, prompt?: string): void => {
  expect(r.starts.map((s) => [s.mode, s.against])).toEqual(Array.from({ length: count }, () => ['review', 'writer-cli:model-a']));
  if (prompt !== undefined) expect(r.starts[0]?.line).toContain(prompt);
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

type CleanReviewRecord = Ready & { readonly head: string; readonly row: TaskRow };

/** A clean code review on record at the worktree's tip, written by model-a and read by model-b. */
export const cleanReviewRecord = (w: Ready): CleanReviewRecord => {
  w.store.updateTask(w.id, { adapter: 'writer-cli', model: 'model-a' });
  const head = git(w.path, ['rev-parse', 'HEAD']).trim();
  w.store.updateTask(w.id, { reviewFindings: '[]', review: { state: 'reviewed', blocking: 0, other: 0, confidence: 1, upTo: head } });
  const row = board(w.store, w.id);
  if (row === undefined) throw new Error('missing task');
  return { ...w, head, row };
};
/** The clean verdict on that record, by model-b. */
export const recordCleanVerdict = (w: CleanReviewRecord): void => {
  expect(w.store.appendEvent({ type: 'task.reviewed', taskId: w.id, reviewTaskId: '', adapter: 'review-cli:model-b', blockers: 0, blocking: 0, fixTaskId: '', findings: [], seq: w.store.lastSeq() + 1, repo: w.repo, at: Date.now() }).ok).toBe(true);
};

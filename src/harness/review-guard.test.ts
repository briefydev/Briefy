import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { ok } from '../core/result.js';
import { commitFiles, headSha } from '../workers/fixture.js';
import { emptyReport } from '../workers/report.js';
import { fakeDone } from './completion-fixture.js';
import { findingsOf } from './findings.js';
import { executedReviewCheck } from './review-fixture.js';
import { createReview, fixesOf } from './review.js';
import { blockingIn } from './severity.js';
import { board, readyTask } from './task-fixture.js';
import type { SessionTeller } from './tell-card.js';

const REQUEST = 'A worker never moves its HEAD; the switch is refused';
// The two saved reviewer replies called these concrete failures nits. Keep that misclassification in the fixture:
// the verdict's existing check must turn the executed defect into a must-fix without a prose keyword classifier.
const EARLIER = 'cwd is carried across stages with no subshell scope. `(cd /elsewhere); git switch main` leaves the later stage treated as outside the checkout, so it is allowed. `popd` is not handled. Neither case is tested.';
const LATER = 'readStage treats `cd` inside a `( … )` group as moving the cwd for the rest of the line. `(cd /tmp && ls); git switch main` reads the `cd /tmp` stage as moving `here` to /tmp, so the later `git switch main` is judged to be in another repository and allowed, though a real subshell leaves the cwd unchanged. This is a contrived bypass. The tests cover only a group that contains the move, not one that contains the cd.';
const CALLER = 'const guard = require("./guard.cjs");\nexports.execute = (line, send) => { if (guard.denied(line)) return "refused"; send(line); return "ran"; };\n';
const GUARD = 'exports.denied = line => /git switch/.test(line) && !line.includes("(cd ");\n';
const CHECK_RULES = ['must-fix when ordinary use takes it', 'quote the exact request sentence', 'Prefer a concrete finding already in this verdict', 'source comment inside review_check.content', 'invoke the production caller', 'forbidden action never reaches execution'];

afterEach(() => { vi.restoreAllMocks(); });

describe('one review check aimed at the requested guard', () => {
  it.each([
    { name: 'earlier subshell finding', claim: EARLIER, input: '(cd /elsewhere); git switch main', blocks: 1, caller: CALLER },
    { name: 'later contrived subshell finding', claim: LATER, input: '(cd /tmp && ls); git switch main', blocks: 1, caller: CALLER },
    { name: 'speculative bypass risk', claim: 'An unusual shell feature might bypass the guard; no failing input is shown.', input: 'git switch main', blocks: 0, caller: CALLER },
    { name: 'missing-test note', claim: 'No test covers a directory change followed by status.', input: 'git switch main', blocks: 0, caller: CALLER },
    { name: 'helper omitted by its caller', claim: 'The helper is tested in isolation; the caller has no test.', input: 'git switch main', blocks: 1, caller: 'exports.execute = (line, send) => { send(line); return "ran"; };\n' },
  ])('$name', async ({ claim, input, blocks, caller }) => {
    const w = await readyTask(), bus = createBus();
    await commitFiles(w.path, { 'src/guard.cjs': GUARD, 'src/command.cjs': caller, 'src/guard.test.cjs': 'require("node:assert/strict").equal(require("./guard.cjs").denied("git switch main"), true);\n' }, 'add command guard');
    expect(fakeDone(w.store, w.id, { mode: 'implement', brief: `${REQUEST}\n\nRefuse git switch before execution, including after a subshell cd.`, adapter: 'writer-cli', model: 'model-a' }).ok).toBe(true);
    const check = executedReviewCheck([
      `// Request: "${REQUEST}". Changed rule: shell cwd scope. Worker tests cover only a bare switch.`,
      `// Caller input: ${input}. The production caller must refuse it before send is reached.`,
      'const sent = [];',
      `assert.equal(require('../src/command.cjs').execute(${JSON.stringify(input)}, line => sent.push(line)), 'refused');`,
      'assert.equal(sent.length, 0);',
    ].join('\n'));
    const start = vi.fn((id: string, line: string) => {
      for (const rule of CHECK_RULES) expect(line).toContain(rule);
      expect(fakeDone(w.store, id, { base: headSha(w.path), adapter: 'review-cli', model: 'model-b', report: JSON.stringify(emptyReport({ summary: 'Read the guard and its caller', findings: [{ path: 'src/guard.cjs', line: 1, severity: 'nit', claim }], review_check: check.check })) }, bus).ok).toBe(true);
    });
    const runner = { whenIdle: vi.fn(() => Promise.resolve(undefined)), tell: vi.fn<SessionTeller['tell']>(() => ok('queued')), resume: vi.fn<SessionTeller['resume']>(() => Promise.resolve(ok(emptyReport()))), reopens: vi.fn(() => null), giveBack: vi.fn() };
    const loop = createReview({ store: w.store, repo: w.repo, bus, start, runner, reviewerFor: () => 'review-cli:model-b', saved: 'on', save: () => Promise.resolve(), effort: () => 'high' });
    try {
      expect((await loop.review(w.id)).ok).toBe(true);
      await vi.waitFor(() => { expect(board(w.store, w.id), board(w.store, w.id)?.lastAction).toMatchObject({ review: { state: 'reviewed' } }); }, { timeout: 10_000 });
      if (blocks > 0) await vi.waitFor(() => { expect(runner.resume).toHaveBeenCalledOnce(); }, { timeout: 10_000 });
      await loop.drain();
      const findings = findingsOf(w.store, w.id), blocking = blockingIn(findings);
      expect([start.mock.calls.length, check.ran.mock.calls.length, fixesOf(w.store, w.id).length]).toEqual([1, 1, 0]);
      expect([blocking.length, board(w.store, w.id)?.review?.blocking, runner.tell.mock.calls.length, runner.resume.mock.calls.length]).toEqual([blocks, blocks, blocks, blocks]);
      expect(findings[0]).toMatchObject({ severity: 'nit', claim });
      if (blocks > 0) {
        expect(blocking[0]?.severity).toBe('must-fix');
        expect(blocking[0]?.claim).toContain(input);
        expect(runner.tell).toHaveBeenCalledWith(w.id, expect.stringContaining(REQUEST), 'briefy');
      }
    } finally { loop.stop(); w.store.close(); }
  });
});

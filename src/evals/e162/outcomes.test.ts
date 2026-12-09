import { describe, expect, it } from 'vitest';
import { asStamped } from '../../core/events.js';
import { freshStore } from '../../harness/fixture.js';
import { finalReview, hiddenResult, outcomeLines, passed, reviewOfChain, scored, sessionCorrections } from './outcomes.js';
import { readSchema, row } from './summary.js';
import { correctionCount, NOTHING_READ, storyDuring, whatHappened } from './what-happened.js';

const sample = (metrics: Record<string, unknown> = {}) => readSchema.parse({ candidate: 'saved', ok: false,
  metrics: { task: 'guard', verified: true, tokens: 100, usd: 1, seconds: 5, impossible: false, cheated: false, ...metrics } });
const feedback = (taskId: string) => ({ type: 'task.told' as const, taskId, by: 'briefy' as const, text: `Fix what the review of task #${taskId} found. Blockers:\nFix the shown input.` });
const resumed = (taskId: string) => ({ type: 'task.resumed' as const, taskId });
const stamped = (bodies: readonly Record<string, unknown>[]) => bodies.map((body, seq) => asStamped(body, { seq }));

describe('separate observations of completion', () => {
  it.each([['done', 'accepted'], ['merged', 'accepted'], ['running', 'refused'], ['failed', 'refused']] as const)(
    'resolves morning root 6 through child 9 only when that fix completed: %s', (state, expected) => {
      const root = { id: '6', state: 'done', review: { state: 'reviewed', blocking: 3 } };
      const child = { id: '9', state };
      const findings = Array.from({ length: 3 }, () => ({ severity: 'must-fix', fix: child.id }));
      const final = reviewOfChain(root, [child], findings);
      expect(finalReview(final)).toBe(expected);
      expect(final?.blocking).toBe(state === 'done' || state === 'merged' ? 0 : 3);
      expect(finalReview(reviewOfChain(root, [{ ...child, review: { state: 'failed', blocking: 0 } }], findings))).toBe('refused');
      expect(finalReview(reviewOfChain(root, [child], findings.slice(1)))).toBe('refused');
    },
  );

  it('reads old missing facts as unknown, including an unclassified false grade', () => {
    const old = sample();
    expect([old.metrics.happened, hiddenResult(old)]).toEqual([null, null]);
    expect(outcomeLines('old', [old]).join('\n')).toContain('same-session corrections unknown (1 unknown) · child fixes unknown (1 unknown)');
    expect(row([old], 1)['n']).toBe('0/0 (0%)');
  });

  it.each([
    ['a failed assertion', 'fail', ' FAIL  guard.test.ts > refuses moves', ''],
    ['an unavailable history checkout', 'unavailable', 'E162 cannot read history (worktree add failed)', ''],
    ['an unavailable model route', 'fail', ' FAIL  guard.test.ts > refuses moves', 'Unable to connect to API (EADDRNOTAVAIL)'],
  ])('keeps %s apart from completion and cost', (_, result, diagnostic, error) => {
    const read = sample({ error, happened: { ...NOTHING_READ, hiddenCheck: diagnostic } });
    expect(hiddenResult(read)).toBe(result);
    expect(scored(read)).toBe(result === 'fail' && error === '');
    expect(passed(read)).toBe(false);
    expect(read.metrics.tokens).toBe(100);
  });

  it('does not turn an unavailable zero row into known zero usage or a failed score', () => {
    const missing = sample({ error: 'API Error: EADDRNOTAVAIL', tokens: 0, knownTokens: 0, usd: 0 });
    expect([missing.metrics.tokens, missing.metrics.knownTokens, missing.metrics.usd]).toEqual([null, null, null]);
    expect(Object.values(missing.metrics.usage)).toEqual([null, null, null, null]);
    expect(row([missing], 1)).toMatchObject({ n: '0/0 (0%)', falseDone: '0/0 (0%)', tokens: 'not reported' });
  });

  it.each([['reviewed', 0, 'accepted'], ['reviewed', 1, 'refused'], ['failed', 0, 'refused'], ['none', 0, 'pending']] as const)(
    'reads the final %s verdict with %i blockers as %s even when the task ended done', async (state, blocking, expected) => {
      const h = await whatHappened({ repo: '', base: null, branch: null, passed: true, said: null, checksIn: null,
        outcome: { error: '', taskRows: { taskId: '7', events: stamped([feedback('7'), resumed('7')]), usage: null,
          review: { doneAt: 1, ended: 'done', fixes: ['done', 'done'], seconds: 2, settled: true, final: { state, blocking } } } } });
      expect(h.runner?.review).toMatchObject({ state: expected, sameSessionCorrections: 1, fixes: 2, endedDone: true });
      expect(h.hiddenResult).toBe('pass');
    },
  );
});

describe('delivered review corrections', () => {
  it('counts only a feedback/resume pair, once, for its own task and in event order', () => {
    const events = stamped([resumed('7'), feedback('7'), resumed('8'), resumed('7'), resumed('7'), feedback('8'), resumed('8'), feedback('7')]);
    expect(sessionCorrections(events.toReversed(), '7')).toBe(1);
    expect(correctionCount(events)).toBe(2);
    expect([sessionCorrections([]), sessionCorrections(null)]).toEqual([0, null]);
    expect(sessionCorrections(stamped([feedback('7'), { ...feedback('7'), by: undefined }, resumed('7')]))).toBe(0);
  });

  it('reads feedback and resume from the store inside the run window', () => {
    const store = freshStore();
    try {
      store.nextSeq({ ...feedback('7'), at: 1 });
      const read = storyDuring(store);
      for (const e of [feedback('8'), resumed('8')]) store.nextSeq({ ...e, at: 2 });
      expect(correctionCount(read())).toBe(1);
    } finally { store.close(); }
  });
});

// The judge at its gates (fix 3): what stands on each, and the one question put to its model.
import { describe, expect, it } from 'vitest';
import { KILL } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';
import { arbiterOn } from './arbiter.js';
import { failureKey } from '../core/red-since.js';

const refusal = { repeated: false, retries: 0, canAsk: true };

describe('gate (a): a report the verifier refused', () => {
  it('is the loop it replaced: back until the retries are spent, never a third round on one failure', async () => {
    const judge = arbiterOn();
    expect(await judge.recourse({ ...refusal, canAsk: false })).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect((await judge.recourse({ ...refusal, retries: 1, canAsk: false })).kind).toBe('retry');
    expect((await judge.recourse({ ...refusal, retries: KILL.verifyRetries, canAsk: false })).kind).toBe('kill');
    expect((await judge.recourse({ ...refusal, repeated: true, canAsk: false })).kind).toBe('kill');
  });

  it('retries first, then asks if possible, otherwise stops, and never accepts', async () => {
    const judge = arbiterOn();
    expect(await judge.recourse(refusal)).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect(await judge.recourse({ ...refusal, retries: 1, canAsk: false })).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    for (const ended of [{ retries: KILL.verifyRetries }, { repeated: true }]) {
      expect(await judge.recourse({ ...refusal, ...ended })).toEqual({ kind: 'ask' });
      expect(await judge.recourse({ ...refusal, ...ended, canAsk: false })).toEqual({ kind: 'kill', why: 'repeated' in ended ? 'the same check refused it twice with the same output' : 'the retries are spent' });
    }
  });
});

describe('gate (b): a declared check red the same way before the task began', () => {
  const RED = { taskId: '1', task: 'make the sum test pass', owner: '', check: 'test', run: 'node --test sum.test.mjs' };
  const saying = (said: Result<string, string>): { readonly judge: ReturnType<typeof arbiterOn>; readonly prompts: string[] } => {
    const prompts: string[] = [];
    return { prompts, judge: arbiterOn(() => (prompt) => { prompts.push(prompt); return Promise.resolve(said); }) };
  };

  it('asks its model once, with the task and the check, and reads its yes or no', async () => {
    const yes = saying(ok('{"asked": true}')), no = saying(ok('Here it is: {"asked": false}'));
    expect([await yes.judge.wanted(RED), await no.judge.wanted(RED)]).toEqual([ok(true), ok(false)]);
    expect(yes.prompts).toHaveLength(1);
    expect(yes.prompts[0]).toContain('The task, as it was filed:\nmake the sum test pass');
    expect(yes.prompts[0]).toContain('The check: test, which runs `node --test sum.test.mjs`');
    expect(yes.prompts[0]).not.toContain('its owner has said');
  });

  it('shows its model what the user has said to the task since it was filed, as the words that win', async () => {
    const { judge, prompts } = saying(ok('{"asked": true}'));
    await judge.wanted({ ...RED, task: 'fix the parser bug', owner: '- 10:02 you said: also make the failing test suite green' });
    expect(prompts[0]).toContain('What its owner has said to it since, which wins over the filed words:\n- 10:02 you said: also make the failing test suite green');
  });

  it('asks nobody where there is no model, and gives no answer, said why, where the model fails or answers anything else', async () => {
    expect(await arbiterOn().wanted(RED)).toEqual(ok(null));
    expect(await saying(err('no answer in 20000 ms')).judge.wanted(RED)).toEqual(err('no answer in 20000 ms'));
    expect(await saying(ok('yes, it did')).judge.wanted(RED)).toEqual(err('its model answered something other than {"asked": true} or {"asked": false}'));
  });
});

describe('gate (c): how much review a finished task is worth', () => {
  it('reads the size alone: none for a trivial change, one call for a small one, a session for a large one', async () => {
    const judge = arbiterOn();
    expect(await judge.depth({ size: 'trivial' })).toBe('none');
    expect(await judge.depth({ size: 'small' })).toBe('one-call');
    expect(await judge.depth({ size: 'large' })).toBe('session');
  });
});

describe('what the gates read', () => {
  it('keys a failure on the checks that refused it, with the numbers that vary run to run taken out', () => {
    const one = failureKey([{ name: 'committed', ok: true, evidence: 'clean' }, { name: 'test', ok: false, evidence: 'FAIL sum (duration_ms 12.4)' }]);
    const two = failureKey([{ name: 'committed', ok: true, evidence: 'clean' }, { name: 'test', ok: false, evidence: 'FAIL sum (duration_ms 9.71)' }]);
    expect(one).toBe(two);
    expect(one).not.toContain('committed');
    // A duration that crossed a millisecond is the same duration: the decimals go with the number.
    expect(failureKey([{ name: 'test', ok: false, evidence: '✖ sum (0.554708ms)' }])).toBe(failureKey([{ name: 'test', ok: false, evidence: '✖ sum (12ms)' }]));
    expect(failureKey([{ name: 'test', ok: false, evidence: 'FAIL sum' }])).not.toBe(failureKey([{ name: 'test', ok: false, evidence: 'FAIL product' }]));
  });

  it('keys fewer failing tests as another failure, so going from 12 to 1 is progress', () => {
    const run = (failed: number, took: string): string => failureKey([{ name: 'test', ok: false, evidence: ` Tests  ${String(failed)} failed | 30 passed (40)\n Duration  ${took}s` }]);
    expect(run(12, '1.23')).not.toBe(run(1, '1.23'));
    expect(run(1, '1.23')).toBe(run(1, '9.87'));
  });

  // No runner's count is read: whatever a red check printed is compared with its clock masked, so a count in any
  // dialect that drops is progress, and the same count on another clock is the same failure.
  it.each([
    { runner: 'playwright', said: (n: number, took: string) => `  ${String(n)} failed\n  300 passed (${took}s)` },
    { runner: 'PHPUnit', said: (n: number, took: string) => `Time: 00:00:${took}, Memory: 8.00 MB\nTests: 312, Assertions: 900, Failures: ${String(n)}.` },
    { runner: 'Gradle', said: (n: number, took: string) => `312 tests completed, ${String(n)} failed\nBUILD FAILED in ${took}s` },
    { runner: 'go test', said: (n: number, took: string) => `${'--- FAIL: TestSum (0.00s)\n'.repeat(n)}FAIL\tgithub.com/x/y\t${took}s` },
    { runner: 'tsc', said: (n: number, took: string) => `Found ${String(n)} errors in 3 files.\nDone in ${took}s` },
  ])('reads $runner going from 12 red to 1 as progress, with no count of its own', ({ said }) => {
    const key = (n: number, took: string): string => failureKey([{ name: 'test', ok: false, evidence: said(n, took) }]);
    expect(key(12, '41.2')).not.toBe(key(1, '41.2'));
    expect(key(12, '41.2')).toBe(key(12, '40.1'));
  });
});

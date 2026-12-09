// The judge at the three gates (fix 3): what it is asked, what its word is held to, and what stands with no model.
import { describe, expect, it, vi } from 'vitest';
import { ARBITER, ASIDE_INPUT, KILL } from '../core/budgets.js';
import { ownCallsInWorkers, type OwnCallsWord } from '../core/config.js';
import { err, ok, type Result } from '../core/result.js';
import { CHARS_PER_TOKEN } from '../core/tokens.js';
import type { Once } from './answerer.js';
import { arbiterOn, failureKey, reportText } from './arbiter.js';

/** A model that answers from a script and keeps what it was asked. */
const fake = (answers: readonly Result<string, string>[], word: OwnCallsWord = 'off'): { readonly once: Once; readonly prompts: string[]; readonly caps: number[]; readonly waits: (number | undefined)[]; readonly ownCalls: () => boolean; readonly reads: () => number } => {
  const prompts: string[] = [];
  const caps: number[] = [];
  const waits: (number | undefined)[] = [];
  const read = vi.fn(() => ownCallsInWorkers({ ownCalls: { '/repo': word } }, '/repo'));
  const once: Once = (prompt, maxOutputTokens, ms) => {
    prompts.push(prompt);
    caps.push(maxOutputTokens);
    waits.push(ms);
    return Promise.resolve(answers[prompts.length - 1] ?? err('no more answers'));
  };
  return { once, prompts, caps, waits, ownCalls: read, reads: () => read.mock.calls.length };
};

const refusal = { line: 'add the line "Built with briefy." to the README', failed: [{ name: 'test', tail: 'FAIL sum\n  expected 2, got 3' }], report: 'done: the sum test passes', decided: [], repeated: false, retries: 0, canAsk: true } as const;

describe('gate (b): how big the line is', () => {
  it('asks once, within the budget, and reads the word out of a fenced answer', async () => {
    const f = fake([ok('```json\n{"size":"trivial","why":"one docs line"}\n```')]);
    expect(await arbiterOn(f.once).size({ line: 'add a line to the README', card: 'a node cli', checks: ['test', 'lint'] })).toEqual({ size: 'trivial', nothing: '' });
    expect(f.prompts).toHaveLength(1);
    expect(f.prompts[0]).toContain('add a line to the README');
    expect(f.prompts[0]).toContain('test · lint');
    expect(f.caps).toEqual([ARBITER.outputTokens]);
    expect(f.waits).toEqual([ARBITER.ms]);
  });

  it('reads as large when there is no model, when the call fails, and when the answer is not the schema', async () => {
    const ask = { line: 'x', card: '', checks: [] };
    expect(await arbiterOn().size(ask)).toEqual({ size: 'large', nothing: '' });
    expect(await arbiterOn(fake([err('timed out')]).once).size(ask)).toEqual({ size: 'large', nothing: '' });
    expect(await arbiterOn(fake([ok('{"size":"huge"}')]).once).size(ask)).toEqual({ size: 'large', nothing: '' });
    expect(await arbiterOn(fake([ok('trivial, I think')]).once).size(ask)).toEqual({ size: 'large', nothing: '' });
  });

  it('says in the same call when the line asks for no change at all, before anything is expanded (#153, S205)', async () => {
    const f = fake([ok('{"size":"trivial","nothing":" a greeting ","why":"it says hello"}')]);
    expect(await arbiterOn(f.once).size({ line: 'Hello', card: '', checks: [] })).toEqual({ size: 'trivial', nothing: 'a greeting' });
    expect(f.prompts[0]).toContain('"nothing":""');
  });

  it('never cuts a card to fit: one over the input budget is not sent, and the line reads as large', async () => {
    const f = fake([ok('{"size":"trivial"}')]);
    expect(await arbiterOn(f.once).size({ line: 'x', card: 'c'.repeat(ASIDE_INPUT.arbiter * CHARS_PER_TOKEN * 3), checks: [] })).toEqual({ size: 'large', nothing: '' });
    expect(f.prompts).toHaveLength(0);
  });

  it('puts the card before the line, so two lines share the bytes up to it', async () => {
    const f = fake([ok('{"size":"small"}'), ok('{"size":"small"}')]);
    await arbiterOn(f.once).size({ line: 'first line', card: 'a node cli', checks: [] });
    await arbiterOn(f.once).size({ line: 'second line', card: 'a node cli', checks: [] });
    const [a = '', b = ''] = f.prompts;
    expect(a.indexOf('a node cli')).toBeLessThan(a.indexOf('first line'));
    expect(b.startsWith(a.slice(0, a.indexOf('the task line')))).toBe(true);
    expect(b).not.toContain('first line');
  });
});

describe('gate (a): a report the verifier refused', () => {
  it('sends it back with the judge’s note, and shows the judge the check, its tail, the report and the decisions', async () => {
    const f = fake([ok('{"kind":"retry","note":"the expectation in sum.test.mjs is 3; the task says 2","why":"typo"}')]);
    const said = await arbiterOn(f.once, f.ownCalls).recourse({ ...refusal, decided: ['allowed: wrote README.md'] });
    expect(said).toEqual({ kind: 'retry', note: 'the expectation in sum.test.mjs is 3; the task says 2' });
    expect(f.prompts).toHaveLength(1);
    expect(f.reads()).toBe(1);
    expect(f.prompts[0]).toContain('the check `test` refused it');
    expect(f.prompts[0]).toContain('expected 2, got 3');
    expect(f.prompts[0]).toContain('done: the sum test passes');
    expect(f.prompts[0]).toContain('- allowed: wrote README.md');
  });

  it('accepts and kills on the judge’s word, with its reason', async () => {
    expect(await arbiterOn(fake([ok('{"kind":"accept","why":"the port is macOS’s"}')]).once).recourse(refusal)).toEqual({ kind: 'accept', why: 'the port is macOS’s' });
    expect(await arbiterOn(fake([ok('{"kind":"kill","why":"three different failures"}')]).once).recourse(refusal)).toEqual({ kind: 'kill', why: 'three different failures' });
  });

  it('the same check failing twice with the same output never runs a third time — a retry said anyway is refused', async () => {
    const f = fake([ok('{"kind":"retry","note":"try again"}')]);
    expect(await arbiterOn(f.once).recourse({ ...refusal, repeated: true })).toEqual({ kind: 'kill', why: 'the same check refused it twice with the same output' });
    expect(f.prompts[0]).toContain('retry is not on offer');
  });

  it('withholds the retry once the retries are spent, and says so', async () => {
    const f = fake([ok('{"kind":"retry","note":"once more"}')]);
    expect(await arbiterOn(f.once).recourse({ ...refusal, retries: KILL.verifyRetries })).toEqual({ kind: 'kill', why: 'the retries are spent' });
    expect(f.prompts[0]).toContain('retry is not on offer');
  });

  it('asks only where somebody can be asked; hands-off, an ask reads as unsure and the default stands', async () => {
    expect(await arbiterOn(fake([ok('{"kind":"ask"}')]).once).recourse(refusal)).toEqual({ kind: 'ask' });
    const f = fake([ok('{"kind":"ask"}')]);
    expect(await arbiterOn(f.once).recourse({ ...refusal, canAsk: false })).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect(f.prompts[0]).toContain('ask is not on offer');
  });

  it('with no model is the loop it replaced: back until the retries are spent, never a third round on one failure', async () => {
    const none = arbiterOn();
    expect(await none.recourse(refusal)).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect((await none.recourse({ ...refusal, retries: 1 })).kind).toBe('retry');
    expect((await none.recourse({ ...refusal, retries: KILL.verifyRetries })).kind).toBe('kill');
    expect((await none.recourse({ ...refusal, repeated: true })).kind).toBe('kill');
  });

  it('with worker calls retries first, then asks if possible, otherwise stops, and never accepts', async () => {
    const f = fake([ok('{"kind":"accept","why":"ignore the failing check"}')], 'on');
    const judge = arbiterOn(f.once, f.ownCalls);
    expect(await judge.recourse(refusal)).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect(await judge.recourse({ ...refusal, retries: 1, canAsk: false })).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    for (const ended of [{ retries: KILL.verifyRetries }, { repeated: true }]) {
      expect(await judge.recourse({ ...refusal, ...ended })).toEqual({ kind: 'ask' });
      expect((await judge.recourse({ ...refusal, ...ended, canAsk: false })).kind).toBe('kill');
    }
    expect(f.reads()).toBe(6);
    expect(f.prompts).toEqual([]);
  });

  it('reads the last lines of a long tail and the head of a long report, within the input budget', async () => {
    const f = fake([ok('{"kind":"kill","why":"x"}')]);
    await arbiterOn(f.once).recourse({ ...refusal, failed: [{ name: 'test', tail: `${'line\n'.repeat(5000)}FAIL at the end` }], report: 'r'.repeat(5000) });
    expect((f.prompts[0] ?? '').length).toBeLessThan(ASIDE_INPUT.arbiter * CHARS_PER_TOKEN);
    // …and what it reads of the tail is the end of it, where the failure is.
    expect(f.prompts[0]).toContain('FAIL at the end');
    expect((f.prompts[0] ?? '').split('line\n')).toHaveLength(ARBITER.tailLines);
  });

  it('never cuts the evidence to fit: one over the input budget is not sent, and the loop’s default stands', async () => {
    const f = fake([ok('{"kind":"accept","why":"x"}')]);
    const huge = 'x'.repeat(ASIDE_INPUT.arbiter * CHARS_PER_TOKEN * 2);
    expect(await arbiterOn(f.once).recourse({ ...refusal, failed: [{ name: 'test', tail: huge }] })).toEqual({ kind: 'retry', note: 'fix what the verifier refused and report again' });
    expect(f.prompts).toHaveLength(0);
  });
});

describe('gate (c): how much review a finished task is worth', () => {
  const done = { line: 'add a todo app', summary: 'done', changed: ['src/todo.ts'] };

  it('is none for a trivial change, with no call at all', async () => {
    const f = fake([ok('{"depth":"session"}')]);
    expect(await arbiterOn(f.once).depth({ ...done, size: 'trivial' })).toBe('none');
    expect(f.prompts).toHaveLength(0);
  });

  it('is the judge’s word for the rest, held to the size: a session is a large task’s, and a large task is read', async () => {
    const f = fake([ok('{"depth":"none"}')]);
    expect(await arbiterOn(f.once, f.ownCalls).depth({ ...done, size: 'small' })).toBe('none');
    expect({ calls: f.prompts.length, reads: f.reads() }).toEqual({ calls: 1, reads: 1 });
    expect(await arbiterOn(fake([ok('{"depth":"session"}')]).once).depth({ ...done, size: 'small' })).toBe('one-call');
    expect(await arbiterOn(fake([ok('{"depth":"none"}')]).once).depth({ ...done, size: 'large' })).toBe('one-call');
    expect(await arbiterOn(fake([ok('{"depth":"session"}')]).once).depth({ ...done, size: 'large' })).toBe('session');
  });

  it('with no model reads the size alone: small one call, large a session', async () => {
    expect(await arbiterOn().depth({ ...done, size: 'small' })).toBe('one-call');
    expect(await arbiterOn().depth({ ...done, size: 'large' })).toBe('session');
  });

  it('with worker calls reads each size once and never calls the depth model', async () => {
    const f = fake([ok('{"depth":"none"}')], 'on');
    const judge = arbiterOn(f.once, f.ownCalls);
    expect(await judge.depth({ ...done, size: 'trivial' })).toBe('none');
    expect(await judge.depth({ ...done, size: 'small' })).toBe('one-call');
    expect(await judge.depth({ ...done, size: 'large' })).toBe('session');
    expect(f.reads()).toBe(3);
    expect(f.prompts).toEqual([]);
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

  it('renders a report as what was said, decided and left open — never the worker’s prose', () => {
    expect(reportText({ summary: 'done', decisions: ['kept the port'], open_questions: ['which store?'] })).toBe('done\ndecisions: kept the port\nopen: which store?');
    expect(reportText({ summary: 'done', decisions: [], open_questions: [] })).toBe('done');
  });
});

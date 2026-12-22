import { describe, expect, it } from 'vitest';
import { err } from '../core/result.js';
import { saying } from './fixture.js';
import { changesTheWorld, irreversible } from './simulate.js';
import { validate, type Evidence } from './validate.js';

const evidence = (over: Partial<Evidence> = {}): Evidence => ({ goal: 'add milk', kind: 'do', facts: ['idle'], where: 'https://app.example/', tree: 'button "Add" [e1]', text: 'milk', steps: ['click e1'], ...over });

describe('irreversible', () => {
  const SITE = 'https://app.example/';
  it('reads the words that change the world off the element\'s line, for a press only', () => {
    expect(irreversible({ step: 'click', ref: 'e1' }, { line: 'button "Delete account" [e1]', where: SITE, pays: false })).toBe(true);
    expect(irreversible({ step: 'key', text: 'Enter' }, { line: 'button "Pay now" [e1]', where: SITE, pays: false })).toBe(true);
    expect(irreversible({ step: 'click', ref: 'e1' }, { line: 'button "Save" [e1]', where: SITE, pays: false })).toBe(false);
    expect(irreversible({ step: 'type', ref: 'e1', text: 'delete' }, { line: 'textbox "Delete" [e1]', where: SITE, pays: false })).toBe(false);
    expect(irreversible({ step: 'click', ref: 'e1' }, { line: null, where: SITE, pays: false })).toBe(false);
    // A press the page read as submitting a payment field changes the world whatever its words.
    expect(irreversible({ step: 'click', ref: 'e1' }, { line: 'button "Continue" [e1]', where: SITE, pays: true })).toBe(true);
    // A hover presses nothing (T41): never irreversible, whatever it is over.
    expect(irreversible({ step: 'hover', ref: 'e1' }, { line: 'button "Delete account" [e1]', where: SITE, pays: false })).toBe(false);
  });

  it('on this machine nothing is irreversible: a Delete on a loopback page is the task\'s own app (task #81)', () => {
    for (const where of ['http://localhost:61570/', 'http://127.0.0.1:3000/todos', 'http://[::1]:8080/']) {
      expect(changesTheWorld({ line: 'button "Delete" [e1]', where, pays: false })).toBe(false);
      expect(changesTheWorld({ line: 'button "Pay now" [e1]', where, pays: false })).toBe(false);
      expect(changesTheWorld({ line: 'button "Continue" [e1]', where, pays: true })).toBe(false);
    }
    expect(changesTheWorld({ line: 'button "Delete this repository" [e1]', where: 'https://github.com/x/y/settings', pays: false })).toBe(true);
    // No word makes a press money: a battery's charge level is no press that changes a site, a card field submitted is.
    expect(changesTheWorld({ line: 'button "Battery charge level" [e1]', where: 'https://shop.example/', pays: false })).toBe(false);
    expect(changesTheWorld({ line: 'button "Continue" [e1]', where: 'https://shop.example/', pays: true })).toBe(true);
    // Not a URL at all — an app on a phone — is not this machine.
    expect(changesTheWorld({ line: 'button "Delete" [e1]', where: 'com.example.app', pays: false })).toBe(true);
  });
});

describe('validate', () => {
  it('accepts a typed human challenge only with a negative verdict on an enabled browser goal', async () => {
    const blocked = '{"pass":false,"reason":"A person must verify","blocked":"human-verification"}';
    const browser = evidence({ humanVerification: true });
    expect(await validate(saying(blocked), browser)).toEqual({ verdict: 'human-verification', reason: 'A person must verify' });
    expect(await validate(saying(blocked), evidence())).toEqual({ verdict: 'fail', reason: 'A person must verify' });
    expect(await validate(saying('{"pass":true,"blocked":"unrelated metadata"}'), evidence())).toEqual({ verdict: 'pass', reason: '' });
    for (const reply of ['{"pass":true,"blocked":"human-verification"}', '{"pass":false,"blocked":"ordinary form"}']) {
      expect((await validate(saying(reply), browser)).verdict).toBe('unverified');
    }
  });

  // The validator judged a page by its first 4,000 characters as if they were all of it.
  it('is told how much of the screen\'s words it is shown when they are not all there', async () => {
    const prompts: string[] = [];
    const text = `${'a row of the table\n'.repeat(300)}the total is 42`;
    await validate(saying('{"pass": true}', prompts), evidence({ text }));
    expect(prompts[0]).toMatch(new RegExp(`\\[\\d+ of ${String(text.length)} characters shown; the rest is not shown here\\]\\n\\nEnd of screen evidence`, 'u'));
  });

  it('passes, fails with the reason, or says it could not verify — never a pass by silence', async () => {
    expect(await validate(saying('{"pass": true}'), evidence())).toEqual({ verdict: 'pass', reason: '' });
    expect(await validate(saying('{"pass": false, "reason": "the list is empty"}'), evidence())).toEqual({ verdict: 'fail', reason: 'the list is empty' });
    expect(await validate(saying('maybe'), evidence())).toEqual({ verdict: 'unverified', reason: 'the validator did not answer in its schema' });
    expect(await validate(saying('{"steps":[],"note":"the list is shown"}'), evidence())).toEqual({ verdict: 'unverified', reason: 'the validator did not answer in its schema' });
    expect(await validate(() => Promise.resolve(err('no model')), evidence())).toEqual({ verdict: 'unverified', reason: 'the validator did not answer: no model' });
  });

  it('puts the goal, the steps, the facts and the page in front of the judge, and says when the goal is a claim', async () => {
    const prompts: string[] = [];
    await validate(saying('{"pass": true}', prompts), evidence({ kind: 'check', facts: ['route → https://app.example/done', 'idle'] }));
    expect(prompts).toHaveLength(1);
    for (const part of ['claim to check', 'Steps that ran:\nclick e1', 'route → https://app.example/done\nidle', 'Tree:\nbutton "Add" [e1]']) expect(prompts[0]).toContain(part);
  });

  it.each(['milk', 'Page heading: Goal: groceries'])('keeps the verification contract after the CLI excerpt takes the last Goal marker in %s', async (text) => {
    const prompts: string[] = [];
    await validate(saying('{"pass": true}', prompts), evidence({ kind: 'check', said: 'is milk on the list?', text }));
    expect(prompts).toHaveLength(1);
    const handoff = `Continue this drive in your own session.\n\n${prompts.join('')}`;
    // The observed worker kept the first line and s.rsplit("Goal:", 1)[-1].
    const excerpt = `${handoff.split('\n', 1).join('')}\n${handoff.slice(handoff.lastIndexOf('Goal:'))}`;
    for (const part of [
      'End of screen evidence. Verification instructions:',
      'You judge whether a goal was reached',
      'from the evidence above and nothing else',
      'you cannot act, and the plan that ran is not proof',
      'Answer with one JSON object only: {"pass": true|false, "reason": "one line"}',
      'A goal that asks to read, report, list or summarise',
      'The goal is a claim to check',
      'Judge by what they asked',
      'Something the user did not ask to lose, gone from the screen, is a fail',
    ]) {
      expect(excerpt).toContain(part);
      expect(handoff.split(part)).toHaveLength(2);
    }
    expect(handoff).toContain(`Words:\n${text}\n\nEnd of screen evidence.`);
  });
});

import { describe, expect, it } from 'vitest';
import { answerFor, DEFAULT_ANSWER, dialogAnswered, dialogOpened, kindOf, openedNative, splitAtDialog } from './dialogs.js';
import { fact, step, type Step } from './protocol.js';

const CLICK: Step = { step: 'click', ref: 'e7' };
const WAIT: Step = { step: 'wait', signal: 'idle' };
const CHECK: Step = { step: 'expect', fact: 'text', value: 'Saved' };
const ACCEPT: Step = { step: 'dialog', answer: 'accept' };
const GIVEN: Step = { step: 'dialog', answer: 'accept', text: 'Ada' };

describe('native dialogs (T40)', () => {
  it('defaults: an alert and a leave-page box accepted, a confirm and a prompt dismissed', () => {
    expect(DEFAULT_ANSWER).toEqual({ alert: 'accept', beforeunload: 'accept', confirm: 'dismiss', prompt: 'dismiss' });
    expect(answerFor('confirm', null)).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('alert', null)).toEqual({ answer: 'accept', params: { accept: true } });
    expect(answerFor('beforeunload', null)).toEqual({ answer: 'accept', params: { accept: true } });
  });

  it('a standing step answers the box its way; a prompt accepted is given the step\'s text, and nothing else is', () => {
    expect(answerFor('confirm', ACCEPT)).toEqual({ answer: 'accept', params: { accept: true } });
    expect(answerFor('alert', { step: 'dialog', answer: 'dismiss' })).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('prompt', GIVEN)).toEqual({ answer: 'accept', params: { accept: true, promptText: 'Ada' } });
    expect(answerFor('prompt', { step: 'dialog', answer: 'dismiss', text: 'Ada' })).toEqual({ answer: 'dismiss', params: { accept: false } });
    expect(answerFor('confirm', GIVEN)).toEqual({ answer: 'accept', params: { accept: true } });
  });

  it('the kind is one of the four the browser names, or none', () => {
    expect(kindOf('confirm')).toBe('confirm');
    expect(kindOf('beforeunload')).toBe('beforeunload');
    expect(kindOf('toast')).toBeNull();
    expect(kindOf(undefined)).toBeNull();
  });

  it('a program is cut at its first dialog step: the steps before it, the step, the rest', () => {
    expect(splitAtDialog([CLICK, WAIT, CHECK])).toEqual({ before: [CLICK, WAIT, CHECK], dialog: null, rest: [] });
    expect(splitAtDialog([CLICK, ACCEPT, WAIT, CHECK])).toEqual({ before: [CLICK], dialog: ACCEPT, rest: [WAIT, CHECK] });
    expect(splitAtDialog([ACCEPT, CLICK])).toEqual({ before: [], dialog: ACCEPT, rest: [CLICK] });
    expect(splitAtDialog([CLICK, ACCEPT, CLICK, GIVEN, WAIT])).toEqual({ before: [CLICK], dialog: ACCEPT, rest: [CLICK, GIVEN, WAIT] });
  });

  it('the two facts are the contract\'s, and the opened one is what ends a batch', () => {
    const opened = dialogOpened('confirm', 'Delete it?');
    const answered = dialogAnswered('confirm', 'Delete it?', 'dismiss');
    expect(fact.safeParse(opened).success).toBe(true);
    expect(fact.safeParse(answered).success).toBe(true);
    expect(opened).toEqual({ kind: 'dialog', data: { open: true, text: 'Delete it?', native: true, kind: 'confirm' } });
    expect(answered).toEqual({ kind: 'dialog', data: { open: false, text: 'Delete it?', native: true, kind: 'confirm', answer: 'dismiss' } });
    expect(openedNative([{ kind: 'idle', data: { ms: 5 } }, opened, answered])).toBe(true);
    expect(openedNative([answered])).toBe(false);
    expect(openedNative([{ kind: 'dialog', data: { open: true, text: 'Are you sure? Yes No' } }])).toBe(false);
  });

  it('the dialog step is the page\'s grammar: an answer, and a text for a prompt', () => {
    expect(step.safeParse(ACCEPT).success).toBe(true);
    expect(step.safeParse(GIVEN).success).toBe(true);
    expect(step.safeParse({ step: 'dialog', answer: 'ok' }).success).toBe(false);
    expect(step.safeParse({ step: 'dialog' }).success).toBe(false);
  });
});

// A hidden card and the composer (T36 row 3): the keys that bring a card back are the keys of an empty composer.
// A line being typed is the composer's, and Enter sends it — a card put away with Esc must not swallow the next
// task (the owner, 2026-09-20: "open linkedin.com" typed under a hidden card, echoed, never sent).
import { describe, expect, it } from 'vitest';
import { PLAN_CARD, WORDS_CARD } from '../evals/frame-fixture.js';
import { keyContext } from '../evals/kit.js';
import { cardFocusKey } from './card-keys.js';
import { focusOf } from './derive.js';
import { emptyEditor, reduceEditor } from './editor.js';
import { NO_KEYS, routeKey, type KeyContext } from './keymap.js';
import type { Question } from './state.js';

const PERMISSION: Question = { questionId: 'q1', taskId: '58', text: 'may #58 push?', options: ['allow', 'always', 'deny'], kind: 'permission' };
const LINE = 'open linkedin.com';

const hidden = (q: Question, text: string): KeyContext => {
  const c = keyContext({ question: q, focus: 'card' });
  return { ...c, ui: { ...c.ui, cardHidden: q.questionId }, editor: reduceEditor(emptyEditor(), { type: 'set', text }) };
};
const enter = { ...NO_KEYS, return: true };

describe('a hidden card takes its keys only on an empty composer (T36 row 3)', () => {
  it('empty: Enter, Space and an answer key bring the card back, as before', () => {
    expect(cardFocusKey({ ...hidden(PERMISSION, ''), key: enter })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
    expect(cardFocusKey({ ...hidden(PERMISSION, ''), input: ' ' })).toEqual([{ type: 'patch', patch: { cardHidden: null } }]);
    expect(cardFocusKey({ ...hidden(PERMISSION, ''), input: '2' })).toEqual([{ type: 'patch', patch: { cardHidden: null, choice: 1 } }]);
  });

  it('with a line typed: Enter is the composer\'s and submits the line — the card stays hidden', () => {
    const commands = routeKey({ ...hidden(PERMISSION, LINE), key: enter });
    expect(commands).toEqual([{ type: 'submit' }]);
  });

  it('with a line typed: Space and a digit are letters of the line, not the card\'s keys', () => {
    for (const [q, input] of [[PERMISSION, ' '], [PERMISSION, '2'], [PLAN_CARD, '1'], [WORDS_CARD, ' ']] as const) {
      const commands = routeKey({ ...hidden(q, LINE), input });
      expect(commands).toContainEqual({ type: 'edit', action: { type: 'insert', text: input } });
      expect(commands.some((c) => c.type === 'patch' && ('cardHidden' in c.patch || 'choice' in c.patch || 'answering' in c.patch))).toBe(false);
    }
  });
});

// A stray space is invisible in the composer, and it took every key from the card above it: the owner's remove card
// stood four minutes looking frozen (2026-10-08). Blanks are no draft (`blankDraft`).
describe('a draft of only blanks leaves the card its keys', () => {
  const REMOVE: Question = { questionId: 'q2', text: 'remove p_new from briefy?', options: ['remove', 'keep it'], kind: 'question' };
  const over = (text: string): KeyContext => {
    const c = keyContext({ question: REMOVE, focus: 'card' });
    return { ...c, editor: reduceEditor(emptyEditor(), { type: 'set', text }) };
  };

  it('the card keeps the focus, and Enter answers it', () => {
    const c = over(' ');
    expect(focusOf({ ...c.ui, focus: 'input' }, { question: REMOVE, login: null }, c.editor)).toBe('card');
    const commands = cardFocusKey({ ...c, key: enter }) ?? [];
    expect(commands).toContainEqual(expect.objectContaining({ type: 'call', method: 'question.answer', params: { questionId: 'q2', answer: 'remove' } }));
  });

  it('a word is still a line of yours, not the card\'s', () => {
    const c = over('hi');
    expect(focusOf({ ...c.ui, focus: 'input' }, { question: REMOVE, login: null }, c.editor)).toBe('input');
  });
});

it('opens the call to edit with every character of it shown', () => {
  const commands = cardFocusKey(keyContext({ question: { ...PERMISSION, input: { command: 'ls \u202ea' } }, focus: 'card', input: 'e' }));
  expect(commands).toContainEqual({ type: 'edit', action: { type: 'set', text: String.raw`edit:{"command":"ls \u202ea"}` } });
});

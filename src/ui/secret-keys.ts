// A visible secret field owns its keys even after typing, with a board row selected or a command menu underneath.
// Save uses the existing secret submit path; Back resolves the empty answer and clears the field without history.
import { keyToAction } from './editor.js';
import { answerParams } from './card-keys.js';
import type { Command, KeyContext } from './keymap.js';

export const secretKeys = (c: KeyContext): Command[] => {
  const q = c.question;
  if (q === null) return [];
  if (c.key.escape) return [
    // Before the answer: the card closes as it leaves, and the line is your draft's again (`secret-line.ts`).
    { type: 'edit', action: { type: 'clear' } },
    { type: 'call', method: 'question.answer', params: answerParams(q, '') },
    { type: 'patch', patch: { cardHidden: q.questionId, answering: null, choice: 0, modalScroll: 0 } },
  ];
  if (c.key.return) return c.editor.text.trim() === ''
    ? [{ type: 'say', text: 'paste a key first, or Esc to go back' }]
    : [{ type: 'submit' }];
  if (c.key.ctrl && c.input === 'c') return [{ type: 'edit', action: { type: 'clear' } }];
  const action = keyToAction(c.input, c.key);
  return action === null ? [] : [{ type: 'edit', action }];
};

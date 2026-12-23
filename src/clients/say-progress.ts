// What Briefy is at while a `briefy say` waits for its answer, said on stderr at a terminal: a turn can take minutes, and
// a terminal that prints nothing until the reply reads as hung. A program's streams get the answer alone.
import type { Stamped } from '../core/events.js';
import type { Client } from '../ui/client.js';
import { callDoing } from '../ui/doing-words.js';

/** What an event of the turn says Briefy is at; empty where it says nothing of that. */
const wordsOf = (e: Stamped): string => {
  if (e.type === 'turn.doing') return e.text.trim();
  if (e.type === 'turn.thinking') return e.ended ? '' : 'thinking';
  if (e.type === 'tool.called') return callDoing(e.name, e.input);
  return e.type === 'turn.retry' ? `${e.reason} — trying again` : '';
};

/** Says each step of the turn that answers `line`, and no other turn's, the same words once in a row; the answer ends it. */
export const saysProgress = (c: Pick<Client, 'onEvent'>, line: string, say: (words: string) => void): (() => void) => {
  let turn: string | null = null, last = '';
  const step = (words: string): void => {
    if (words === '' || words === last) return;
    say(`… ${words}`);
    last = words;
  };
  return c.onEvent((e) => {
    if (e.type === 'turn.started' && turn === null && e.input === line) {
      turn = e.turnId;
      step('Briefy has your line and is on it');
    } else if ('turnId' in e && e.turnId === turn) step(wordsOf(e));
  });
};

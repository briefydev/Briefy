// Where a hand-over's acknowledgement stands among the conversation's lines (`state.ts appendDelta`): the walk that
// finds the task block it would only say again.
import type { Keyed } from './state.js';

/** Walking from `from` in one direction, a block is met before the next turn: the block and the turn belong
 *  together even when a concurrent task's pair landed between them (R20 review). */
export const blockNear = (lines: readonly Keyed[], from: number, dir: 1 | -1): boolean => {
  for (let i = from; i >= 0 && i < lines.length; i += dir) {
    const l = lines[i];
    // The daemon's news opens a turn as a line you typed does (task row 62): a front answering `→ merge 1` to it is
    // its answer, never the ack of a task you filed before the news came.
    if (l?.kind === 'you' || (l?.kind === 'note' && l.news !== undefined)) return false;
    if (l?.kind === 'compiled') return true;
  }
  return false;
};

/** The words after the line `text` is on, or null where that line has not ended. */
export const pastLine = (text: string): string | null => {
  const end = text.indexOf('\n');
  return end < 0 ? null : text.slice(end + 1);
};

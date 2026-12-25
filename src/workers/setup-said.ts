// **What a worker's setup left out, said where the person sees it**: a plain row at the head of its first turn, in the
// task's pane and its transcript, drawn as output Briefy does not model is (`live-shown.ts plainRow`). One row for all
// of it: the pane folds a row of the same kind straight after another into one counted row.
import type { WorkerEvent } from './adapter.js';

/** The row's kind, in the pane's verb column. */
const KIND = 'setup';

export const setupRow = (lines: readonly string[]): WorkerEvent => ({ type: 'unmodeled', kind: KIND, text: lines.join(' · ') });

/** A worker's turns, the first of them headed by what `said` gives, asked as it begins; every later turn as it is. */
export const saidFirst = (said: () => Promise<readonly string[]>): ((turn: AsyncIterable<WorkerEvent>) => AsyncGenerator<WorkerEvent>) => {
  let told = false;
  return async function* headed(turn) {
    if (!told) {
      told = true;
      const lines = await said();
      if (lines.length > 0) yield setupRow(lines);
    }
    yield* turn;
  };
};

// The jobs thread (scale step 1, design §4.1 "a thin main loop"): the daemon's work that grows with history — what a
// look reads of git and walks — run beside its loop, so the loop only routes and answers from memory. `jobs.ts` is the
// daemon's half: it asks with a time limit per job, and keeps the store, the bus and every mark to itself. Plain data
// in, plain data out; a job that throws fails only itself, with why.
//
// - `edits`: what the edited-after watch reads of one look (`edits-read.ts readEdits`), and its one-time sweep.
// - `tip`: the main watch's read of the default branch's tip (`main-tip.ts`), loaded only when a look first asks it.
// - `frame`: the client's picture for its next start, checked cell by cell and written (`core/screen-cache.ts`).
// - `tape` and `decode`: a finished task's stream sealed into its tape, and a tape read back (`memory/tape.ts`); the
//   daemon reads the rows and writes the tape, as the store's one writer.
// What is asked and answered is `jobs-wire.ts`'s.
import { keepScreen } from '../core/screen-cache.js';
import { decoded, linesOf, tapeOf } from '../memory/tape.js';
import { serveThread } from '../workers/thread-serve.js';
import { readEdits, sweepEdits } from './edits-read.js';
import type { FromThread, ToThread } from './jobs-wire.js';

const answer = async (m: ToThread): Promise<FromThread> => {
  switch (m.t) {
    case 'edits':
      return { k: m.k, t: 'edits', read: await readEdits(m.ask) };
    case 'sweep':
      return { k: m.k, t: 'sweep', read: await sweepEdits(m.ask) };
    case 'tip':
      return { k: m.k, t: 'tip', read: await (await import('./main-tip.js')).readTip(m.ask) };
    case 'frame':
      return { k: m.k, t: 'frame', kept: keepScreen(m.ask) };
    case 'tape':
      return { k: m.k, t: 'tape', made: tapeOf(m.ask.had === null ? [] : linesOf(m.ask.had, m.ask.taskId), m.ask.moving) };
    case 'decode':
      return { k: m.k, t: 'decode', lines: decoded(m.ask, m.ask.taskId) };
    default:
      // Nothing else is asked of it: a message it cannot read is answered as failed, like any job that throws.
      throw new Error('it was asked something it does not read');
  }
};

// Each job is answered as it ends; one that throws fails only its own question — every job here is asynchronous.
serveThread(answer);

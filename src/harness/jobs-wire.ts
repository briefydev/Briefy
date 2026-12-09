// What the daemon asks the jobs thread and what it answers (`jobs.ts` asks, `jobs-thread.ts` answers): types alone, so
// the daemon's side imports none of the thread's own work — the loop's ratchet (`daemon-loop.test.ts`) counts what the
// daemon reaches, and the thread's synchronous calls are the thread's.
import type { Result } from '../core/result.js';
import type { Line, TapeBytes } from '../memory/tape.js';
import type { Failed } from '../workers/thread-serve.js';
import type { EditsAsk, EditsRead, SweepAsk, SweepRead } from './edits-read.js';
import type { TipAsk, TipRead } from './main-tip.js';

/** What the daemon asks, under the key `k` its answer comes back with. A picture to keep is the client's own params,
 *  checked on the thread. */
export type ToThread = { readonly k: number } & (
  | { readonly t: 'edits'; readonly ask: EditsAsk }
  | { readonly t: 'sweep'; readonly ask: SweepAsk }
  | { readonly t: 'tip'; readonly ask: TipAsk }
  | { readonly t: 'frame'; readonly ask: unknown }
  | { readonly t: 'tape'; readonly ask: TapeAsk }
  | { readonly t: 'decode'; readonly ask: TapeBytes & { readonly taskId: string } }
);

/** A tape to make: the one the task had, and the stream's rows moving in. */
export type TapeAsk = { readonly taskId: string; readonly had: TapeBytes | null; readonly moving: readonly string[] };

/** The answer to the question `k`, or why it failed. */
export type FromThread =
  | ({ readonly k: number } & (
      | { readonly t: 'edits'; readonly read: EditsRead }
      | { readonly t: 'sweep'; readonly read: SweepRead }
      | { readonly t: 'tip'; readonly read: TipRead }
      | { readonly t: 'frame'; readonly kept: Result<string, string> }
      | { readonly t: 'tape'; readonly made: TapeBytes & { readonly events: number } }
      | { readonly t: 'decode'; readonly lines: readonly Line[] }
    ))
  | Failed;

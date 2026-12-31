// What the daemon asks the process thread and what it answers (`spawn-off.ts` asks, `spawn-thread.ts` answers): types
// alone, so the daemon's side imports none of the thread's own work (`harness/jobs-wire.ts` says why).
import type { SqlValue } from '../memory/db.js';
import type { Failed } from './thread-serve.js';

/** A process to run, as `execFile` takes it: its environment always sent, read at the ask, so the thread runs it with the
 *  daemon's environment as it stands then — never the copy the thread was started with. */
export type Run = {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly maxBuffer?: number;
  readonly timeout?: number;
  /** Written to its stdin, which is then closed. */
  readonly input?: string;
  /** A pattern: only the NUL-separated records of stdout that match it are answered. A listing of every file in a
   *  large repo is read on the process thread, and the few records its caller wants cross to the daemon's loop. */
  readonly keep?: string;
  /** How stdout is answered: `base64` for a file's own bytes, which text would not carry. */
  readonly encoding?: 'base64';
};

/** One query of a database that is another program's, for the rows as they are. */
export type Rows = { readonly path: string; readonly sql: string; readonly of: readonly SqlValue[] };

export type ToSpawn = { readonly k: number; readonly run: Run } | { readonly k: number; readonly rows: Rows } | { readonly k: number; readonly stop: true };

/** How it ended: its two streams, and — where it failed — what `execFile`'s own error says, so a caller reads it as the
 *  one it always read (`core/git-output.ts saidBy`). */
export type Ran = { readonly stdout: string; readonly stderr: string; readonly failed?: { readonly message: string; readonly code?: string | number; readonly killed?: boolean; readonly signal?: string } };

export type FromSpawn = ({ readonly k: number; readonly t: 'ran' } & Ran) | { readonly k: number; readonly t: 'rows'; readonly rows: readonly unknown[] } | Failed;

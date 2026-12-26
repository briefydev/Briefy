// **No process starts on the daemon's loop** (design §4.1; E171 at load 14–25, 2026-10-28: a 3.8 s hold of the loop,
// 62% of it git's starts in `core/git-output.ts`, the next 794 ms half of it the same). Starting a process holds the
// thread that starts it for as long as the system takes, which a busy machine makes long; here it is the process
// thread's (`spawn-thread.ts`), and the loop goes on answering. One thread for every caller, started with the first ask
// and let go with the last (`thread-hub.ts`): a seat kept for good held a `briefy doctor` open after it had said all it
// had to say, since a worker thread under bun keeps its process alive (the merge queue's run of 12:41, 2026-10-28).
import { askThread, threadHub, type Ear, type Hub } from './thread-hub.js';
import type { FromSpawn, Ran, Rows, Run, ToSpawn } from './spawn-wire.js';
import { cancellationIO, onAbort } from '../core/abort.js';
import { err, ok, type Result } from '../core/result.js';

// Wait until a process is asked for: the hub's exports may still be loading when this module is imported.
let hub: Hub<ToSpawn, Ear<FromSpawn>> | undefined;
const processHub = (): Hub<ToSpawn, Ear<FromSpawn>> =>
  hub ??= threadHub<ToSpawn, FromSpawn, Ear<FromSpawn>>({ path: 'workers/spawn-thread', named: 'the process thread', closed: 'the process thread closed before the process ended' });

/** `execFile`'s error, made again from what the thread said of it, with the streams it had: a caller reads it as ever. */
const errorOf = (r: Ran & { readonly failed: NonNullable<Ran['failed']> }): Error =>
  Object.assign(new Error(r.failed.message), { stdout: r.stdout, stderr: r.stderr, ...(r.failed.code === undefined ? {} : { code: r.failed.code }), ...(r.failed.killed === undefined ? {} : { killed: r.failed.killed }), ...(r.failed.signal === undefined ? {} : { signal: r.failed.signal }) });

/** A process run on the process thread, as promisified `execFile` answers: its two streams, or a rejection with its error
 *  — `code`, `stdout` and `stderr` on it. The daemon's environment goes with every ask, read now. */
export const execOff = (file: string, args: readonly string[], o: Omit<Run, 'file' | 'args' | 'env'> & { readonly env?: Run['env'] } = {}): Promise<{ readonly stdout: string; readonly stderr: string }> => cancellationIO(async (signal) => {
  const hub = processHub();
  let unlisten = (): void => undefined;
  const answered = await askThread(hub, (k, send): ToSpawn => {
    unlisten = onAbort(signal, () => { send({ k, stop: true }); });
    return { k, run: { ...o, file, args, env: { ...(o.env ?? process.env) } } };
  }).finally(() => { unlisten(); });
  if (!answered.ok) throw new Error(answered.error);
  const r = answered.value;
  if (r.t !== 'ran') throw new Error(r.t === 'failed' ? r.why : 'the process thread gave another answer');
  if (r.failed !== undefined) throw errorOf({ ...r, failed: r.failed });
  return { stdout: r.stdout, stderr: r.stderr };
});

/** How long a query may take: another program's database may be busy. */
const ROWS = { ms: 5000, said: 'a database of another program’s was not read in time' } as const;
/** What a database of another program's answers one query with, or why it was not read. */
export const rowsOff = async (rows: Rows): Promise<Result<readonly unknown[], string>> => {
  const answered = await askThread(processHub(), (k): ToSpawn => ({ k, rows }), ROWS);
  if (!answered.ok) return answered;
  return answered.value.t === 'rows' ? ok(answered.value.rows) : err(answered.value.t === 'failed' ? answered.value.why : 'the process thread gave another answer');
};

// The WAL's checkpoints on a thread of their own (scale step 1, design §4.2: "WAL checkpoints run on a thread:
// autocheckpoint off on the main connection; wal_checkpoint(PASSIVE) from the checkpoint thread"). A checkpoint copies
// committed pages from the WAL back into the database file and syncs it — 6–36 ms each, measured (S1) — and SQLite ran
// it on whichever of the daemon's commits crossed its mark, on the daemon's loop. Here a connection of its own runs a
// passive one on a clock: it never waits on a reader or a writer, and the daemon's writes go on meanwhile.
// `checkpoints.ts` is the daemon's half.
import { openDb, type Db } from '../memory/db.js';
import { serveThread } from '../workers/thread-serve.js';
import type { FromCheckpoint, ToCheckpoint } from './checkpoints.js';

/** A lock held elsewhere is waited for here, on this thread, never on the daemon's loop. */
const BUSY_TIMEOUT_MS = 5000;

let db: Db | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

const stop = (): void => {
  clearInterval(timer);
  timer = undefined;
  db?.close();
  db = null;
};

/** A store that cannot be opened here throws as the question is read, which stops the thread: the daemon is told so,
 *  and checkpoints its own WAL again (`thread-serve.ts`). */
const answer = (m: ToCheckpoint): FromCheckpoint => {
  switch (m.t) {
    case 'start': {
      stop();
      const opened = openDb(m.path);
      db = opened;
      opened.exec(`PRAGMA busy_timeout = ${String(BUSY_TIMEOUT_MS)}; PRAGMA wal_checkpoint(PASSIVE);`);
      timer = setInterval(() => {
        opened.exec('PRAGMA wal_checkpoint(PASSIVE)');
      }, m.everyMs);
      return { k: m.k, t: 'started' };
    }
    case 'stop':
      stop();
      return { k: m.k, t: 'stopped' };
    default:
      throw new Error('it was asked something it does not read');
  }
};

serveThread(answer);

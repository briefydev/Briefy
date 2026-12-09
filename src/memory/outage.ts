// A store that cannot write says so once while it lasts, and once when it is over, and neither needs the store to be
// written. Every other write answers with a Result someone reads; the writes kept here are the ones nobody branches on.
import { attempt, type Result } from '../core/result.js';
import { afterCommit, type Db } from './db.js';

/** The one sentence a store that cannot write gets to say. It names the file, keeps the reason SQLite gave —
 *  "database or disk is full" is the whole diagnosis and nothing about it is the developer's own data — says
 *  what is now untrue (the transcript and the meter), and ends on the way out. A file that is locked or read-only takes
 *  the same path as a full disk, so the space is asked for only where that is the cause. */
const lostLine = (path: string, cause: Error): string =>
  `${path} stopped taking writes — ${cause.message}; the transcript and the cost ledger are incomplete from here. free space on that disk if it is full; briefy records again on its own once a write lands.`;

/** Said when a write lands again. */
const backLine = (path: string): string => `${path} takes writes again; what happened meanwhile was not recorded.`;

/** With nowhere better to say it, a store says it on standard error: that is the daemon's log (`daemon.ts`
 *  writes its lines there) and the CLI's own channel, and it is the last place left that does not need a disk.
 *  It is said there whatever else happens; a caller with a bus is handed the same line to carry as well. */
const toLog = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

/** Who hears an outage begin, and end. */
type OutageHeard = { readonly onLost: (line: string) => void; readonly onBack: (line: string) => void };

/** A write whose failure is said. `proves` is one that always changes a row (an event kept): its landing ends an outage. */
type Keep = <T>(write: () => T, o?: { readonly proves?: boolean }) => Result<T, Error>;

/** Said once per outage, and latched *before* it is said: whoever hears this is expected to put it on the bus,
 *  and the daemon writes every bus event straight back into this store, so an announcement of a failed write
 *  would fail the same way and announce itself for ever. The latch clears on the next event kept and
 *  committed, and not the announcement's own — so a disk given room back is recorded again with nothing to restart,
 *  and a second outage is said afresh rather than swallowed. The writes keep being attempted meanwhile — 1000 failing
 *  inserts measured 11 ms, so there is nothing to gain by refusing them and a recovery to lose (R8, R29, 2026-09-05). */
export const outageKeep = (db: Db, path: string, heard: OutageHeard): Keep => {
  let outage = false;
  let saying = false;
  const say = (line: string, hear: (line: string) => void): void => {
    saying = true;
    try { hear(line); } finally { saying = false; }
  };
  const lost = (cause: Error): void => {
    if (outage) return;
    outage = true;
    const line = lostLine(path, cause);
    toLog(line);
    // Inside a transaction the warning would be numbered with it, and taken back with it.
    const inside = attempt(() => db.inTransaction());
    if (inside.ok && inside.value) queueMicrotask(() => { say(line, heard.onLost); });
    else say(line, heard.onLost);
  };
  const landed = (): void => {
    if (!outage) return;
    outage = false;
    // After the event that landed is told, so the line follows it as their seqs do.
    queueMicrotask(() => { say(backLine(path), heard.onBack); });
  };
  return (write, o = {}) => {
    const ends = outage && !saying && o.proves === true;
    const done = attempt(write);
    if (!done.ok) lost(done.error);
    else if (ends) afterCommit(db, landed);
    return done;
  };
};

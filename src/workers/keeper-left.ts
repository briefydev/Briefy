// **A program that a closed session left running is still asked about each push**: git's ask outlives the session, for as
// long as a process it started runs. A system may withhold the environment of a shell, and with it the mark that says which
// session started it, so each session's processes are noted while its own program still leads to them.
import { within } from '../core/time.js';
import { sessionMark, sessionTable, type Held } from './owned.js';
import { rowsOf } from './session-end.js';

export type LeftAsking = {
  /** Keeps a closed session's ask. `done` ends it. */
  readonly keep: (workerId: string, done: () => void) => void;
  /** Ends each ask of a session: its task is no longer the user's own. */
  readonly drop: (workerId: string) => void;
  /** Notes what runs of a session whose program is about to be closed, within a moment. */
  readonly closing: (workerId: string) => Promise<unknown>;
  readonly any: () => boolean;
  /** What runs of the closed sessions, as last noted, each name once. */
  readonly names: () => readonly string[];
  /** Notes what runs of each session, those in `held` too, and ends each ask that nothing running can reach any more. */
  readonly look: (held?: readonly string[]) => Promise<void>;
  readonly clear: () => void;
};
const NOTE_MS = 2000;
export const leftAsking = (table: typeof sessionTable = sessionTable, self = process.pid): LeftAsking => {
  const kept = new Map<() => void, string>();
  /** The processes last seen of each session, by its mark. */
  const seen = new Map<string, readonly Held[]>();
  const endWhere = (over: (mark: string) => boolean, among: readonly (readonly [() => void, string])[] = [...kept]): void => {
    for (const [done, mark] of among) if (over(mark) && kept.delete(done)) done();
  };
  const look: LeftAsking['look'] = async (held = []) => {
    const asked = [...kept], marks = new Set([...asked.map(([, mark]) => mark), ...held.map(sessionMark)]);
    if (marks.size === 0) return;
    const read = await table();
    // Kept where that cannot be read: the next look asks again.
    if (!read.ok) return;
    for (const mark of [...marks, ...seen.keys()]) {
      const rows = marks.has(mark) ? rowsOf(read.value, mark, { self, known: seen.get(mark) ?? [] }) : [];
      if (rows.length === 0) seen.delete(mark); else seen.set(mark, rows);
    }
    endWhere((mark) => !seen.has(mark), asked);
  };
  return {
    look, closing: (workerId) => within(look([workerId]), NOTE_MS),
    keep: (workerId, done) => { kept.set(done, sessionMark(workerId)); },
    drop: (workerId) => { const own = sessionMark(workerId); seen.delete(own); endWhere((mark) => mark === own); },
    any: () => kept.size > 0,
    names: () => [...new Set([...kept.values()].flatMap((mark) => (seen.get(mark) ?? []).map((row) => row.name)))],
    clear: () => { seen.clear(); endWhere(() => true); },
  };
};

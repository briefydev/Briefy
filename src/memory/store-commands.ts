// **A command sent again never runs twice** (scale step 6c, design §4.6; the owner, 2026-10-23: "All mutating, 24 h"):
// each command a client or the phone sends under an id is remembered here — running, done with its answer, or cut —
// for a day, across a restart, which the relay's memory in the daemon never was (a phone's re-send within its minute
// after a restart ran twice). A command still running when its daemon died is not run again: the daemon that finds it
// says it was cut, and the sender sends it anew under a new id if it still wants it.
//
// The table is added beside the schema, not by a version step (the owner's "no version bump", amendments 12:0x): the
// daemon makes it when it opens the store to write, so an older Briefy still opens this store, and a store opened
// read-only (`doctor`) that has none is read as remembering nothing.
import type { Db } from './db.js';
import { attempt, type Result } from '../core/result.js';
import { RELAY } from '../core/relay.js';

/** How long a command's id is remembered: a phone keeps a line sent while the Mac slept, and sends it again on return —
 *  the relay's own word for it (`RELAY.ranMs`). */
const COMMAND_KEPT_MS = RELAY.ranMs;

/** The most of a command's answer kept to say again: past it the id is still remembered, and a re-send hears that it ran. */
const ANSWER_CHARS = 65_536;

/** Where one id stands: new (now taken, running here), running in this daemon, ran (with its answer, where kept), or cut
 *  by the daemon that ran it ending mid-run. */
export type CommandSeen = { readonly state: 'new' } | { readonly state: 'running' } | { readonly state: 'cut' } | { readonly state: 'ran'; readonly answer: string | null };

export type CommandStore = {
  /** Takes `cid` for `life` (this daemon's own name) where it is new, and says where it stands otherwise. */
  readonly commandBegin: (cid: string, life: string, now: number) => Result<CommandSeen, Error>;
  /** It ran: its answer as JSON, kept to say again where it fits. */
  readonly commandEnd: (cid: string, answer: string) => Result<void, Error>;
  /** It was refused, and did nothing: forgotten, so a later send of it may run. */
  readonly commandForget: (cid: string) => Result<void, Error>;
};

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS commands (cid TEXT PRIMARY KEY, at INTEGER NOT NULL, life TEXT NOT NULL, done INTEGER NOT NULL, answer TEXT)',
  'CREATE INDEX IF NOT EXISTS commands_at ON commands (at)',
];

const seenOf = (row: Record<string, unknown>, life: string): CommandSeen => {
  const answer = row['answer'];
  if (Number(row['done']) === 1) return { state: 'ran', answer: typeof answer === 'string' ? answer : null };
  return String(row['life']) === life ? { state: 'running' } : { state: 'cut' };
};

export const commandStore = (db: Db, o: { readonly writes: boolean }): CommandStore => {
  if (o.writes) for (const sql of SCHEMA) db.exec(sql);
  // Prepared on first use: a store opened read-only before any daemon made the table has nothing to prepare against.
  let made: { readonly one: ReturnType<Db['prepare']>; readonly take: ReturnType<Db['prepare']>; readonly end: ReturnType<Db['prepare']>; readonly forget: ReturnType<Db['prepare']>; readonly prune: ReturnType<Db['prepare']> } | null = null;
  const st = (): NonNullable<typeof made> => {
    made ??= {
      one: db.prepare('SELECT done, life, answer FROM commands WHERE cid = ?'),
      take: db.prepare('INSERT INTO commands (cid, at, life, done) VALUES (?, ?, ?, 0)'),
      end: db.prepare('UPDATE commands SET done = 1, answer = ? WHERE cid = ?'),
      forget: db.prepare('DELETE FROM commands WHERE cid = ?'),
      prune: db.prepare('DELETE FROM commands WHERE at < ?'),
    };
    return made;
  };
  return {
    commandBegin: (cid, life, now) =>
      attempt(() => {
        const s = st();
        s.prune.run(now - COMMAND_KEPT_MS);
        const row = s.one.get(cid);
        if (row !== undefined) return seenOf(row, life);
        s.take.run(cid, now, life);
        const taken: CommandSeen = { state: 'new' };
        return taken;
      }),
    commandEnd: (cid, answer) => attempt(() => { st().end.run(answer.length > ANSWER_CHARS ? null : answer, cid); }),
    commandForget: (cid) => attempt(() => { st().forget.run(cid); }),
  };
};

// **A command taken for later outlives the daemon that took it** (2026-10-28, briefy-5a's report): a `/merge` still
// running at 0.6 s is answered as taken and runs on (`harness/front-actions.ts`) — and it ran on in that daemon's memory
// alone, so a restart dropped it with no word: `/merge g188` was taken at 13:19, the daemon restarted at 13:25 for main,
// and no news ever came, nor any queue entry. Each one is kept from acceptance through outcome publication.
// A restart resumes unfinished work or publishes its saved outcome (`front-actions.ts again`).
//
// Made beside the schema, as `store-commands.ts` is, not by a version step: an older Briefy still opens this store.
import type { Db } from './db.js';
import { attempt, type Result } from '../core/result.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

/** Null means its existing merge event already supplies the news. */
const outcome = z.object({ news: z.string().nullable() });
export type LaterOutcome = z.infer<typeof outcome>;
/** An accepted command, retained through publication of its outcome. */
type KeptLater = { readonly id: string; readonly input: string; readonly at: number; readonly outcome: LaterOutcome | null };

/** Starts the id of a command a phone sent: the row says whose it is with no column of its own, so an older Briefy keeps it. */
const PHONES = 'phone-';
export const laterId = (sender: string | undefined): string => `${sender === 'phone' ? PHONES : ''}${randomUUID()}`;
export const sentByPhone = (id: string): boolean => id.startsWith(PHONES);

export type LaterStore = {
  /** Kept from the moment it is taken, under the repo it was typed in. */
  readonly keepLater: (id: string, repo: string, input: string) => Result<void, Error>;
  /** Save the outcome before publishing; a restart publishes it without running the command again. */
  readonly finishLater: (id: string, outcome: LaterOutcome) => Result<void, Error>;
  /** Every command a phone sent and that has not ended, where the phone is cut off: one not begun is not run, by this daemon or
   *  the next, which says so. One under way ends as it does, and its own outcome replaces this one. */
  readonly cutLater: () => Result<void, Error>;
  /** Whether a command kept here and not begun was ended by `cutLater`. */
  readonly laterCut: (id: string) => Result<boolean, Error>;
  /** Its outcome has been published. */
  readonly endLater: (id: string) => Result<void, Error>;
  /** A repo's commands taken and not seen to end, oldest first. */
  readonly laterIn: (repo: string) => Result<readonly KeptLater[], Error>;
  /** Every repo a command was taken in and not seen to end: each attaches at the boot (`restart.ts goOnEverywhere`). */
  readonly laterRepos: () => Result<readonly string[], Error>;
};

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS later (id TEXT PRIMARY KEY, repo TEXT NOT NULL, input TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS later_repo ON later (repo, at)',
  'ALTER TABLE later ADD COLUMN outcome TEXT',
];

export const laterStore = (db: Db, o: { readonly writes: boolean }): LaterStore => {
  if (o.writes) {
    try {
      // One driver call, including the legacy-column migration; reopening may stop only at that final ALTER.
      db.exec(SCHEMA.join(';'));
    } catch (cause: unknown) {
      // Reopening keeps the existing column; every other schema failure must still refuse the store.
      if (!(cause instanceof Error) || cause.message !== 'duplicate column name: outcome') throw cause;
    }
  }
  // Prepared on first use: a store opened read-only before any daemon made the table has nothing to prepare against.
  let made: { readonly keep: ReturnType<Db['prepare']>; readonly finish: ReturnType<Db['prepare']> | null; readonly end: ReturnType<Db['prepare']>; readonly left: ReturnType<Db['prepare']>; readonly phones: ReturnType<Db['prepare']>; readonly ended: ReturnType<Db['prepare']>; readonly repos: ReturnType<Db['prepare']> } | null = null;
  const st = (): NonNullable<typeof made> => {
    made ??= {
      keep: db.prepare('INSERT OR IGNORE INTO later (id, repo, input, at) VALUES (?, ?, ?, ?)'),
      finish: o.writes ? db.prepare('UPDATE later SET outcome = ? WHERE id = ?') : null,
      end: db.prepare('DELETE FROM later WHERE id = ?'),
      left: db.prepare('SELECT * FROM later WHERE repo = ? ORDER BY at, rowid'),
      phones: db.prepare('SELECT id, input FROM later WHERE outcome IS NULL AND id LIKE ?'),
      ended: db.prepare('SELECT 1 FROM later WHERE id = ? AND outcome IS NOT NULL'),
      repos: db.prepare('SELECT DISTINCT repo FROM later'),
    };
    return made;
  };
  const finishLater: LaterStore['finishLater'] = (id, result) => attempt(() => {
    const write = st().finish;
    if (write === null) throw new Error('the deferred command store is read-only');
    if (Number(write.run(JSON.stringify(outcome.parse(result)), id).changes) !== 1) throw new Error(`no deferred command ${id} to finish`);
  });
  return {
    keepLater: (id, repo, input) => attempt(() => { st().keep.run(id, repo, input, Date.now()); }),
    finishLater,
    cutLater: () => attempt(() => {
      for (const r of st().phones.all(`${PHONES}%`)) {
        const cut = finishLater(String(r['id']), { news: `${String(r['input'])}: the phone that sent it was cut off, so it is not taken up again` });
        if (!cut.ok) throw cut.error;
      }
    }),
    laterCut: (id) => attempt(() => st().ended.all(id).length > 0),
    endLater: (id) => attempt(() => { st().end.run(id); }),
    laterIn: (repo) => attempt(() => st().left.all(repo).map((r) => ({ id: String(r['id']), input: String(r['input']), at: Number(r['at']), outcome: typeof r['outcome'] === 'string' ? outcome.parse(JSON.parse(r['outcome'])) : null }))),
    laterRepos: () => attempt(() => st().repos.all().map((r) => String(r['repo']))),
  };
};

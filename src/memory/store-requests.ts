// **A line a client named, kept past the daemon that took it** (front-door E1, docs/research/front-door-2026-10-27.md):
// `briefy say --request-id` names a line so a script's retry after a lost answer is answered once, never filed twice —
// and a line's name lived only in the daemon's memory (`harness/turn-join.ts`), so a retry after a restart filed the
// work again. Each named line is kept here when it is taken, with its words, and its answer once it has one: a retry
// under the name hears that answer, the same name on other words is refused, and a line taken by a Briefy that stopped
// before it answered is said so — never run a second time. Answered rows are bounded; pending and cut-filed identities survive until explicitly answered.
import { transact, type Db } from './db.js';
import { attempt, type Result } from '../core/result.js';

/** A named line: the words it was taken with, when, and its answer as JSON once it has one (`turn-join.ts kept`). */
type KeptRequest = { readonly input: string; readonly at: number; readonly answer: string | null; readonly goal?: string };
/** One page of a repo's named lines, newest first, and where the next one starts — null on the last (`action.list`). */
export type RequestPage = { readonly rows: readonly (KeptRequest & { readonly ref: string })[]; readonly next: string | null };

export type RequestStore = {
  readonly findRequest: (repo: string, ref: string, include?: 'goal') => Result<KeptRequest | null, Error>;
  /** Taken under its name, with no answer yet; one already under it is left as it is. */
  readonly takeRequest: (repo: string, ref: string, input: string) => Result<{ readonly inserted: boolean; readonly request: KeptRequest }, Error>;
  readonly answerRequest: (repo: string, ref: string, answer: string) => Result<void, Error>;
  /** At most `limit` named lines, newest first, after the one `after` names (the last page's `next`). */
  readonly requestsIn: (repo: string, page: { readonly limit?: number | undefined; readonly after?: string | undefined }) => Result<RequestPage, Error>;
};

/** v49: the named lines, newest by `at`. */
export const REQUESTS_V49: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS requests (repo TEXT NOT NULL, ref TEXT NOT NULL, input TEXT NOT NULL, at INTEGER NOT NULL, answer TEXT, PRIMARY KEY (repo, ref))',
  'CREATE INDEX IF NOT EXISTS requests_at ON requests (at)',
];

/** How many answered lines are kept; pending and cut-filed identities are retained separately. */
const REQUESTS_KEPT = 5000;
/** The most named lines one page holds, and how many a page asked for no number holds. */
const REQUESTS_PAGE_MAX = 200;
const REQUESTS_PAGE = 20;
/** A page's cursor: the row id of the last line on the page before it. */
const CURSOR = /^\d+$/u;

/** A row as the store reads it, or null for none. */
const keptOf = (row: Record<string, unknown> | undefined): KeptRequest | null => {
  if (row === undefined) return null;
  const input = row['input'], at = row['at'], answer = row['answer'];
  if (typeof input !== 'string' || typeof at !== 'number' || !Number.isFinite(at) || (answer !== null && typeof answer !== 'string')) throw new Error('request receipt is unreadable');
  const goal = row['goal'];
  return { input, at, answer, ...(typeof goal === 'string' ? { goal } : {}) };
};

/** Where a page starts and how many it holds — a cursor not shaped as `next`, or a size out of bounds, is refused. */
const boundsOf = (page: { readonly limit?: number | undefined; readonly after?: string | undefined }): { readonly before: number; readonly limit: number } => {
  if (page.after !== undefined && !CURSOR.test(page.after)) throw new Error(`no page starts after '${page.after}': ask again from the first page`);
  const limit = page.limit ?? REQUESTS_PAGE;
  if (!Number.isInteger(limit) || limit < 1 || limit > REQUESTS_PAGE_MAX) throw new Error(`a page holds 1 to ${String(REQUESTS_PAGE_MAX)} requests, not ${String(limit)}`);
  return { before: page.after === undefined ? Number.MAX_SAFE_INTEGER : Number(page.after), limit };
};

export const requestStore = (db: Db): RequestStore => {
  // Only a client following a named request needs the parent goal. Read both in the same indexed query.
  const one = db.prepare(`SELECT r.input, r.at, r.answer, CASE WHEN ? THEN (
    SELECT g.id FROM goals g WHERE g.request_repo = r.repo AND g.request_ref = r.ref
      AND g.request_at = r.at AND g.request_origin = 'front' ORDER BY g.at DESC, g.rowid DESC LIMIT 1
    ) END AS goal FROM requests r WHERE r.repo = ? AND r.ref = ?`);
  const page = db.prepare('SELECT rowid AS rid, ref, input, at, answer FROM requests WHERE repo = ? AND rowid < ? ORDER BY rowid DESC LIMIT ?');
  const take = db.prepare('INSERT OR IGNORE INTO requests (repo, ref, input, at, answer) VALUES (?, ?, ?, ?, NULL) RETURNING ref');
  const answer = db.prepare('UPDATE requests SET answer = ? WHERE repo = ? AND ref = ?');
  // Pending and cut-filed rows cannot be evicted: losing their identity would authorize replay.
  // The current row survives even when older answered rows have future timestamps.
  const prune = db.prepare("DELETE FROM requests WHERE answer IS NOT NULL AND json_valid(answer) AND json_extract(CASE WHEN json_valid(answer) THEN answer ELSE '{}' END, '$.cut') IS NOT 1 AND NOT EXISTS (SELECT 1 FROM invocations i WHERE i.request_repo = requests.repo AND i.request_ref = requests.ref) AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.request_repo = requests.repo AND t.request_ref = requests.ref) AND NOT EXISTS (SELECT 1 FROM goals g WHERE g.request_repo = requests.repo AND g.request_ref = requests.ref) AND NOT (repo = ? AND ref = ?) AND rowid NOT IN (SELECT rowid FROM requests WHERE answer IS NOT NULL ORDER BY at DESC LIMIT ?)");
  return {
    findRequest: (repo, ref, include) => attempt(() => keptOf(one.get(include === 'goal' ? 1 : 0, repo, ref))),
    takeRequest: (repo, ref, input) =>
      attempt(() => {
        if (db.inTransaction()) throw new Error('request intake needs its own durable commit before dispatch');
        return transact(db, () => {
          // Bun run().changes includes trigger writes; RETURNING identifies the inserted row itself.
          const inserted = take.get(repo, ref, input, Date.now()) !== undefined;
          prune.run(repo, ref, REQUESTS_KEPT);
          const request = keptOf(one.get(0, repo, ref));
          if (request === null) throw new Error('request intake receipt disappeared');
          if (inserted && request.input !== input) throw new Error('request intake receipt words changed before commit');
          return { inserted, request };
        });
      }),
    answerRequest: (repo, ref, said) =>
      attempt(() => {
        answer.run(said, repo, ref);
      }),
    requestsIn: (repo, asked) =>
      attempt(() => {
        const { before, limit } = boundsOf(asked);
        // One row past the page says whether another page follows, with no count over the table.
        const rows = page.all(repo, before, limit + 1);
        const shown = rows.slice(0, limit).flatMap((r) => {
          const kept = keptOf(r);
          return kept === null ? [] : [{ ...kept, ref: String(r['ref']) }];
        });
        return { rows: shown, next: rows.length > limit ? String(rows[limit - 1]?.['rid']) : null };
      }),
  };
};

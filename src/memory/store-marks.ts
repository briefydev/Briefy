// A repo's identity beside its path, and the rows that move with it.
//
// Every table that names a repo names it by path, and a path is not a repo: the owner deleted `~/Desktop/f_0`
// and made an empty folder there, and the empty folder inherited 37 facts and six tasks that were about a
// project that no longer existed (2026-09-15). The mark is what tells the two apart — the `briefy.id` the
// daemon writes into a repo's own git config, remembered here beside the path it was seen at, with the root
// commits as the one clue left when a fresh clone has no id yet.
//
// When a path turns out to hold a different repo, nothing is deleted: every row filed under the path is re-keyed
// under a spelling no folder can have (`previousKey`, core/repo.ts), where `/repo` still lists it and `^Z` still
// brings it back. The five UPDATEs and the mark's own move live here, in one transaction, because the idea is one
// — "a repo's rows move" — and five three-line additions across five files is the duplication jscpd names (R7).
import { transact, type Db } from './db.js';
import { attempt, type Result } from '../core/result.js';

export type RepoMark = {
  readonly repo: string;
  /** The `briefy.id` in the repo's git config; what a re-attach compares before trusting the path. */
  readonly id: string;
  /** The root commits of every branch when the mark was made, sorted; `[]` for a repo that was unborn then. */
  readonly roots: readonly string[];
  readonly at: number;
};

/** What a re-key carried, for the one sentence that says so. */
type Moved = { readonly facts: number; readonly tasks: number };

export type MarkStore = {
  readonly markOf: (repo: string) => Result<RepoMark | null, Error>;
  /** Every path this id was seen at — the way back for a repo that moved, or was put back from the Trash. */
  readonly marksById: (id: string) => Result<readonly RepoMark[], Error>;
  readonly setMark: (mark: Omit<RepoMark, 'at'>, at: number) => Result<void, Error>;
  /** The mark at a key goes, and nothing else: what ends a set-aside's receipt once its rows are adopted (`renew.ts`). */
  readonly dropMark: (repo: string) => Result<void, Error>;
  /** Whether anything is filed under this path — a task, a fact, a goal, a grant. The transcript alone does not
   *  count: a folder that was never a repo has a chat of its own stamped with its path. */
  readonly hasRows: (repo: string) => Result<boolean, Error>;
  /** Every spelling any row is filed under, for the reconcile that spells them alike. */
  readonly repoKeys: () => Result<readonly string[], Error>;
  /** How many facts are scoped to this path — what `/repo` says a set-aside still holds. */
  readonly factsUnder: (repo: string) => Result<number, Error>;
  /** Every row filed under `from` moves under `to`: facts' scope, tasks, goals, grants, the transcript's stamp and
   *  the mark itself. `eventsBefore` keeps the events of the attach that is doing the moving where they are. */
  readonly rekeyRepo: (from: string, to: string, o?: { readonly eventsBefore?: number }) => Result<Moved, Error>;
};

/** v21: a repo's identity beside its path, so a new repo at a known path is told apart from the one that was there. */
export const MARKS_V21: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS repo_marks (repo TEXT PRIMARY KEY, id TEXT NOT NULL, roots TEXT NOT NULL, at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS repo_marks_id ON repo_marks (id)',
];

/** The roots column is a JSON array of shas; anything else reads as no roots, which only ever costs a re-walk. */
const rootsOf = (json: unknown): readonly string[] => {
  const parsed = attempt((): unknown => JSON.parse(typeof json === 'string' ? json : '[]'));
  return parsed.ok && Array.isArray(parsed.value) ? parsed.value.map(String) : [];
};

const markRow = (row: Record<string, unknown>): RepoMark => ({ repo: String(row['repo']), id: String(row['id']), roots: rootsOf(row['roots']), at: Number(row['at']) });

/** The tables a repo path is a column of, with the column's name. */
const KEYED: readonly string[] = ['memory_scope', 'tasks', 'goals', 'grants', 'memory_declared'];

export const markStore = (db: Db, rekeyTasks: (from: string, to: string) => void, factsMoved: () => void): MarkStore => {
  const one = db.prepare('SELECT * FROM repo_marks WHERE repo = ?');
  const byId = db.prepare('SELECT * FROM repo_marks WHERE id = ? ORDER BY at ASC');
  const put = db.prepare('INSERT OR REPLACE INTO repo_marks (repo, id, roots, at) VALUES (?, ?, ?, ?)');
  const some = db.prepare(KEYED.map((t) => `SELECT 1 FROM ${t} WHERE repo = ?`).join(' UNION ALL ') + ' LIMIT 1');
  const keys = db.prepare(`${KEYED.map((t) => `SELECT DISTINCT repo FROM ${t} WHERE repo IS NOT NULL AND repo <> ''`).join(' UNION ')} UNION SELECT DISTINCT json_extract(body, '$.repo') AS repo FROM events WHERE json_extract(body, '$.repo') IS NOT NULL AND json_extract(body, '$.repo') <> '' UNION SELECT DISTINCT repo FROM repo_marks`);
  const facts = db.prepare('SELECT COUNT(*) AS n FROM memory_scope WHERE repo = ?');
  // What files state is read again at the next start, from the files at the path then: a mark never moves with the rows.
  const moves = KEYED.map((t) => db.prepare(t === 'memory_declared' ? 'DELETE FROM memory_declared WHERE repo <> ? AND repo = ?' : `UPDATE ${t} SET repo = ? WHERE repo = ?`));
  const moveEvents = db.prepare("UPDATE events SET body = json_set(body, '$.repo', ?) WHERE json_extract(body, '$.repo') = ? AND (? IS NULL OR at < ?)");
  // The mark moves in two statements because its path is the PRIMARY KEY: an UPDATE onto a spelling that already
  // carries a mark throws, and the spelling that is already there is the one to keep.
  const copyMark = db.prepare('INSERT OR IGNORE INTO repo_marks (repo, id, roots, at) SELECT ?, id, roots, at FROM repo_marks WHERE repo = ?');
  const dropMark = db.prepare('DELETE FROM repo_marks WHERE repo = ?');
  return {
    markOf: (repo) =>
      attempt(() => {
        const row = one.get(repo);
        return row === undefined ? null : markRow(row);
      }),
    marksById: (id) => attempt(() => byId.all(id).map(markRow)),
    dropMark: (repo) =>
      attempt(() => {
        dropMark.run(repo);
      }),
    setMark: (mark, at) =>
      attempt(() => {
        put.run(mark.repo, mark.id, JSON.stringify([...mark.roots].sort()), at);
      }),
    hasRows: (repo) =>
      attempt(() => {
        return some.get(...KEYED.map(() => repo)) !== undefined;
      }),
    repoKeys: () => attempt(() => keys.all().map((r) => String(r['repo']))),
    factsUnder: (repo) => attempt(() => Number(facts.get(repo)?.['n'] ?? 0)),
    rekeyRepo: (from, to, o = {}) =>
      attempt(() => {
        const moved = transact(db, () => {
          const [facts, tasks] = moves.map((m) => Number(m.run(to, from).changes));
          const before = o.eventsBefore ?? null;
          moveEvents.run(to, from, before, before);
          copyMark.run(to, from);
          dropMark.run(from);
          return { facts: facts ?? 0, tasks: tasks ?? 0 };
        });
        // Tasks moved outside updateTask: replace their kept contributions only after the transaction commits — and the
        // facts' kept lists, which a fact's repo and the repos that declare it decide (`store-memories.ts byKind`).
        if (moved.tasks > 0) rekeyTasks(from, to);
        factsMoved();
        return moved;
      }),
  };
};

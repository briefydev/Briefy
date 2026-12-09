// The pull request a task opened, kept (row 1, 2026-09-24): `/pr` used to push, open, print the URL and forget
// it — a second `/pr` failed with "already exists", and nothing could watch the PR's CI, its comments or its
// merge, because nothing knew there was one. One row per piece of work (a task or a goal); the watch
// (`harness/pr-watch.ts`) reads these rows and writes what it has already said back into them, so a daemon
// restart neither repeats a notice nor loses the count that stops a loop.
import { attempt, type Result } from '../core/result.js';
import type { Db } from './db.js';
import { prFacts, type PrFacts, type PrWire } from '../core/rpc.js';
import { guardLifecycle, lifecycleSources, LIFECYCLE, type LifecyclePatch } from '../core/lifecycle.js';

export type PrRow = {
  /** The task or goal that opened it: `4`, `g2`. */
  readonly workId: string;
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  /** The branch the PR targets, and the branch it carries. */
  readonly base: string;
  readonly branch: string;
  /** The commit Briefy last pushed to it — the only head it will ever merge (the head guard). */
  readonly pushed: string;
  /** Raw persisted value; unknown states must not become watched open PRs. */
  readonly state: string;
  /** Every notice already acted on, as keys (`<sha>:ci:test`, `comment:123`): one notice per (commit, result). */
  readonly seen: readonly string[];
  /** How many fixes each failure has had (`ci:test` → 1). A second one is a loop, and the watch stops. */
  readonly tries: Readonly<Record<string, number>>;
  /** The fix task in flight for this PR, '' while none is. One at a time: a second red while one runs waits. */
  readonly fixing: string;
  /** What that fix answers, so the reply "fixed in <sha>" lands on the right thread even after a restart. */
  readonly answering: readonly Answering[];
  readonly updatedAt: number;
  readonly facts?: PrFacts;
  readonly readError?: string;
};

/** A comment a fix answers: its key, and its review thread ('' for a plain comment). */
type Answering = { readonly key: string; readonly thread: string };

export type PrPatch = Partial<Omit<PrRow, 'workId' | 'updatedAt'>> & LifecyclePatch;

/** What a client is shown of a repo's pull requests (the board, 2026-09-24): the state and the fix in flight — not
 *  what the watch remembers to stay quiet (`seen`, `tries`, `answering`), which is the daemon's own business. */
export const shownPrs = (store: Pick<PrStore, 'prsOf'>, repo: string): Result<readonly PrWire[], Error> => {
  const rows = store.prsOf(repo);
  return rows.ok ? { ok: true, value: rows.value.map((r) => ({ workId: r.workId, number: r.number, url: r.url, base: r.base, branch: r.branch, state: r.state, fixing: r.fixing, ...(r.facts === undefined ? {} : { facts: r.facts }), ...(r.readError === undefined ? {} : { readError: r.readError }) })) } : rows;
};

export type PrStore = {
  readonly prOf: (workId: string) => Result<PrRow | null, Error>;
  /** Every PR filed under this repo; the watch reads the open ones. */
  readonly prsOf: (repo: string) => Result<readonly PrRow[], Error>;
  /** A new row, or a patch onto the row already there. */
  readonly keepPr: (workId: string, patch: PrPatch) => Result<void, Error>;
};

/** v30 (row 1): the PR a task opened, and what the watch has already said about it. */
export const PRS_V30: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS prs (work_id TEXT PRIMARY KEY, repo TEXT NOT NULL DEFAULT '', number INTEGER NOT NULL DEFAULT 0, url TEXT NOT NULL DEFAULT '', base TEXT NOT NULL DEFAULT '', branch TEXT NOT NULL DEFAULT '', pushed TEXT NOT NULL DEFAULT '', state TEXT NOT NULL DEFAULT 'open', seen TEXT NOT NULL DEFAULT '[]', tries TEXT NOT NULL DEFAULT '{}', fixing TEXT NOT NULL DEFAULT '', answering TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL DEFAULT 0)",
  'CREATE INDEX IF NOT EXISTS prs_repo ON prs (repo)',
];
export const PRS_V48: readonly string[] = ['ALTER TABLE prs ADD COLUMN facts TEXT', "ALTER TABLE prs ADD COLUMN read_error TEXT NOT NULL DEFAULT ''"];

const json = (text: unknown, fallback: unknown): unknown => {
  const parsed = attempt((): unknown => JSON.parse(typeof text === 'string' ? text : ''));
  return parsed.ok ? parsed.value : fallback;
};

const seenOf = (text: unknown): readonly string[] => {
  const v = json(text, []);
  return Array.isArray(v) ? v.map(String) : [];
};

const triesOf = (text: unknown): Readonly<Record<string, number>> => {
  const v = json(text, {});
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).map(([k, n]) => [k, Number(n)])) : {};
};

const answeringOf = (text: unknown): readonly Answering[] => {
  const v = json(text, []);
  return Array.isArray(v) ? v.filter((a): a is Record<string, unknown> => typeof a === 'object' && a !== null).map((a) => ({ key: String(a['key']), thread: typeof a['thread'] === 'string' ? a['thread'] : '' })) : [];
};

const factsOf = (value: unknown): { readonly facts?: PrFacts } => {
  if (value === null) return {};
  return { facts: prFacts.parse(json(value, null)) };
};

const prRow = (row: Record<string, unknown>): PrRow => ({
  workId: String(row['work_id']),
  repo: String(row['repo']),
  number: Number(row['number']),
  url: String(row['url']),
  base: String(row['base']),
  branch: String(row['branch']),
  pushed: String(row['pushed']),
  state: String(row['state']),
  seen: seenOf(row['seen']),
  tries: triesOf(row['tries']),
  fixing: String(row['fixing']),
  answering: answeringOf(row['answering']),
  updatedAt: Number(row['updated_at']),
  ...factsOf(row['facts']),
  readError: String(row['read_error']),
});

export const prStore = (db: Db): PrStore => {
  const one = db.prepare('SELECT * FROM prs WHERE work_id = ?');
  const all = db.prepare('SELECT * FROM prs WHERE repo = ? ORDER BY updated_at ASC');
  const add = db.prepare('INSERT OR IGNORE INTO prs (work_id) SELECT ? WHERE ? IS NULL OR ? IN (SELECT value FROM json_each(?))');
  // COALESCE on every column, the board's own trick: one statement serves every partial patch.
  const patch = db.prepare('UPDATE prs SET repo = COALESCE(?, repo), number = COALESCE(?, number), url = COALESCE(?, url), base = COALESCE(?, base), branch = COALESCE(?, branch), pushed = COALESCE(?, pushed), state = COALESCE(?, state), seen = COALESCE(?, seen), tries = COALESCE(?, tries), fixing = COALESCE(?, fixing), answering = COALESCE(?, answering), facts = COALESCE(?, facts), read_error = COALESCE(?, read_error), updated_at = ? WHERE work_id = ? AND (? IS NULL OR state IN (SELECT value FROM json_each(?)))');
  const read = (workId: string): PrRow | null => {
    const row = one.get(workId);
    return row === undefined ? null : prRow(row);
  };
  return {
    prOf: (workId) => attempt(() => read(workId)),
    prsOf: (repo) => attempt(() => all.all(repo).map(prRow)),
    keepPr: (workId, p) =>
      attempt(() => {
        const allowed = lifecycleSources('pr', p.state, p.fromStates);
        const sources = allowed === null ? null : JSON.stringify(allowed);
        const facts = p.facts === undefined ? undefined : JSON.stringify(prFacts.parse(p.facts));
        add.run(workId, sources, LIFECYCLE.pr.initial, sources);
        const cols = [p.repo, p.number, p.url, p.base, p.branch, p.pushed, p.state, p.seen === undefined ? undefined : JSON.stringify(p.seen), p.tries === undefined ? undefined : JSON.stringify(p.tries), p.fixing, p.answering === undefined ? undefined : JSON.stringify(p.answering), facts, p.readError];
        if (Number(patch.run(...cols.map((v) => v ?? null), Date.now(), workId, sources, sources).changes) === 0) {
          const row = read(workId);
          guardLifecycle('pr', row?.state ?? LIFECYCLE.pr.initial, p.state, p.fromStates);
          throw new Error(`PR ${workId} changed during its update`);
        }
      }),
  };
};

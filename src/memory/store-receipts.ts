// **A check that passed, kept with exactly what it passed on**: the receipts a later
// verify round, a fix round or the merge reads before it runs the same check again (`harness/receipts.ts`). Kept in
// Briefy's own store, which every jail is denied, so no worker can write one for its own tree; bounded, so a busy
// machine's thousands of green checks never grow the cache past the newest few. Completion events retain their
// proofs as history; abandoned verification proofs share the bounded cache with reusable checks.
import { transact, type Db } from './db.js';
import { attempt, type Result } from '../core/result.js';

/** One green check: `key` hashes every input it was run on (`receipts.ts keyOf`); `repo`, `tree`, `head` and `name` are
 *  said beside it so a reader can tell what it vouches for; `body` is the check's verdict as JSON. */
type Receipt = {
  readonly key: string;
  readonly repo: string;
  readonly tree: string;
  readonly head: string;
  readonly name: string;
  readonly at: number;
  readonly body: string;
};

export type ReceiptStore = {
  readonly findReceipt: (key: string) => Result<Receipt | null, Error>;
  /** Event-referenced proofs stay; unreferenced receipts share the `RECEIPTS_KEPT` cache limit. */
  readonly keepReceipt: (receipt: Receipt) => Result<void, Error>;
};

/** v43: the receipts of green checks, newest first by `at`. */
export const RECEIPTS_V43: readonly string[] = [
  'CREATE TABLE IF NOT EXISTS receipts (key TEXT PRIMARY KEY, repo TEXT NOT NULL, tree TEXT NOT NULL, head TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS receipts_at ON receipts (at)',
];

/** How many unreferenced receipts are kept, including proofs whose completion never committed. */
const RECEIPTS_KEPT = 2000;

const receiptRow = (row: Record<string, unknown>): Receipt => ({ key: String(row['key']), repo: String(row['repo']), tree: String(row['tree']), head: String(row['head']), name: String(row['name']), at: Number(row['at']), body: String(row['body']) });

/** The receipt an event keeps as history, read off its body; null for every other event. Each type has one place for it. */
const REFERENCED = `CASE WHEN type IN ('task.done', 'task.reverted') AND json_type(body, '$.completion.receipt') = 'text' THEN json_extract(body, '$.completion.receipt')
    WHEN type IN ('goal.approved', 'goal.parts-recorded') AND json_type(body, '$.planReceipt') = 'text' THEN json_extract(body, '$.planReceipt')
    WHEN type = 'task.reviewed' AND json_type(body, '$.checkReceipt') = 'text' THEN json_extract(body, '$.checkReceipt')
    WHEN type = 'review.priced' AND json_type(body, '$.inputReceipt') = 'text' THEN json_extract(body, '$.inputReceipt')
    WHEN type = 'goal.done' AND json_type(body, '$.completion') = 'text' THEN json_extract(body, '$.completion') END`;

/** **The receipts events refer to, as an index** (2026-11-23): every save prunes, and the prune read the body of every
 *  completion, review and approval event to learn which receipts are history, then every `task.alert` once for each
 *  unsettled record, and all of it twice: 0.2-1.8 s of the daemon's loop a save on the owner's store (383 slow-loop
 *  lines). The index holds only the rows that name a receipt, so the prune reads it and no event body. Made where
 *  missing at every writer's open, like `EVENTS_BY_REPO`: no column, no version. */
export const EVENTS_BY_RECEIPT = `CREATE INDEX IF NOT EXISTS events_receipt ON events (${REFERENCED}) WHERE ${REFERENCED} IS NOT NULL`;

/** The alert that vouches for an unsettled record, sought among its own task's events (`events_task`) — the `+` keeps
 *  the planner off the type index, which walks every alert in the store. The body's own task id is still compared as
 *  it was, so the index only narrows what is read. */
const alertFor = (task: string, rest: string): string => `EXISTS (
      SELECT 1 FROM events e WHERE e.task_id = json_extract(receipts.body, '${task}') AND +e.type = 'task.alert'
      AND json_extract(e.body, '$.why') = receipts.key AND json_extract(e.body, '$.taskId') = json_extract(receipts.body, '${task}')
      AND ${rest})`;
const UNRESOLVED = `name = 'native-assignment' AND CASE WHEN json_valid(body) THEN
    json_extract(body, '$.kind') = 'native-assignment' AND key = 'native-assignment:' || json_extract(body, '$.id')
    AND json_extract(body, '$.state') IN ('intent', 'observed') AND ${alertFor('$.taskId', `json_extract(e.body, '$.kind') = 'declared'
      AND json_extract(e.body, '$.detail') IN ('Native assignment intent recorded.', 'Native assignment observed recorded.')`)}
    ELSE 0 END`;
const PUBLICATION = `name = 'pr-publication' AND CASE WHEN json_valid(body) THEN
    json_extract(body, '$.kind') = 'pr-publication' AND key = 'pr-publication:' || json_extract(body, '$.workId') AND json_extract(body, '$.state') IN ('planned', 'pushing', 'pushed', 'creating')
    AND ${alertFor('$.workId', `json_extract(e.body, '$.kind') = 'pr' AND json_extract(e.body, '$.detail') = 'PR publication intent recorded.'`)}
    ELSE 0 END`;
const CACHED = `NOT COALESCE((${UNRESOLVED}) OR (${PUBLICATION}), 0) AND key NOT IN (
    SELECT ${REFERENCED} FROM events WHERE ${REFERENCED} IS NOT NULL
    UNION SELECT json_extract(body, '$.input') FROM receipts WHERE name = 'independent-review-check' AND CASE WHEN json_valid(body) THEN json_type(body, '$.input') = 'text' ELSE 0 END
  )`;
/** Every unreferenced receipt past the newest few (the second parameter), read once. The receipt being saved (the
 *  first) leads that order, so it survives even if another writer's clock was ahead. */
export const PRUNE_RECEIPTS = `DELETE FROM receipts WHERE key IN (SELECT key FROM receipts WHERE ${CACHED} ORDER BY (key = ?) DESC, at DESC, key DESC LIMIT -1 OFFSET ?)`;

export const receiptStore = (db: Db): ReceiptStore => {
  const one = db.prepare('SELECT * FROM receipts WHERE key = ?');
  const put = db.prepare('INSERT OR REPLACE INTO receipts (key, repo, tree, head, name, at, body) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const prune = db.prepare(PRUNE_RECEIPTS);
  return {
    findReceipt: (key) =>
      attempt(() => {
        const row = one.get(key);
        return row === undefined ? null : receiptRow(row);
      }),
    keepReceipt: (r) =>
      attempt(() => {
        transact(db, () => {
          put.run(r.key, r.repo, r.tree, r.head, r.name, r.at, r.body);
          prune.run(r.key, RECEIPTS_KEPT);
        });
      }),
  };
};

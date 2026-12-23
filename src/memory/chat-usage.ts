// What one folder's chat has used since its conversation started: the ledger's rows of every call the chat made. A call
// that reported nothing is kept, so a reader can say so instead of leaving it out.
import { attempt, type Result } from '../core/result.js';
import type { Usage } from '../providers/types.js';
import type { Db } from './db.js';

/** One ledger row of a call: `id` names the call, which has a row for each model it used, and one with no `usage` where it
 *  reported none. `model`: the one the chat was on; `served`: the one the row names, '' where it names none. `path`: the candidate the chat was on. `mine`: made for a line sent, not for Briefy itself. `whole`: all its tokens were
 *  reported. */
export type ChatCall = { readonly id: string; readonly path: string; readonly model: string; readonly served: string; readonly mine: boolean; readonly whole: boolean; readonly usage: Usage | null; readonly costUsd: number };
/** Where the conversation starts: its clear's seq, 0 for none, and the earliest millisecond it can have started. */
type Start = { readonly seq: number; readonly at: number };
export type ChatUsageStore = {
  /** The newest `most` calls, and whether older ones were left out. Null for no repo: every folder without one books its
   *  calls under the same empty key. */
  readonly chatUsage: (repo: string, start: Start, most: number) => Result<{ readonly calls: readonly ChatCall[]; readonly older: boolean } | null, Error>;
};

/** A chat's calls by when they were made, so its newest are read without walking the repo's others. Made where missing at
 *  every writer's open, like `EVENTS_BY_REPO`: no column, no version. */
export const CALLS_BY_CHAT = "CREATE INDEX IF NOT EXISTS invocations_chat ON invocations (request_repo, at, id) WHERE worker_id = 'front' AND task_id IS NULL";

const callOf = (row: Record<string, unknown>): ChatCall => ({
  id: String(row['id']), path: String(row['path']), model: String(row['model']), served: typeof row['served'] === 'string' ? row['served'] : '', mine: row['origin'] !== 'legacy-work', whole: row['usage_state'] === 'complete',
  usage: row['input'] === null ? null : { input: Number(row['input']), output: Number(row['output']), cacheRead: Number(row['cache_read']), cacheWrite: Number(row['cache_write']), ...(row['cache_known'] === 0 ? { cacheKnown: false } : {}) },
  costUsd: Number(row['cost_usd'] ?? 0),
});

export const chatUsageStore = (db: Db): ChatUsageStore => {
  // One read, so where the chat starts and its calls agree: always a row, its `began` null where that start is gone.
  // A call on its way has nothing to say yet. One asked for a task is the task's.
  const read = db.prepare(`WITH start AS (SELECT CASE WHEN ?1 = 0 THEN 0 ELSE (SELECT at FROM events WHERE seq = ?1 AND type = 'chat.cleared') END AS began),
    calls AS (SELECT id, at, start, usage_state FROM invocations WHERE request_repo = ?2 AND at >= MAX((SELECT began FROM start), ?3) AND worker_id = 'front' AND task_id IS NULL
      AND (ledger_id IS NOT NULL OR consumer_outcome IS NOT NULL) ORDER BY at DESC, id DESC LIMIT ?4)
    SELECT s.began, i.id, json_extract(i.start, '$.path') AS path, json_extract(i.start, '$.model') AS model, json_extract(i.start, '$.parent.origin') AS origin,
    i.usage_state, u.model AS served, u.input, u.output, u.cache_read, u.cache_write, u.cache_known, u.cost_usd
    FROM start s LEFT JOIN calls i ON 1 LEFT JOIN usage u ON u.invocation_id = i.id ORDER BY i.at, i.id, u.id`);
  return {
    chatUsage: (repo, { seq, at }, most) => attempt(() => {
      if (repo === '') return null;
      // One more than is asked for, to know whether there are older ones.
      const rows = read.all(seq, repo, at, most + 1);
      if (rows.some((row) => row['began'] === null)) throw new Error('where this chat starts could not be read');
      const calls = rows.filter((row) => row['id'] !== null).map(callOf), ids = new Set(calls.map((call) => call.id));
      const [oldest] = ids;
      return ids.size > most ? { calls: calls.filter((call) => call.id !== oldest), older: true } : { calls, older: false };
    }),
  };
};

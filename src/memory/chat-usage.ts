// What one folder's chat has used since its conversation started: the ledger's rows of every call the chat made. A call
// that reported nothing is kept, so a reader can say so instead of leaving it out.
import { attempt, type Result } from '../core/result.js';
import type { Usage } from '../providers/types.js';
import type { Db } from './db.js';
import type { EventWindow } from './store-events.js';

/** The marks a stretch of a chat opens and ends at, in SQL. */
const MARKS = "('chat.cleared', 'chat.restored')";

/** One ledger row of a call: `id` names the call, which has a row for each model it used, and one with no `usage` where it
 *  reported none. `model`: the one the chat was on; `served`: the one the row names, '' where it names none. `path`: the candidate the chat was on. `mine`: made for a line sent, not for Briefy itself. `whole`: all its tokens were
 *  reported. */
export type ChatCall = { readonly id: string; readonly path: string; readonly model: string; readonly served: string; readonly mine: boolean; readonly whole: boolean; readonly usage: Usage | null; readonly costUsd: number };
/** The chat's stretches by the seqs of the marks that open and end each, 0 for the folder's first line and no end for the
 *  open one; with the earliest millisecond it can have started. */
type Start = readonly EventWindow[];
export type ChatUsageStore = {
  /** The newest `most` calls, and whether older ones were left out. Null for no repo: every folder without one books its
   *  calls under the same empty key. */
  readonly chatUsage: (repo: string, start: Start, most: number) => Result<{ readonly calls: readonly ChatCall[]; readonly older: boolean } | null, Error>;
  /** How many ledger rows stamped at or after `since` are the chat's own calls, made for no line: under the filter
   *  `store-usage.ts usage` reads the rows by, so the two counts agree. */
  readonly ownUsage: (filter: { readonly since?: number }) => Result<number, Error>;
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
  // One read, so where the chat's stretches lie and its calls agree: always a row, its `gone` counting the marks of a
  // stretch that are gone. A call on its way has nothing to say yet. One asked for a task is the task's.
  const read = db.prepare(`WITH spans AS (SELECT json_extract(value, '$[0]') AS s, json_extract(value, '$[1]') AS b FROM json_each(?1)),
    bounds AS (SELECT CASE WHEN s = 0 THEN 0 ELSE (SELECT at FROM events WHERE seq = s AND type IN ${MARKS}) END AS began,
      CASE WHEN b IS NULL THEN ?5 ELSE (SELECT at FROM events WHERE seq = b AND type IN ${MARKS}) END AS ended FROM spans),
    gone AS (SELECT COUNT(*) AS n FROM bounds WHERE began IS NULL OR ended IS NULL),
    calls AS (SELECT id, at, start, usage_state FROM invocations c WHERE request_repo = ?2 AND at >= ?3 AND EXISTS (SELECT 1 FROM bounds WHERE c.at >= began AND c.at < ended)
      AND worker_id = 'front' AND task_id IS NULL AND (ledger_id IS NOT NULL OR consumer_outcome IS NOT NULL) ORDER BY at DESC, id DESC LIMIT ?4)
    SELECT g.n AS gone, i.id, json_extract(i.start, '$.path') AS path, json_extract(i.start, '$.model') AS model, json_extract(i.start, '$.parent.origin') AS origin,
    i.usage_state, u.model AS served, u.input, u.output, u.cache_read, u.cache_write, u.cache_known, u.cost_usd
    FROM gone g LEFT JOIN calls i ON 1 LEFT JOIN usage u ON u.invocation_id = i.id ORDER BY i.at, i.id, u.id`);
  const own = db.prepare(`SELECT COUNT(*) AS n FROM usage u JOIN invocations i ON i.id = u.invocation_id WHERE i.worker_id = 'front' AND i.task_id IS NULL
    AND json_extract(i.start, '$.parent.origin') = 'legacy-work' AND (? IS NULL OR u.at >= ?)`);
  return {
    ownUsage: ({ since }) => attempt(() => Number(own.get(since ?? null, since ?? null)?.['n'] ?? 0)),
    chatUsage: (repo, start, most) => attempt(() => {
      if (repo === '') return null;
      const spans = JSON.stringify(start.map((w) => [w.seq ?? 0, w.before ?? null]));
      // One more than is asked for, to know whether there are older ones.
      const rows = read.all(spans, repo, start[0]?.at ?? 0, most + 1, Number.MAX_SAFE_INTEGER);
      if (rows.some((row) => Number(row['gone']) > 0)) throw new Error('where this chat starts could not be read');
      const calls = rows.filter((row) => row['id'] !== null).map(callOf), ids = new Set(calls.map((call) => call.id));
      const [oldest] = ids;
      return ids.size > most ? { calls: calls.filter((call) => call.id !== oldest), older: true } : { calls, older: false };
    }),
  };
};

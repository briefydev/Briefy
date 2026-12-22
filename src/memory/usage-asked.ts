// The model a call was asked for, kept for a ledger row whose vendor named none that served it. `usage.model` holds the
// served model alone; this one is said apart (`core/model-said.ts`) and still weighs the row's cache reads.
//
// Made beside the schema, as `store-notices.ts` is, not by a version step: an older Briefy still opens this store.
import { onFirstUse, type Db } from './db.js';

export const askedSchema = (db: Db): void => { db.exec('CREATE TABLE IF NOT EXISTS usage_asked (usage_id INTEGER PRIMARY KEY, model TEXT NOT NULL)'); };

/** A store only read, last written before the table was made, holds none. */
const kept = (db: Db): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'usage_asked'").get() !== undefined;

/** The ledger's rows as `u`, each with the model it was asked for while no served one is named. */
export const selectUsage = (db: Db): string =>
  kept(db) ? "SELECT u.*, a.model AS asked_model FROM usage u LEFT JOIN usage_asked a ON a.usage_id = u.id AND u.model = ''" : 'SELECT u.* FROM usage u';

/** A task row's column (`w`): whether the last call the task's worker booked named no model that served it, read off the ledger by its task index. */
export const UNNAMED = "(SELECT u.model = '' FROM usage u WHERE u.task_id = w.id AND u.worker_id = w.worker_id ORDER BY u.id DESC LIMIT 1) AS unnamed";

/** `modelUnnamed`: its vendor named no model for its last call, so `model` is what it was asked for (`core/model-said.ts`). */
export type WithUnnamed = { readonly modelUnnamed?: true };

type AskedWriter = {
  readonly keep: (usageId: number | bigint, asked: string | null | undefined) => void;
  /** Its vendor named another model part of the way: what it was asked for says nothing of the whole row. */
  readonly drop: (source: string, threadId: string, turnId: string) => void;
};
export const askedWriter = (db: Db): AskedWriter => {
  const st = onFirstUse(() => ({
    keep: db.prepare('INSERT OR REPLACE INTO usage_asked (usage_id, model) VALUES (?, ?)'),
    drop: db.prepare('DELETE FROM usage_asked WHERE usage_id = (SELECT ledger_id FROM native_usage_turns WHERE source = ? AND thread_id = ? AND turn_id = ?)'),
  }));
  return {
    keep: (usageId, asked) => { if (asked !== null && asked !== undefined && asked !== '') st().keep.run(usageId, asked); },
    drop: (source, threadId, turnId) => { st().drop.run(source, threadId, turnId); },
  };
};

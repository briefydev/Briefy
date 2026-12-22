// **The declared checks a task was filed to turn green**, by name, as the filer gave them (`tools/delegate.ts` `checks`).
// Kept beside the row, so whether a red check was the task's to fix is never read back out of its brief.
//
// Made beside the schema, as `work-origin.ts` is, not by a version step: an older Briefy still opens this store.
import { z } from 'zod';
import type { Db } from './db.js';

/** The table, made on a writable open before any row is read through it. */
export const mustPassSchema = (db: Db): void => { db.exec('CREATE TABLE IF NOT EXISTS task_must_pass (task_id TEXT PRIMARY KEY, at INTEGER NOT NULL, names TEXT NOT NULL)'); };

const namesSchema = z.array(z.string());

/** `mustPass`: the declared checks a task was filed to turn green; absent where it was filed for none. */
export type WithMustPass = { readonly mustPass?: readonly string[] };
export type MustPass = {
  /** Kept in the transaction that files the row; none named keeps nothing. */
  readonly keep: (id: string, names: readonly string[] | undefined) => void;
  /** The row with its names. Compared by creation stamp, so an id filed again never reads the names of the row it replaced. */
  readonly on: <T extends { readonly id: string; readonly at: number }>(row: T) => T & WithMustPass;
  readonly forget: (id: string) => void;
};

export const mustPassOn = (db: Db): MustPass => {
  // A store only read, last written before the table was made, holds none.
  const kept = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_must_pass'").get() !== undefined;
  const st = kept ? {
    keep: db.prepare('INSERT OR REPLACE INTO task_must_pass (task_id, at, names) SELECT id, at, ? FROM tasks WHERE id = ?'),
    of: db.prepare('SELECT names FROM task_must_pass WHERE task_id = ? AND at = ?'),
    forget: db.prepare('DELETE FROM task_must_pass WHERE task_id = ?'),
  } : null;
  return {
    keep: (id, names = []) => {
      if (names.length === 0) return;
      if (st === null) throw new Error('this store is open for reading: nothing is filed in it');
      if (Number(st.keep.run(JSON.stringify(names), id).changes) !== 1) throw new Error(`the checks task #${id} is to turn green were not kept`);
    },
    on: (row) => {
      const named = st?.of.get(row.id, row.at);
      return named === undefined ? row : { ...row, mustPass: namesSchema.parse(JSON.parse(String(named['names']))) };
    },
    forget: (id) => { st?.forget.run(id); },
  };
};

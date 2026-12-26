// The one file that names the runtime's SQLite (1.35, §25.89/§25.90): bun's, the only runtime Briefy runs on (task
// row 16). Everything below the store speaks the surface declared here — open, exec, prepare, close, and a
// statement's all/get/run — which is the whole of what Briefy uses, counted across its ten importers (28 run · 11
// all · 10 get, with `.changes` and `.lastInsertRowid` read off run's result). The driver is wrapped and never
// re-exported, so the semantics are pinned here once: a missing row is `undefined` (Bun's driver says `null`), and
// what a statement accepts is `SqlValue`, not whatever the driver would tolerate.
import { Database } from 'bun:sqlite';
import { z } from 'zod';
import { attempt, type Result } from '../core/result.js';

type SqlValue = null | number | bigint | string | Uint8Array;
type SqlRow = Record<string, SqlValue>;

/** The three calls Briefy makes of a prepared statement — the adapter's own contract, satisfied by the driver
 *  through the wrapper below, so the driver's types cannot drift into the callers. */
type Statement = {
  readonly all: (...params: SqlValue[]) => SqlRow[];
  readonly get: (...params: SqlValue[]) => SqlRow | undefined;
  readonly run: (...params: SqlValue[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
};

/** What the store asks of a database. `openDb` below is the only way to get one. */
export type Db = {
  /** Read the driver's current state through a bound function, including when this adapter is decorated. */
  readonly inTransaction: () => boolean;
  readonly exec: (sql: string) => void;
  readonly prepare: (sql: string) => Statement;
  readonly close: () => void;
};

/** What every call on a closed database throws. */
const CLOSED = 'database is not open';

/** **Closed means closed** (R20 pass 8). Bun's `close()` only defers the real close while a statement lives — and the
 *  store prepares its statements once, at open, and holds them — so a held statement kept running and a write after
 *  `close()` reached the file. The check is here, once, rather than at every call site. What stays Bun's: its handle
 *  is released when the held statements are collected, not at `close()`, so its WAL outlives the call; nothing
 *  reaches the file through the adapter meanwhile, and the next open recovers it. */
const wrap = (db: Database): Db => {
  let open = true;
  const live =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      if (!open) throw new Error(CLOSED);
      assertTransaction(connection);
      return call(...args);
    };
  const connection: Db = {
    inTransaction: () => {
      if (!open) throw new Error(CLOSED);
      return db.inTransaction;
    },
    exec: live((sql: string) => {
      db.exec(sql);
    }),
    prepare: live((sql: string) => {
      const s = db.prepare(sql);
      return { all: live((...p: SqlValue[]) => s.all(...p)), get: live((...p: SqlValue[]) => s.get(...p) ?? undefined), run: live((...p: SqlValue[]) => s.run(...p)) };
    }),
    close: live(() => {
      open = false;
      db.close();
    }),
  };
  return connection;
};

export const openDb = (path: string): Db => wrap(new Database(path));
/** The same file, for reading alone (scale step 4, one writer): a write through it throws, and a store not at `version`
 *  — one the daemon would migrate — is refused rather than read. */
export const openDbReading = (path: string, version: number): Db => {
  const db = wrap(new Database(path, { readonly: true }));
  const at = Number(db.prepare('PRAGMA user_version').get()?.['user_version'] ?? 0);
  if (at !== version) { db.close(); throw new Error(`this store is version ${String(at)}; this Briefy reads ${String(version)} — start the daemon once to bring it up to date`); }
  return db;
};

type Transaction = { readonly committed: (() => void)[]; readonly rolledBack: (() => void)[]; failure?: { readonly cause: unknown } };
// Decorations retain this bound reader, so they share the connection's transaction frames too.
const transactions = new WeakMap<Db['inTransaction'], Transaction[]>();

const assertTransaction = (db: Db): void => {
  const frame = transactions.get(db.inTransaction)?.[0];
  if (frame?.failure !== undefined) throw frame.failure.cause;
  if (frame !== undefined && !db.inTransaction()) throw new Error('transaction was rolled back');
};

const rollbackTransaction = (db: Db, stack: readonly Transaction[], savepoint: string, cause: unknown): void => {
  if (db.inTransaction()) {
    attempt(() => { db.exec(stack.length === 1 ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`); });
    return;
  }
  // SQLite may end the whole transaction inside a savepoint. Keep the original failure on every
  // enclosing frame until it unwinds, blocking statements that would otherwise autocommit.
  for (const pending of stack) pending.failure ??= { cause };
};

/** Publish immediately outside a transaction, or only after its outermost commit. */
export const afterCommit = (db: Db, publish: () => void): void => {
  const current = transactions.get(db.inTransaction)?.at(-1);
  if (current === undefined) publish();
  else current.committed.push(publish);
};

/** Restore connection-local state if this transaction (or any enclosing transaction) rolls back. */
export const onRollback = (db: Db, restore: () => void): void => {
  transactions.get(db.inTransaction)?.at(-1)?.rolledBack.push(restore);
};

/** Statements prepared on first use: a store opened read-only before any daemon made their table has nothing to
 *  prepare against. */
export const onFirstUse = <T extends object>(prepare: () => T): (() => T) => {
  let made: T | undefined;
  return () => (made ??= prepare());
};

/** A change to the tables themselves, whole or not at all, under the write lock from its start: another process opening
 *  the same store waits, then reads what this one made. */
export const schemaChange = (db: Db, work: () => void): void => {
  db.exec('BEGIN IMMEDIATE');
  try {
    work();
    db.exec('COMMIT');
  } catch (cause: unknown) {
    db.exec('ROLLBACK');
    throw cause;
  }
};

/** Nested work uses SQLite savepoints. Successful inner work joins the outer commit; failed inner work
 *  discards its publications and restores memory in reverse write order. Callers must use this helper,
 *  rather than raw BEGIN/COMMIT, when they need commit/rollback hooks. Work is synchronous. */
export const transact = <T>(db: Db, work: () => T): T => {
  const stack = transactions.get(db.inTransaction) ?? [];
  const parent = stack.at(-1);
  const savepoint = `briefy_${String(stack.length)}`;
  db.exec(parent === undefined ? 'BEGIN' : `SAVEPOINT ${savepoint}`);
  const frame: Transaction = { committed: [], rolledBack: [] };
  stack.push(frame);
  transactions.set(db.inTransaction, stack);
  let out: T;
  try {
    out = work();
    assertTransaction(db);
    db.exec(parent === undefined ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
  } catch (cause: unknown) {
    rollbackTransaction(db, stack, savepoint, cause);
    stack.pop();
    if (stack.length === 0) transactions.delete(db.inTransaction);
    for (const restore of frame.rolledBack.toReversed()) restore();
    throw cause;
  }
  stack.pop();
  if (stack.length === 0) transactions.delete(db.inTransaction);
  if (parent !== undefined) {
    parent.committed.push(...frame.committed);
    parent.rolledBack.push(...frame.rolledBack);
  } else {
    // The commit has landed. A notification failure cannot roll it back or turn it into a failed save.
    for (const publish of frame.committed) attempt(publish);
  }
  return out;
};

/** The runtime's name for what the store runs on — the doctor says it to the owner, and saying it from
 *  here keeps the name out of every other file. */
export const SQLITE_NAME = 'bun:sqlite';

/** What a database of another program's answers one query with, opened for reading alone and closed again. */
export const readRows = <T>(path: string, { sql, of }: { readonly sql: string; readonly of: readonly SqlValue[] }, row: z.ZodType<T>): Result<readonly T[], Error> =>
  attempt(() => {
    const db = new Database(path, { readonly: true });
    try { return z.array(row).parse(db.prepare(sql).all(...of)); } finally { db.close(); }
  });

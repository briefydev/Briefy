// What the chat model answered of each environment variable's name: whether it holds a secret (`workers/kept-out.ts`).
// Kept so a name is asked once, whichever daemon asks. Only the name and the answer are here, never a value.
//
// Made beside the schema, as `store-notices.ts` is, not by a version step: an older Briefy still opens this store.
import { attempt, type Result } from '../core/result.js';
import { onFirstUse, type Db } from './db.js';

export type EnvNameStore = {
  /** Every name answered, and whether it holds a secret. */
  readonly envNamesJudged: () => Result<ReadonlyMap<string, boolean>, Error>;
  readonly judgeEnvName: (name: string, secret: boolean) => Result<void, Error>;
};

const SCHEMA = 'CREATE TABLE IF NOT EXISTS env_names (name TEXT PRIMARY KEY, secret INTEGER NOT NULL, at INTEGER NOT NULL)';

export const envNameStore = (db: Db, o: { readonly writes: boolean }): EnvNameStore => {
  if (o.writes) db.exec(SCHEMA);
  const st = onFirstUse(() => ({
    all: db.prepare('SELECT name, secret FROM env_names'),
    keep: db.prepare('INSERT INTO env_names (name, secret, at) VALUES (?, ?, ?) ON CONFLICT (name) DO UPDATE SET secret = excluded.secret, at = excluded.at'),
  }));
  return {
    envNamesJudged: () => attempt(() => new Map(st().all.all().map((row) => [String(row['name']), Number(row['secret']) !== 0]))),
    judgeEnvName: (name, secret) => attempt(() => { st().keep.run(name, secret ? 1 : 0, Date.now()); }),
  };
};

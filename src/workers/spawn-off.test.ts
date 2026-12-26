// One query of a database that is another program's, read on the process thread.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../memory/db.js';
import { tempDir } from './fixture.js';
import { rowsOff } from './spawn-off.js';

const ALL = { sql: 'SELECT x FROM a WHERE x IS NOT ?', of: ['b'] } as const;
describe('a database of another program’s', () => {
  it('gives its rows while that program has it open, and is not changed', async () => {
    const path = join(await tempDir(), 'theirs.sqlite'), theirs = openDb(path);
    theirs.exec("PRAGMA journal_mode = WAL; CREATE TABLE a (x TEXT); INSERT INTO a VALUES ('a'), ('b'), (NULL)");
    expect(await rowsOff({ path, ...ALL })).toEqual({ ok: true, value: [{ x: 'a' }, { x: null }] });
    expect((await rowsOff({ path, sql: 'DELETE FROM a', of: [] })).ok).toBe(false);
    expect(theirs.prepare('SELECT count(*) AS n FROM a').get()).toEqual({ n: 3 });
    theirs.close();
  });

  it('is an error where there is none, and where the query is none of its own', async () => {
    const dir = await tempDir(), path = join(dir, 'theirs.sqlite'), theirs = openDb(path);
    theirs.exec('CREATE TABLE a (x)');
    expect([await rowsOff({ path: join(dir, 'none.sqlite'), ...ALL }), await rowsOff({ path, sql: 'SELECT y FROM a', of: [] })].map(({ ok }) => ok)).toEqual([false, false]);
    theirs.close();
  });
});

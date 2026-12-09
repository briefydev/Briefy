// The adapter's `close()`, pinned (R20 pass 8, "bun filed"): Bun only defers the real close while a statement lives —
// so a statement the store prepared at open still wrote to the file after the store was closed. One probe, run in a
// child of its own on bun, the one runtime Briefy runs on (task row 16).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { afterCommit, openDb, transact } from './db.js';

const DB = join(import.meta.dirname, 'db.ts');

/** Every call a closed database can be asked, each as `ok` or what it threw, then what reached the file. */
const probe = (path: string): string => `
import { openDb } from ${JSON.stringify(DB)};
const said = (call) => { try { call(); return 'ok'; } catch (e) { return 'threw: ' + e.message; } };
const db = openDb(${JSON.stringify(path)});
db.exec('CREATE TABLE a (x)');
const insert = db.prepare('INSERT INTO a VALUES (?)');
const count = db.prepare('SELECT count(*) AS n FROM a');
insert.run(1);
db.close();
const after = { run: said(() => insert.run(2)), get: said(() => count.get()), all: said(() => count.all()), prepare: said(() => db.prepare('SELECT 1')), exec: said(() => db.exec('SELECT 1')), close: said(() => db.close()) };
const again = openDb(${JSON.stringify(path)});
console.log(JSON.stringify({ ...after, rows: again.prepare('SELECT count(*) AS n FROM a').get().n }));
again.close();
`;

describe('a closed database', () => {
  it('refuses every call after close(), and nothing written after it reaches the file', async () => {
    const ran = spawnSync(process.execPath, ['-e', probe(join(await tempDir(), 'closed.sqlite'))], { encoding: 'utf8' });
    expect(ran.stderr).toBe('');
    const closed = 'threw: database is not open';
    expect(JSON.parse(ran.stdout)).toEqual({ run: closed, get: closed, all: closed, prepare: closed, exec: closed, close: closed, rows: 1 });
  });
});

describe('a transaction SQLite rolled back inside a savepoint', () => {
  it.each(['plain', 'decorated'] as const)('refuses later statements until the outer work unwinds, then permits a fresh transaction (%s)', (handle) => {
    const raw = openDb(':memory:');
    const db = handle === 'decorated' ? { ...raw } : raw;
    db.exec("CREATE TABLE a (v); CREATE TRIGGER full BEFORE INSERT ON a WHEN NEW.v = 2 BEGIN SELECT RAISE(ROLLBACK, 'full'); END");
    const insert = db.prepare('INSERT INTO a VALUES (?)');
    const told: number[] = [];
    try {
      expect(() => { transact(db, () => {
        insert.run(1);
        afterCommit(db, () => { told.push(1); });
        expect(db.inTransaction()).toBe(true);
        expect(() => { transact(db, () => { insert.run(2); }); }).toThrow('full');
        expect(db.inTransaction()).toBe(false);
        expect(() => insert.run(3)).toThrow('full');
        expect(() => { db.exec('INSERT INTO a VALUES (4)'); }).toThrow('full');
        expect(() => db.prepare('INSERT INTO a VALUES (5)')).toThrow('full');
        expect(() => { transact(db, () => { insert.run(6); }); }).toThrow('full');
      }); }).toThrow('full');
      expect(db.prepare('SELECT * FROM a').all()).toEqual([]);
      expect(told).toEqual([]);
      transact(db, () => {
        insert.run(7);
        afterCommit(db, () => { told.push(7); });
      });
      expect(db.prepare('SELECT * FROM a').all()).toEqual([{ v: 7 }]);
      expect(told).toEqual([7]);
    } finally { db.close(); }
  });
});

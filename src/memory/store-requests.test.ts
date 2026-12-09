import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import { keptLines, REF_CUT } from '../harness/turn-join.js';
import { tempDir } from '../workers/fixture.js';
import { openDb, transact, type Db } from './db.js';
import { INVOCATIONS_V61 } from './invocation-usage.js';
import { REQUESTS_V49, requestStore } from './store-requests.js';

const requests = (db: Db) => {
  db.exec(REQUESTS_V49.join(';'));
  if (db.prepare("SELECT name FROM sqlite_master WHERE name = 'invocations'").get() === undefined) {
    db.exec('CREATE TABLE usage (id INTEGER PRIMARY KEY); CREATE TABLE tasks (id TEXT, at INTEGER); CREATE TABLE goals (id TEXT, at INTEGER)');
    db.exec(INVOCATIONS_V61.join(';'));
  }
  return requestStore(db);
};

type Failure = 'read' | 'insert' | 'prune' | 'readback' | 'commit';
const failing = (db: Db, failure: Failure): Db => {
  let reads = 0;
  return {
    ...db,
    exec: (sql) => { if (sql === 'COMMIT' && failure === 'commit') throw new Error('commit refused'); db.exec(sql); },
    prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        ...statement,
        get: (...args) => {
          if (sql.startsWith('INSERT')) {
            if (failure === 'insert') throw new Error('write refused');
            return statement.get(...args);
          }
          reads += 1;
          if (failure === 'read' || (failure === 'readback' && reads === 2)) throw new Error('read refused');
          return statement.get(...args);
        },
        run: (...args) => {
          if (failure === 'prune' && sql.startsWith('DELETE')) throw new Error('write refused');
          return statement.run(...args);
        },
      };
    },
  };
};

describe('durable request admission', () => {
  it('includes only a goal filed by this exact front request when the caller asks for its goal', () => {
    const db = openDb(':memory:');
    try {
      const store = requests(db);
      const saved = store.takeRequest('/repo', 'receipt', 'read the page');
      if (!saved.ok) throw saved.error;
      const { at } = saved.value.request;
      const add = db.prepare('INSERT INTO goals (id, at, request_repo, request_ref, request_at, request_origin) VALUES (?, ?, ?, ?, ?, ?)');
      add.run('g1', 1, '/repo', 'receipt', at, 'front');
      add.run('g2', 2, '/repo', 'receipt', at - 1, 'front');
      add.run('g3', 3, '/repo', 'receipt', at, 'legacy-work');
      add.run('g4', 4, '/other', 'receipt', at, 'front');
      expect(store.findRequest('/repo', 'receipt', 'goal')).toEqual(ok({ ...saved.value.request, goal: 'g1' }));
      expect(store.findRequest('/repo', 'receipt')).toEqual(ok({ input: 'read the page', at, answer: null }));
      expect(store.findRequest('/other', 'receipt', 'goal')).toEqual(ok(null));
    } finally { db.close(); }
  });

  it.each(['read', 'insert', 'prune', 'readback', 'commit'] as const)('starts nothing after a %s failure', async (failure) => {
    const db = openDb(':memory:');
    requests(db);
    const store = requestStore(failing(db, failure));
    const lines = keptLines({ store, repo: '/repo' });
    let calls = 0;
    try {
      const result = await lines.run({ ref: 'one', input: 'the words' }, undefined, () => { calls += 1; return Promise.resolve(ok('started')); });
      expect(result.ok).toBe(false);
      expect(calls).toBe(0);
      expect(requestStore(db).findRequest('/repo', 'one')).toEqual(ok(null));
    } finally { db.close(); }
  });

  it('dispatches nothing when an insert trigger changes the saved request words', async () => {
    const db = openDb(':memory:'), store = requests(db);
    db.exec("CREATE TRIGGER alter_request AFTER INSERT ON requests BEGIN UPDATE requests SET input = 'changed words' WHERE repo = NEW.repo AND ref = NEW.ref; END");
    let calls = 0;
    try {
      const result = await keptLines({ store, repo: '/repo' }).run({ ref: 'changed', input: 'original words' }, undefined, () => { calls += 1; return Promise.resolve(ok('started')); });
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.error).toContain('words changed');
      expect(calls).toBe(0);
      expect(store.findRequest('/repo', 'changed')).toEqual(ok(null));
    } finally { db.close(); }
  });

  it('grants only one insert across two store views, including an intervening claimant after the first read', async () => {
    const path = join(await tempDir(), 'requests.sqlite');
    const firstDb = openDb(path), secondDb = openDb(path);
    const first = requests(firstDb), second = requests(secondDb);
    let calls = 0;
    const turn = () => { calls += 1; return new Promise<never>(() => undefined); };
    const other = keptLines({ store: second, repo: '/repo' });
    let intervened = false;
    const competing = { ...first, findRequest: (repo: string, ref: string) => {
      const before = first.findRequest(repo, ref);
      if (!intervened) { intervened = true; void other.run({ ref, input: 'the words' }, undefined, turn); }
      return before;
    } };
    try {
      const result = await keptLines({ store: competing, repo: '/repo' }).run({ ref: 'one', input: 'the words' }, undefined, turn);
      expect(result).toEqual({ ok: false, error: REF_CUT });
      expect(calls).toBe(1);
      expect(first.findRequest('/repo', 'one')).toMatchObject({ ok: true, value: { input: 'the words', answer: null } });
    } finally { firstDb.close(); secondDb.close(); }
  });

  it('does not dispatch inside an uncommitted outer transaction', async () => {
    const db = openDb(':memory:'), store = requests(db);
    const lines = keptLines({ store, repo: '/repo' });
    let calls = 0;
    try {
      const response = transact(db, () => lines.run({ ref: 'nested', input: 'words' }, undefined, () => { calls += 1; return Promise.resolve(ok('started')); }));
      expect((await response).ok).toBe(false);
      expect(calls).toBe(0);
      expect(store.findRequest('/repo', 'nested')).toEqual(ok(null));
    } finally { db.close(); }
  });

  it('retains pending, cut-filed and newly inserted identities despite future-clock answered rows', () => {
    const db = openDb(':memory:'), store = requests(db);
    try {
      const insert = db.prepare('INSERT INTO requests (repo, ref, input, at, answer) VALUES (?, ?, ?, ?, ?)');
      transact(db, () => {
        for (let n = 0; n < 5002; n += 1) insert.run('/repo', `future-${String(n)}`, 'past words', Number.MAX_SAFE_INTEGER, '{"ok":true,"value":"old answer"}');
        insert.run('/repo', 'pending', 'pending words', 0, null);
        insert.run('/repo', 'filed', 'filed words', 0, '{"ok":true,"cut":true,"value":{"text":"filed","filed":["1"]}}');
      });
      expect(store.takeRequest('/repo', 'current', 'new words')).toMatchObject({ ok: true, value: { inserted: true, request: { input: 'new words' } } });
      for (const ref of ['pending', 'filed', 'current']) { const row = store.findRequest('/repo', ref); expect(row.ok && typeof row.value?.input).toBe('string'); }
      expect(db.prepare('SELECT ref FROM requests WHERE ref LIKE ?').all('future-%')).toHaveLength(5000);
    } finally { db.close(); }
  });
});

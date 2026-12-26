import { copyFileSync } from 'node:fs';
import { openDb, type Db } from './db.js';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { openedAt, rewind, seedStore, valueOf } from './fixture.js';
import { keptHere } from './store-repo.js';
import { BASE_VERSION, EVENTS_SCHEMA, openStore, SCHEMA_VERSION, USAGE_SCHEMA } from './store.js';
import { MEMORIES_SCHEMA, MEMORY_OWNER_SCHEMA, MEMORY_SCOPE_V13 } from './store-memories.js';
import { GOALS_V10, GOALS_V14, GOALS_V9 } from './store-goals.js';
import { TASKS_SCHEMA, TASKS_V11, TASKS_V12, TASKS_V14, TASKS_V8 } from './store-tasks.js';
import { compileMemory } from './compile.js';

/** A store as v7 left it: the shape every later version had to grow out of without losing a row. */
const seedV7 = (path: string): void => {
  const db = openDb(path);
  db.exec(`${MEMORIES_SCHEMA}\n${TASKS_SCHEMA}\n${EVENTS_SCHEMA}\n${USAGE_SCHEMA}`);
  db.prepare('INSERT INTO memories (text, tags, kind, source, at, provenance, confidence, expires_at, why, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)').run('the api boots with npm start', '', 'project', 'scan', Date.now(), 'scan', 1, null, '');
  db.prepare('INSERT INTO tasks (id, at, updated_at, brief, mode, state) VALUES (?, ?, ?, ?, ?, ?)').run('1', Date.now(), Date.now(), 'add a license', 'implement', 'done');
  db.prepare('INSERT INTO events (seq, at, type, body) VALUES (?, ?, ?, ?)').run(1, Date.now(), 'task.done', '{"type":"task.done"}');
  db.prepare('INSERT INTO usage (at, task_id, worker_id, path, input, output, cache_read, cache_write, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(Date.now(), '1', 'w1', 'worker', 10, 20, 0, 0, 0.5);
  db.exec('PRAGMA user_version = 7');
  db.close();
};

const shapeOf = (path: string): { readonly tables: string; readonly tasks: string; readonly version: number } => {
  const db = openDb(path);
  const tables = db.prepare("SELECT name || ':' || sql AS row FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => String(r['row'])).join('\n');
  const tasks = db.prepare('PRAGMA table_info(tasks)').all().map((r) => `${String(r['name'])} ${String(r['type'])}`).join(', ');
  const version = Number(db.prepare('PRAGMA user_version').get()?.['user_version'] ?? 0);
  db.close();
  return { tables, tasks, version };
};

describe('migrations forever', () => {
  it('scopes legacy worker decisions through stored task membership without rewriting their evidence', async () => {
    const path = join(await tempDir(), 'legacy-decisions.sqlite');
    seedStore([], path).close();
    const db = openDb(path);
    rewind(db, 55);
    const task = db.prepare("INSERT INTO tasks (id, at, updated_at, brief, mode, state, repo, goal_id) VALUES (?, 123, 123, 'a task', 'implement', 'done', '/r', ?)");
    task.run('3694', 'g255');
    // Even landed worker decisions stay evidence, never settled project policy.
    db.prepare("UPDATE tasks SET state = 'merged' WHERE id = '3694'").run();
    task.run('alone', null);
    task.run('invalid', 'g255oops');
    const insert = db.prepare("INSERT INTO memories (rowid, text, tags, kind, source, at, provenance, confidence, expires_at, why, confirmed) VALUES (?, ?, ?, ?, ?, 123, ?, 0.9, NULL, 'exit 69 on 3 runs', 10)");
    const fixtures = [
      [2733, 'Git remains license-blocked', 'file:src/workers/env.ts', 'decision', 'task:3694', 'worker', '/r'],
      [2734, 'Typed decision', '', 'decision', 'task:3694', 'user', '/r'],
      [2735, 'Other repository', '', 'decision', 'task:3694', 'worker', '/other'],
      [2736, 'Explicit goal', 'goal:g77', 'decision', 'task:3694', 'worker', '/r'],
      [2737, 'Missing task', '', 'decision', 'task:missing', 'worker', '/r'],
      [2738, 'Standalone task', '', 'decision', 'task:alone', 'worker', '/r'],
      [2739, 'Invalid membership', '', 'decision', 'task:invalid', 'worker', '/r'],
      [2740, 'Project lesson', '', 'project', 'task:3694', 'worker', '/r'],
    ] as const;
    const scope = db.prepare('INSERT INTO memory_scope (memory_id, repo, goal_id) VALUES (?, ?, ?)');
    for (const [id, text, tags, kind, source, provenance, repo] of fixtures) {
      insert.run(id, text, tags, kind, source, provenance);
      scope.run(id, repo, id === 2736 ? 'g77' : null);
    }
    db.close();
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    try {
      const store = opened.value;
      expect(store.memoryById(2733)).toMatchObject({ ok: true, value: {
        text: 'Git remains license-blocked', tags: ['file:src/workers/env.ts', 'goal:g255'],
        source: 'task:3694', provenance: 'worker', at: 123, confidence: 0.9,
        expiresAt: null, why: 'exit 69 on 3 runs', confirmed: 10, repo: '/r',
      } });
      expect(compileMemory(store, '/r', { goalId: 'g255' }).card).not.toContain('Git remains license-blocked');
      expect(compileMemory(store, '/r', { goalId: 'g269' }).card).not.toContain('Git remains license-blocked');
      expect(compileMemory(store, '/r').card).not.toContain('Git remains license-blocked');
      for (const [id, text, tags, , source, provenance, repo] of fixtures.slice(1)) {
        expect(store.memoryById(id)).toMatchObject({ ok: true, value: { text, tags: tags === '' ? [] : [tags], source, provenance, confirmed: 10, repo } });
      }
    } finally {
      opened.value.close();
    }
    // Upgrading twice neither duplicates the tag nor rewrites the confirmation count.
    const reopened = openStore(path);
    if (!reopened.ok) throw reopened.error;
    expect(reopened.value.memoryById(2733)).toMatchObject({ ok: true, value: { tags: ['file:src/workers/env.ts', 'goal:g255'], confirmed: 10 } });
    reopened.value.close();
  });

  /** A store as v14 left it: the repo column exists, and rows from before it do not carry one. */
  const seedV14 = (path: string, repos: readonly (string | null)[]): void => {
    const db = openDb(path);
    db.exec(`${MEMORIES_SCHEMA}\n${TASKS_SCHEMA}\n${EVENTS_SCHEMA}\n${USAGE_SCHEMA}`);
    for (const sql of [...TASKS_V8, ...GOALS_V9, ...GOALS_V10, ...TASKS_V11, ...TASKS_V12, ...MEMORY_SCOPE_V13, ...TASKS_V14, ...GOALS_V14]) db.exec(sql);
    repos.forEach((repo, i) => {
      db.prepare('INSERT INTO tasks (id, at, updated_at, brief, mode, state, repo) VALUES (?, ?, ?, ?, ?, ?, ?)').run(String(i + 1), Date.now(), Date.now(), 'a task', 'implement', 'done', repo);
    });
    db.exec('PRAGMA user_version = 14');
    db.close();
  };

  const reposAfter = async (rows: readonly (string | null)[]): Promise<readonly (string | null)[]> => {
    const path = join(await tempDir(), 'legacy.sqlite');
    seedV14(path, rows);
    const opened = openStore(path);
    if (!opened.ok) throw new Error(opened.error.message);
    const after = opened.value.tasks();
    opened.value.close();
    return after.ok ? after.value.map((r) => r.repo) : [];
  };

  it('indexes valid legacy goals without losing repository scope or changing malformed facts', async () => {
    const path = join(await tempDir(), 'goal-scope.sqlite');
    seedV14(path, ['/r']);
    const db = openDb(path);
    const tags = ['goal:g7', 'goal:g9 goal:g9', 'goal:g7 goal:g9', 'goal:', 'GOAL:g7'];
    const insert = db.prepare('INSERT INTO memories (rowid, text, tags, kind, source, at, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?)');
    tags.forEach((tag, i) => { insert.run(i + 1, 'legacy instruction', tag, 'task', 'original', 123, 69); });
    db.exec("INSERT INTO memory_scope (memory_id, repo) VALUES (1, '/r')");
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    try {
      expect(db.prepare('SELECT * FROM memory_scope ORDER BY memory_id').all()).toEqual([
        { memory_id: 1, repo: '/r', goal_id: 'g7' },
        { memory_id: 2, repo: '', goal_id: 'g9' },
      ]);
      const rows = opened.value.byKind('task');
      expect(rows.ok && rows.value.map((m) => ({ tags: m.tags.join(' '), text: m.text, source: m.source, confirmed: m.confirmed })))
        .toEqual(tags.map((tag) => ({ tags: tag, text: 'legacy instruction', source: 'original', confirmed: 69 })));
    } finally {
      opened.value.close();
      db.close();
    }
  });

  it('reads every fact kept before whose it is was asked as the person’s, and none written since', async () => {
    const path = join(await tempDir(), 'v73.sqlite');
    seedStore([], path).close();
    const db = openDb(path);
    rewind(db, 73);
    db.exec("INSERT INTO memories (rowid, text, tags, kind, source, at, confirmed) VALUES (1, 'an old rule', '', 'rule', 'you', 123, 1)");
    db.close();
    const store = openedAt(path);
    expect(store.insertMemory({ text: 'a rule since', kind: 'rule', source: 'turn:t1' }).ok).toBe(true);
    const texts = (from: typeof store): readonly string[] => valueOf(from.byKind('rule')).map((m) => m.text).sort();
    expect([texts(keptHere(store)), texts(store)]).toEqual([['an old rule'], ['a rule since', 'an old rule']]);
    // Nothing says who kept it, so open work is told neither.
    expect(texts(keptHere(store, '/r'))).toEqual([]);
    store.close();
    // The next start marks nothing more.
    const again = openedAt(path);
    expect(texts(keptHere(again))).toEqual(['an old rule']);
    again.close();
  });

  it('marks the facts kept before whole or not at all where the upgrade is cut partway, and the same when it runs again', async () => {
    const path = join(await tempDir(), 'cut.sqlite');
    seedStore([], path).close();
    const db = openDb(path);
    rewind(db, 73);
    for (const [id, text] of [[1, 'an old rule'], [2, 'another old rule']] as const) db.prepare("INSERT INTO memories (rowid, text, tags, kind, source, at, confirmed) VALUES (?, ?, '', 'rule', 'you', 123, 1)").run(id, text);
    // The first fact is marked and the second is where it is cut.
    db.exec(`${MEMORY_OWNER_SCHEMA}; CREATE TRIGGER cut BEFORE INSERT ON memory_owner WHEN new.memory_id = 2 BEGIN SELECT RAISE(ABORT, 'cut'); END`);
    const marked = (): readonly unknown[] => [Number(db.prepare('PRAGMA user_version').get()?.['user_version']), db.prepare('SELECT memory_id FROM memory_owner ORDER BY memory_id').all().map((r) => Number(r['memory_id']))];
    expect([openStore(path).ok, marked()]).toEqual([false, [73, []]]);
    db.exec('DROP TRIGGER cut');
    // The second time as a store whose version was not yet written: the same step over what it did already.
    for (const again of [false, true]) {
      if (again) rewind(db, 74);
      db.exec('PRAGMA user_version = 73');
      openedAt(path).close();
      expect(marked()).toEqual([SCHEMA_VERSION, [1, 2]]);
    }
    db.close();
  });

  it('upgrades a main v54 store without losing task exits or goal instructions', async () => {
    const path = join(await tempDir(), 'main-v54.sqlite');
    seedStore([], path).close();
    const db = openDb(path);
    rewind(db, 54);
    db.exec("INSERT INTO tasks (id, at, updated_at, brief, mode, state, executor_exit) VALUES ('1', 123, 123, 'Keep the exit', 'implement', 'failed', 'exit 23')");
    db.exec("INSERT INTO memories (rowid, text, tags, kind, source, at, confirmed) VALUES (1, 'Keep goal seven', 'goal:g7', 'task', 'original', 123, 69)");
    db.exec("INSERT INTO memory_scope (memory_id, repo) VALUES (1, '/r')");
    db.close();
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    try {
      expect(opened.value.task('1')).toMatchObject({ ok: true, value: { executorExit: 'exit 23' } });
      expect(opened.value.byKind('task', '/r', 'g7')).toMatchObject({ ok: true, value: [{ text: 'Keep goal seven', tags: ['goal:g7'] }] });
      expect(opened.value.byKind('task', '/r', 'g8')).toEqual({ ok: true, value: [] });
    } finally {
      opened.value.close();
    }
  });

  it('gives a legacy row the one repo the store served, and none when it served several', async () => {
    // One repo in the store: the row from before the column existed is unambiguously that repo's, and stays on
    // its board — "your board, as it was" is kept where it can honestly be kept.
    expect(await reposAfter(['/a', null])).toEqual(['/a', '/a']);
    // Two repos: nothing can say whose it was, so it belongs to none rather than appearing on both.
    expect(await reposAfter(['/a', '/b', null])).toEqual(['/a', '/b', '']);
    // Nothing stamped at all: the same answer, and never a guess.
    expect(await reposAfter([null, null])).toEqual(['', '']);
  });

  it('carries a v7 store to today without losing a row, and lands on the same shape as a fresh one', async () => {
    const dir = await tempDir();
    const old = join(dir, 'old.sqlite');
    seedV7(old);

    const upgraded = openStore(old);
    expect(upgraded.ok).toBe(true);
    if (!upgraded.ok) return;
    const tasks = upgraded.value.tasks();
    expect(tasks.ok && tasks.value).toHaveLength(1);
    // The columns every later version added are simply empty on an old row — never a reason to drop it.
    expect(tasks.ok && tasks.value[0]).toMatchObject({ id: '1', brief: 'add a license', goalId: null, base: null, reviewOf: null, dismissedAt: 0, name: '', gated: null });
    expect(upgraded.value.byKind('project').ok).toBe(true);
    // A step that never ran throws "no such table" here, whatever `shapeOf` says below.
    expect(upgraded.value.markOf('/nowhere')).toEqual({ ok: true, value: null });
    const ledger = upgraded.value.usage({});
    expect(ledger.ok && ledger.value).toHaveLength(1);
    // A row from before v41 named no model, and nobody counted its tool calls: '' and null, never a zero.
    expect(ledger.ok && ledger.value[0]).toMatchObject({ model: '', toolCalls: null, input: 10 });
    expect(upgraded.value.lastSeq()).toBe(1);
    upgraded.value.close();

    // Reopening applies nothing: the steps are done, and running them twice would fail on a duplicate column.
    const again = openStore(old);
    expect(again.ok).toBe(true);
    if (again.ok) again.value.close();

    // What a fresh store looks like is what an upgraded one must look like, or the two SQL paths have drifted.
    const fresh = join(dir, 'fresh.sqlite');
    const created = openStore(fresh);
    expect(created.ok).toBe(true);
    if (created.ok) created.value.close();
    // …and a fresh one reopens too: it is stamped with the version its SQL built, so no step replays on it. A new
    // step whose version the stamp forgot passed every other line here and failed every daemon's second boot.
    const reopened = openStore(fresh);
    expect(reopened.ok).toBe(true);
    if (reopened.ok) reopened.value.close();
    expect(shapeOf(old).tasks).toBe(shapeOf(fresh).tasks);
    expect(shapeOf(old).tables).toBe(shapeOf(fresh).tables);
    expect(shapeOf(old).version).toBe(SCHEMA_VERSION);
  });

  it('rewinds a store to every version it ever was, and each one upgrades back to the fresh shape (S104)', async () => {
    const dir = await tempDir();
    const fresh = join(dir, 'fresh.sqlite');
    const created = openStore(fresh);
    if (created.ok) created.value.close();
    const today = shapeOf(fresh);
    // Everything into the one file, so a copy of it is the whole store.
    const whole = openDb(fresh);
    expect(whole.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()).toMatchObject({ busy: 0 });
    whole.close();
    const v7 = join(dir, 'seeded-v7.sqlite');
    seedV7(v7);
    for (let version = BASE_VERSION; version <= SCHEMA_VERSION; version += 1) {
      const path = join(dir, `v${String(version)}.sqlite`);
      copyFileSync(fresh, path);
      const db = openDb(path);
      rewind(db, version);
      db.close();
      expect(shapeOf(path).version).toBe(version);
      // A table left behind would pass the upgrade below, its CREATE being IF NOT EXISTS: v7 must be v7's own shape.
      if (version === BASE_VERSION) expect(shapeOf(path).tables).toBe(shapeOf(v7).tables);
      // A column, index or table the rewind left behind fails right here, as a step replaying onto it.
      const upgraded = openStore(path);
      expect(upgraded.ok ? 'ok' : `v${String(version)}: ${upgraded.error.message}`).toBe('ok');
      if (upgraded.ok) upgraded.value.close();
      expect(shapeOf(path)).toEqual(today);
    }
  });

  it('refuses a version no store was ever stamped with', () => {
    const db = openDb(':memory:');
    for (const version of [BASE_VERSION - 1, SCHEMA_VERSION + 1, 7.5]) expect(() => { rewind(db, version); }).toThrow(`no rewind to v${String(version)}`);
    db.close();
  });

  /** Today's store on disk, rewound to `version` and open, for the rows that version held. */
  const rewound = async (version: number): Promise<{ readonly path: string; readonly db: Db }> => {
    const path = join(await tempDir(), `v${String(version)}.sqlite`);
    const created = openStore(path);
    if (created.ok) created.value.close();
    const db = openDb(path);
    rewind(db, version);
    return { path, db };
  };

  /** A store as v39 left it: ids from max(rowid)+1 and no mark, with facts 1, 2 and 5, #5 kept for `/r`, #2 ratcheted. */
  const seedV39 = async (extra: string): Promise<string> => {
    const { path, db } = await rewound(39);
    // The rewind keeps rows a step wrote: v40's mark goes by hand.
    db.exec("DELETE FROM upkeep WHERE name = 'memory_high'");
    const row = db.prepare('INSERT INTO memories (rowid, text, tags, kind, source, at, provenance, confidence, expires_at, why, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)');
    row.run(1, 'the api boots with npm start', '', 'project', 'scan', 1, 'scan', 1, null, '');
    row.run(2, 'never push to main', '', 'rule', 'owner', 2, 'user', 1, null, '');
    row.run(5, 'the web app lives in apps/web', '', 'project', 'scan', 3, 'scan', 1, null, '');
    db.exec("INSERT INTO memory_scope (memory_id, repo) VALUES (5, '/r'); INSERT INTO memory_ratchet (memory_id, target) VALUES (2, 'judge');");
    if (extra !== '') db.exec(extra);
    db.close();
    return path;
  };

  const event = (seq: number, type: string, body: object): string => `INSERT INTO events (seq, at, type, body) VALUES (${String(seq)}, 1, '${type}', '${JSON.stringify({ type, ...body, seq, at: 1 })}');`;

  it('keeps every memory and its id at v40, and every reader of them still answers', async () => {
    const path = await seedV39('');
    const store = openStore(path);
    if (!store.ok) throw new Error(store.error.message);
    const s = store.value;
    const texts = [1, 2, 5].map((id) => {
      const m = s.memoryById(id);
      return m.ok ? [m.value?.id, m.value?.text, m.value?.repo] : null;
    });
    expect(texts).toEqual([
      [1, 'the api boots with npm start', null],
      [2, 'never push to main', null],
      [5, 'the web app lives in apps/web', '/r'],
    ]);
    const hit = s.recall('npm start', 5);
    expect(hit.ok && hit.value.map((m) => m.id)).toEqual([1]);
    const projects = s.byKind('project', '/r');
    expect(projects.ok && projects.value.map((m) => m.id)).toEqual([1, 5]);
    expect(s.factsUnder('/r')).toEqual({ ok: true, value: 1 });
    expect(s.insertMemory({ text: 'the docs build with mkdocs', kind: 'project', source: 't' })).toEqual({ ok: true, value: 6 });
    s.close();
  });

  it.each([
    ['the highest row', '', 6],
    ['a scope row whose fact is gone', "INSERT INTO memory_scope (memory_id, repo) VALUES (7, '/elsewhere');", 8],
    ['a ratchet whose fact is gone', "INSERT INTO memory_ratchet (memory_id, target) VALUES (9, 'advice');", 10],
    ['a forgotten fact on the log', event(1, 'memory.forgotten', { id: 12, kind: 'rule', text: 'gone' }), 13],
    ['a superseded fact', event(1, 'memory.written', { id: 5, supersedes: 14, replaced: [] }), 15],
    ['a replaced row', event(1, 'memory.written', { id: 5, supersedes: null, replaced: [{ id: 17, text: 'old', at: 1 }] }), 18],
    ['a /why that named one', event(1, 'memory.why', { id: 19 }), 20],
    ['a higher mark already there', "INSERT INTO upkeep (name, value) VALUES ('memory_high', 40);", 41],
    ['a lower mark already there', "INSERT INTO upkeep (name, value) VALUES ('memory_high', 3);", 6],
  ])('seeds the next memory id above %s', async (_what, extra, next) => {
    const store = openStore(await seedV39(extra));
    if (!store.ok) throw new Error(store.error.message);
    expect(store.value.insertMemory({ text: 'a new fact', kind: 'project', source: 't' })).toEqual({ ok: true, value: next });
    store.value.close();
  });

  // v46 (board data, 2026-10-24): a row reviewed before the board kept its facts reads its verdict's counts off the
  // list it filed, as `severity.ts reviewFact` counts one — an overruled finding in neither — and nothing else is guessed.
  it.each([45, 46])('reads a verdict kept at v%s as reviewed, and leaves its change and plan uncounted', async (version) => {
    const { path, db } = await rewound(version);
    const verdict = JSON.stringify([
      { path: 'a.ts', line: 1, severity: 'blocker', claim: 'the build breaks' },
      { path: 'a.ts', line: 2, severity: 'nit', claim: 'a long name' },
      { path: 'b.ts', line: 3, severity: 'must-fix', claim: 'no test', superseded: 'it has one' },
    ]);
    const row = db.prepare("INSERT INTO tasks (id, at, updated_at, brief, mode, state, review_findings) VALUES (?, 1, 1, 'a task', 'implement', 'done', ?)");
    for (const [id, findings] of [['1', verdict], ['2', 'not a list'], ['3', null]] as const) row.run(id, findings);
    if (version === 46) db.exec("UPDATE tasks SET review_state = 'done', review_blocking = 1, review_other = 1, review_up_to = '' WHERE id = '1'");
    db.close();
    const opened = openStore(path);
    if (!opened.ok) throw new Error(opened.error.message);
    const rows = opened.value.tasks();
    opened.value.close();
    const none = { state: 'none', blocking: 0, other: 0, confidence: null, upTo: '' };
    expect((rows.ok ? rows.value : []).map((r) => [r.id, r.review, r.change, r.plan])).toEqual([
      ['1', { state: 'reviewed', blocking: 1, other: 1, confidence: null, upTo: '' }, undefined, undefined],
      ['2', none, undefined, undefined],
      ['3', none, undefined, undefined],
    ]);
    expect(shapeOf(path).version).toBe(SCHEMA_VERSION);
  });

  it.each([
    ['a browser’s and a phone’s, from before either could', 71, [[null, 3], [null, 3]]],
    ['a phone’s alone, from before it could', 72, [[false, 3], [null, 3]]],
  ])('has each flow kept before its goal could take a picture planned once more: %s', async (_what, from, kept) => {
    const { path, db } = await rewound(from);
    const row = db.prepare("INSERT INTO flows (at, hands, origin, goal_key, goal, start, steps, fingerprint, requests, ok_runs, pays) VALUES (1, ?, 'o', 'g', 'g', 'o', '[]', '[]', '[]', 3, 0)");
    for (const hands of ['browser', 'device']) row.run(hands);
    db.close();
    const store = openedAt(path);
    const flows = ['browser', 'device'].map((hands) => store.flowOf(hands, 'o', 'g'));
    store.close();
    expect(flows.map((f) => (f.ok ? [f.value?.pays, f.value?.okRuns] : f.error))).toEqual(kept);
  });

  it('reads a flow kept before whose work ran it was recorded as nobody’s own', async () => {
    const { path, db } = await rewound(75);
    db.exec("INSERT INTO flows (at, hands, origin, goal_key, goal, start, steps, fingerprint, requests, ok_runs, pays) VALUES (1, 'browser', 'o', 'g', 'g', 'o', '[]', '[]', '[]', 3, 0)");
    db.close();
    const store = openedAt(path), flow = store.flowOf('browser', 'o', 'g');
    store.close();
    expect(flow).toMatchObject({ ok: true, value: { okRuns: 3, own: false } });
  });

  it('refuses a store a newer Briefy wrote instead of downgrading it', async () => {
    const dir = await tempDir();
    const path = join(dir, 'future.sqlite');
    const created = openStore(path);
    expect(created.ok).toBe(true);
    if (created.ok) created.value.close();
    const db = openDb(path);
    db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION + 1)}`);
    db.close();

    const refused = openStore(path);
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.error.message).toContain('upgrade Briefy');
    // The file is untouched: a newer daemon must still be able to open it.
    expect(shapeOf(path).version).toBe(SCHEMA_VERSION + 1);
  });
});

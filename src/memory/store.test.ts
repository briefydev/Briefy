import { openDb } from './db.js';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBus, LIVE_EVENTS } from '../core/events.js';
import { tempDir } from '../workers/fixture.js';
import { EVENTS_SCHEMA, openStore, SCHEMA_VERSION, USAGE_SCHEMA, USAGE_V29, USAGE_V41 } from './store.js';
import { NATIVE_USAGE_V59 } from './native-usage.js';
import { SPEND_RESERVATIONS_V66 } from './spend-reservations.js';
import { EVENTS_V32 } from './store-events.js';
import { PRUNE_RECEIPTS } from './store-receipts.js';
import { rewind, seedStore } from './fixture.js';
import { fakeDone } from '../harness/completion-fixture.js';

/** The most OR-ed terms one MATCH may hand FTS5 (`store-memories.ts` MAX_TERMS). */
const MAX_TERMS = 128;
/** Every query a recall hands FTS5's MATCH, read where the store prepares it: the database is the store's own. */
const matches = vi.hoisted((): string[] => []);
vi.mock('./db.js', async (load) => {
  const real = await load<typeof import('./db.js')>();
  const openDb = (path: string): ReturnType<typeof real.openDb> => {
    const db = real.openDb(path);
    const prepare = (sql: string): ReturnType<typeof db.prepare> => {
      const s = db.prepare(sql);
      if (!sql.includes('MATCH ?')) return s;
      return { ...s, all: (...p) => { matches.push(String(p[0])); return s.all(...p); } };
    };
    return { ...db, prepare };
  };
  return { ...real, openDb };
});

/** How often `sql`'s program names a column of the events table, but where a row was sought by its task: 0 where the
 *  references are collected off their index alone. Read off the program, since an older SQLite's plan names an index on an
 *  expression the same whether or not the table is read beside it. */
const eventColumnsRead = (db: ReturnType<typeof openDb>, sql: string): number => {
  const steps = db.prepare(`EXPLAIN ${sql}`).all('k', 2000).map((s) => ({ does: String(s['opcode']), p1: Number(s['p1']), p2: Number(s['p2']), p3: Number(s['p3']) }));
  const cursors = (name: string): ReadonlySet<number> => {
    const root = Number(db.prepare('SELECT rootpage FROM sqlite_schema WHERE name = ?').get(name)?.['rootpage']);
    return new Set(steps.filter((s) => s.does === 'OpenRead' && s.p2 === root).map((s) => s.p1));
  };
  const table = cursors('events'), byTask = cursors('events_task');
  const sought = new Set(steps.filter((s) => (s.does === 'DeferredSeek' || s.does === 'Seek') && byTask.has(s.p1)).map((s) => s.p3));
  return steps.filter((s) => s.does === 'Column' && table.has(s.p1) && !sought.has(s.p1)).length;
};

describe('store', () => {
  it('stores kinded memories and recalls by BM25 over words, ignoring punctuation', () => {
    const opened = openStore(':memory:');
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const store = opened.value;
    expect(store.insertMemory({ text: 'the prefix must cache on turn two', kind: 'rule', tags: ['R1'], source: 't' }).ok).toBe(true);
    expect(store.insertMemory({ text: 'codex boots slowly', kind: 'project', tags: [], source: 't' }).ok).toBe(true);
    const hits = store.recall('why does the prefix cache?', 5);
    expect(hits.ok && hits.value.map((m) => m.text)).toEqual(['the prefix must cache on turn two']);
    expect(store.recall('???', 5)).toEqual({ ok: true, value: [] });
    expect(store.byKind('project').ok && store.byKind('project')).toEqual({ ok: true, value: [expect.objectContaining({ text: 'codex boots slowly', tags: [] })] });
    expect(store.addTask('measure boot', 'investigate')).toEqual({ ok: true, value: '1' });
    expect(store.ensureTask('e3-01', 'eval', 'implement').ok).toBe(true);
    expect(store.addTask('second', 'implement')).toEqual({ ok: true, value: '2' });
    expect(store.updateTask('1', { state: 'running', workerId: 'w1', costUsd: 0.5 }).ok).toBe(true);
    const rows = store.tasks();
    expect(rows.ok && rows.value.map((r) => [r.id, r.mode, r.state, r.workerId, r.costUsd])).toEqual([['1', 'investigate', 'running', 'w1', 0.5], ['e3-01', 'implement', 'queued', null, 0], ['2', 'implement', 'queued', null, 0]]);
    expect(store.appendEvent({ type: 'task.created', taskId: '1', brief: 'x', compiled: null, seq: 1, at: 0 }).ok).toBe(true);
    expect(store.lastSeq()).toBe(1);
    expect(store.addUsage({ taskId: null, workerId: 'front', role: '', path: 'front', input: 10, output: 5, cacheRead: 8, cacheWrite: 0, costUsd: 0 }).ok).toBe(true);
    expect(store.addUsage({ taskId: '1', workerId: 'w1', role: '', path: 'worker', input: 100, output: 50, cacheRead: 0, cacheWrite: 0, costUsd: 0.1 }).ok).toBe(true);
    const front = store.usage({ path: 'front' });
    expect(front.ok && front.value.map((r) => r.cacheRead)).toEqual([8]);
    const task = store.usage({ taskId: '1' });
    expect(task.ok && task.value.map((r) => r.workerId)).toEqual(['w1']);
    store.close();
  });

  // 2026-09-25 (the owner's #83): a worker's pane read back is its calls and words, never its usage rows — a third of
  // a task's events on the owner's store — so the read names its types and gets the newest of them, oldest first.
  it("reads one task's events of the given types only, the newest of them, oldest first", () => {
    const store = seedStore([]);
    const tool = (taskId: string, seq: number) => ({ type: 'worker.tool' as const, taskId, workerId: 'w', name: 'Read', input: {}, parent: null, id: `c${String(seq)}`, seq, at: seq });
    store.appendEvent(tool('8', 1));
    store.appendEvent({ type: 'worker.text', taskId: '8', workerId: 'w', text: 'reading', seq: 2, at: 2 });
    store.appendEvent(tool('83', 3));
    store.appendEvent(tool('8', 4));
    store.appendEvent(tool('8', 5));
    const read = store.events('8', 2, ['worker.tool']);
    expect(read.ok && read.value.map((e) => e.seq)).toEqual([4, 5]);
    // Without types it is the trace it always was: every kind, `83` never taken for `8`.
    const all = store.events('8', 10);
    expect(all.ok && all.value.map((e) => e.type)).toEqual(['worker.tool', 'worker.text', 'worker.tool', 'worker.tool']);
    store.close();
  });

  /** Finished tasks of one goal, each filed to resolve the conflict of the one `fixes` names for it, and what `1`'s row told. */
  const goalParts = async (ids: readonly string[], fixes: Readonly<Record<string, string>> = {}) => {
    const path = join(await tempDir(), 'goal-landing.sqlite');
    const store = seedStore([], path);
    for (const id of ids) {
      const ref = fixes[id];
      store.ensureTask(id, `part ${id}`, 'implement', ref === undefined ? undefined : { kind: 'merge-fix', ref });
      fakeDone(store, id, { goalId: 'g1' });
    }
    const told: (number | undefined)[] = [];
    store.onRow((id, row) => { if (id === '1') told.push(row?.goalLandedAt); });
    const landedAt = (s = store) => { const rows = s.tasks(); return rows.ok ? rows.value.map((r) => r.goalLandedAt) : rows.error; };
    return {
      store, told, landedAt,
      landing: (taskId: string, outcome: 'landed' | 'conflict', at: number, fixTaskId = '') => store.nextSeq({ type: 'goal.landed', goalId: 'g1', taskId, outcome, detail: '', fixTaskId, at }),
      reopened: () => { store.close(); const again = seedStore([], path), read = landedAt(again); again.close(); return read; },
    };
  };

  it('says when a finished task landed on its goal’s branch, off the landing it recorded, live and after a reopen', async () => {
    const { store, told, landing, landedAt, reopened } = await goalParts(['1', '2', '3', '4']);
    landing('1', 'landed', 1_000);
    landing('1', 'landed', 2_000);
    landing('2', 'conflict', 1_500);
    landing('3', 'landed', 1_600);
    expect(told).toEqual([1_000, 2_000]);
    expect(landedAt()).toEqual([2_000, undefined, 1_600, undefined]);
    // Its goal's merge takes it to the target branch: from then on it is merged.
    store.updateTask('3', { state: 'merged' });
    expect(landedAt()).toEqual([2_000, undefined, undefined, undefined]);
    expect(reopened()).toEqual([2_000, undefined, undefined, undefined]);
  });

  it('counts a task whose conflict another task resolved as landed when that one lands, live and after a reopen', async () => {
    const { told, landing, landedAt, reopened } = await goalParts(['1', '2', '3'], { 2: '1', 3: '2' });
    landing('1', 'conflict', 1_000, '2');
    // The fix conflicted in turn and has its one retry: nothing of the three is in yet.
    landing('2', 'conflict', 2_000, '3');
    expect(landedAt()).toEqual([undefined, undefined, undefined]);
    landing('3', 'landed', 3_000);
    expect(landedAt()).toEqual([3_000, 3_000, 3_000]);
    expect(told).toEqual([undefined, undefined, 3_000]);
    // Commits made after the fix are tried on their own: a conflict in them is not the fix's to carry.
    landing('1', 'conflict', 4_000);
    expect(landedAt()).toEqual([undefined, 3_000, 3_000]);
    expect(reopened()).toEqual([undefined, 3_000, 3_000]);
  });

  it('keeps the merge time through later writes, reconnects and old-store migration', async () => {
    const path = join(await tempDir(), 'merge-clock.sqlite');
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    const store = opened.value;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    try {
      store.ensureTask('1', 'land this', 'implement');
      store.updateTask('1', { state: 'merged' });
      expect(store.task('1')).toMatchObject({ value: { mergedAt: 1_000 } });
      clock.mockReturnValue(2_000);
      store.updateTask('1', { name: 'later name', dismissedAt: 2_000, state: 'merged' });
      expect(store.tasks()).toMatchObject({ value: [{ mergedAt: 1_000, updatedAt: 2_000 }] });
      // An explicit resume queues merged work before a worker takes it.
      expect(store.updateTask('1', { state: 'queued' }).ok).toBe(true);
      expect(store.updateTask('1', { state: 'running' }).ok).toBe(true);
      expect(store.task('1')).toMatchObject({ value: { state: 'running' } });
      const resumed = store.task('1');
      expect(resumed.ok && resumed.value?.mergedAt).toBeUndefined();
      clock.mockReturnValue(3_000);
      store.updateTask('1', { state: 'merged' });
      expect(store.task('1')).toMatchObject({ value: { mergedAt: 3_000 } });
      store.appendEvent({ type: 'task.merged', taskId: '1', branch: 'b1', files: [], auto: false, seq: 1, at: 3_000 });
      store.ensureTask('2', 'old row without an event', 'implement');
      store.updateTask('2', { state: 'merged' });
    } finally { clock.mockRestore(); store.close(); }
    const again = openStore(path);
    if (!again.ok) throw again.error;
    expect(again.value.task('1')).toMatchObject({ value: { mergedAt: 3_000 } });
    again.value.close();
    const old = openDb(path);
    rewind(old, 46);
    old.close();
    const migrated = openStore(path);
    if (!migrated.ok) throw migrated.error;
    try {
      expect(migrated.value.task('1')).toMatchObject({ value: { mergedAt: 3_000 } });
      const unknown = migrated.value.task('2');
      expect(unknown.ok && unknown.value?.mergedAt).toBeUndefined();
    } finally { migrated.value.close(); }
  });

  // Row 20 (the owner, 2026-09-16: a finished row stays in the crew "until a user removes it"). The removal is a
  // fact about the row, kept on it (v22 `dismissed_at`, 0 for a row in the crew) so the next client reads the same
  // crew as the one that removed it; a task started again is back in it.
  it('keeps when a row was dismissed from the crew, and 0 for a row that was not', () => {
    const opened = openStore(':memory:');
    if (!opened.ok) throw opened.error;
    const store = opened.value;
    expect(store.addTask('a task', 'implement')).toEqual({ ok: true, value: '1' });
    const before = store.tasks();
    expect(before.ok && before.value.map((r) => r.dismissedAt)).toEqual([0]);
    expect(store.updateTask('1', { dismissedAt: 1_700_000_000_000 }).ok).toBe(true);
    const after = store.tasks();
    expect(after.ok && after.value.map((r) => r.dismissedAt)).toEqual([1_700_000_000_000]);
    expect(store.updateTask('1', { dismissedAt: 0 }).ok).toBe(true);
    const back = store.tasks();
    expect(back.ok && back.value.map((r) => r.dismissedAt)).toEqual([0]);
    store.close();
  });

  // Task row 66: your name for a worker is kept on its row (v35 `name`, '' while it has none); '' gives the number back.
  it('keeps the name you gave a task, and drops it for an empty one', () => {
    const store = seedStore([]);
    store.addTask('a task', 'implement');
    const names = (): readonly string[] => {
      const rows = store.tasks();
      return rows.ok ? rows.value.map((r) => r.name) : [];
    };
    expect(names()).toEqual(['']);
    expect(store.updateTask('1', { name: 'eth-check' }).ok).toBe(true);
    // A write that names nothing else leaves the name where it was.
    expect(store.updateTask('1', { state: 'running' }).ok).toBe(true);
    expect(names()).toEqual(['eth-check']);
    expect(store.updateTask('1', { name: '' }).ok).toBe(true);
    expect(names()).toEqual(['']);
    store.close();
  });

  // A green check's receipt (v43), replaced under its key, only the newest 2000 kept.
  it('keeps a receipt under its key and bounds unreferenced receipts atomically', async () => {
    const path = join(await tempDir(), 'receipts.sqlite'), opened = openStore(path);
    if (!opened.ok) throw opened.error;
    const store = opened.value;
    const receipt = { key: 'k', repo: '/r/.git', tree: 't', head: 'h', name: 'test', at: 1, body: '{}' };
    expect(store.findReceipt('k')).toEqual({ ok: true, value: null });
    expect(store.keepReceipt(receipt).ok).toBe(true);
    expect(store.findReceipt('k')).toEqual({ ok: true, value: receipt });
    expect(store.keepReceipt({ ...receipt, body: '{"again":1}', at: 2 }).ok).toBe(true);
    expect(store.findReceipt('k')).toEqual({ ok: true, value: { ...receipt, body: '{"again":1}', at: 2 } });
    const completions = ['task-completion', 'goal-completion'].map((name) => ({ ...receipt, key: name, name }));
    for (const completion of completions) expect(store.keepReceipt(completion).ok).toBe(true);
    // 2000 more, the 2001st row: the oldest, 'k', goes, and the oldest of the newest 2000 stays.
    for (let at = 3; at <= 2002; at += 1) store.keepReceipt({ ...receipt, key: `k${String(at)}`, at });
    expect([store.findReceipt('k'), store.findReceipt('k3')]).toEqual([{ ok: true, value: null }, { ok: true, value: { ...receipt, key: 'k3', at: 3 } }]);
    for (const completion of completions) expect(store.findReceipt(completion.key)).toEqual({ ok: true, value: null });
    const raw = openDb(path);
    try {
      expect(raw.prepare('SELECT count(*) AS n FROM receipts').get()?.['n']).toBe(2000);
      expect(store.keepReceipt({ ...receipt, key: 'clock-behind', at: 0 }).ok).toBe(true);
      expect(store.findReceipt('clock-behind')).toMatchObject({ value: { key: 'clock-behind' } });
      raw.exec("CREATE TRIGGER refuse_pruning BEFORE DELETE ON receipts BEGIN SELECT RAISE(FAIL, 'pruning refused'); END");
      expect(store.keepReceipt({ ...receipt, key: 'refused', at: 2003 })).toMatchObject({ ok: false, error: { message: 'pruning refused' } });
      expect(store.findReceipt('refused')).toEqual({ ok: true, value: null });
      expect(raw.prepare('SELECT count(*) AS n FROM receipts').get()?.['n']).toBe(2000);
      // Read last: the plan's statement holds its read of the file until this connection closes. Every save prunes, so the prune reads no event's body to learn which receipts are referenced: one pass over the
      // index of those references, and an unsettled record's alert sought among its own task's events (the owner's
      // store, 2026-11-23: 0.2-1.8 s of the daemon's loop a save, every completion and alert body read twice).
      const reads = raw.prepare(`EXPLAIN QUERY PLAN ${PRUNE_RECEIPTS}`).all('k', 2000).map((row) => String(row['detail']).replace('COVERING ', '')).filter((step) => /^(?:SCAN|SEARCH) (?:events|e)\b/.test(step));
      expect(reads.toSorted()).toEqual(['SCAN events USING INDEX events_receipt', 'SEARCH e USING INDEX events_task (task_id=?)', 'SEARCH e USING INDEX events_task (task_id=?)']);
      expect(eventColumnsRead(raw, PRUNE_RECEIPTS)).toBe(0);
      // Without the index, or with an expression it does not hold, the same count finds the bodies read.
      const noIndex = PRUNE_RECEIPTS.replace('FROM events WHERE', 'FROM events NOT INDEXED WHERE'), other = PRUNE_RECEIPTS.replaceAll("type = 'goal.done'", "type = 'goal.ended'");
      for (const sql of [noIndex, other]) {
        expect(sql).not.toBe(PRUNE_RECEIPTS);
        expect(eventColumnsRead(raw, sql)).toBeGreaterThan(0);
      }
    } finally { raw.close(); store.close(); }
  });

  /** One oversized `memory.restore` or `/why` line took the whole daemon with it: the MATCH grew one OR-ed term
   *  per word and FTS5's cost is quadratic in that count, so the last recall below measured 23.8 s before the
   *  cap and 74 ms after it — and a recall is synchronous, so every client and every running task waits on it.
   *  The query is bounded now; the text is not (bugs.md open 3, 2026-09-05). */
  it('bounds an oversized recall query and keeps the words that decide the hits', () => {
    const filler = (n: number): string => Array.from({ length: n }, (_, i) => `word${String(i)}`).join(' ');
    const long = `${filler(50_000)} zanzibar ${filler(50_000)}`;
    const store = seedStore([
      { text: long, kind: 'project' },
      { text: 'ssh into the box', kind: 'project' },
    ]);
    // A memory longer than the cap is still stored whole, and still found by one distinctive word of it.
    const found = store.recall('zanzibar', 5);
    expect(found.ok && found.value.map((m) => m.text.length)).toEqual([long.length]);
    // At or under the cap nothing is narrowed, so a query of short words asks for exactly what it says.
    const short = store.recall('ssh', 5);
    expect(short.ok && short.value.map((m) => m.text)).toEqual(['ssh into the box']);
    // Over it the selective words decide: 200 stopwords ahead of the one that matters must not crowd it out.
    const buried = store.recall(`${'the and for with '.repeat(50)} zanzibar`, 5);
    expect(buried.ok && buried.value.map((m) => m.text.length)).toEqual([long.length]);
    // 74 ms after the cap, 23.8 s before it, and the cost is FTS5's, in the terms one MATCH carries: so the terms are
    // counted, not the recall timed (rule 3) — a 200,001-word query hands FTS5 no more than the cap's 128.
    matches.length = 0;
    const huge = store.recall(`zanzibar ${filler(200_000)}`, 5);
    expect(huge.ok && huge.value.map((m) => m.text.length)).toEqual([long.length]);
    expect(matches.map((m) => [m.split(' OR ').length <= MAX_TERMS, m.includes('"zanzibar"')])).toEqual([[true, true]]);
    store.close();
  });

  /** Reproduced on a real 3 MB HFS+ image: with the volume down to 28 KB free, 52 emitted events left 5 rows in
   *  the transcript and $50.25 of a task's cost left $3.25 in the ledger, and nothing said a word — the daemon's
   *  transcript listener voids `appendEvent`'s Result and the three `addUsage` call sites never take one. A
   *  dropped table forces the same failing write here, portably. The sink below does what the daemon will do
   *  with the sentence — put it on the bus — which is written straight back into this same store, so a store
   *  that said it after latching, rather than before, would announce its own announcement for ever
   *  (bugs.md open 10, R8, R29, 2026-09-05). */
  it('leaves a store file the adapter can vouch for: WAL persisted, the schema version stamped (1.35)', async () => {
    // On a real file, not :memory:, because WAL and user_version live in the file — this is what step 2
    // must find intact when a different runtime opens the same store.
    const path = join(await tempDir(), 'store.sqlite');
    const opened = openStore(path);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.value.ensureTask('1', 'existing task before executor evidence', 'implement').ok).toBe(true);
    opened.value.close();
    const db = openDb(path);
    rewind(db, 53);
    db.close();
    const migrated = openStore(path);
    if (!migrated.ok) throw migrated.error;
    try {
      const old = migrated.value.task('1');
      expect(old).toMatchObject({ ok: true, value: { brief: 'existing task before executor evidence' } });
      if (!old.ok) throw old.error;
      expect(old.value?.executorExit).toBeUndefined();
    } finally { migrated.value.close(); }
    const after = openDb(path);
    expect(after.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(after.prepare('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION });
    after.close();
  });

  it('says once that it stopped taking writes, and says it again after it has recovered and stopped a second time', async () => {
    const path = join(await tempDir(), 'store.sqlite');
    const said: string[] = [];
    const opened = openStore(path, (line) => {
      said.push(line);
      bus.emit({ type: 'task.alert', taskId: '1', kind: 'declared', detail: line });
    });
    if (!opened.ok) throw opened.error;
    const store = opened.value;
    // Memory boot's wiring, on a file so an outage can be forced: shared stamps, listener persistence.
    const bus = createBus((event) => store.nextSeq(event, { persist: false }));
    bus.subscribe((e) => {
      if (!LIVE_EVENTS.has(e.type)) void store.appendEvent(e);
    });
    const usage = { taskId: '1', workerId: 'w1', path: 'worker', role: 'builder', input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0.25 };
    /** One turn's worth of the two silent writes, and what the store actually kept of them: `-1` when the
     *  transcript cannot even be read back. */
    const turn = (text: string): { readonly kept: number; readonly billed: boolean } => {
      bus.emit({ type: 'worker.text', taskId: '1', workerId: 'w1', text });
      const billed = store.addUsage(usage).ok;
      const rows = store.events('1', 10);
      return { kept: rows.ok ? rows.value.length : -1, billed };
    };
    expect(turn('before the disk fills')).toEqual({ kept: 1, billed: true });
    expect(said).toEqual([]);

    // The disk, from the two statements' point of view: what they write is not there to be written to.
    const outside = openDb(path);
    outside.exec('DROP TABLE events; DROP TABLE usage;');
    for (let i = 0; i < 20; i += 1) expect(turn(`line ${String(i)}`)).toEqual({ kept: -1, billed: false });
    // Forty lost writes, one sentence: it names the file, what is now incomplete, and the way out.
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(path);
    expect(said[0]).toContain('the transcript and the cost ledger are incomplete from here');
    expect(said[0]).toContain('free space on that disk');

    // Room again: recording resumes with nothing to restart, and the next outage is said afresh, not swallowed.
    // The ledger comes back as **this build** writes it: `USAGE_SCHEMA` is the shape the table was created at, and
    // every column added since is a step (`USAGE_V29`, the leg a row's money belongs to — row 6; `USAGE_V41`, the
    // model that served its turn and the tool calls it ran; `EVENTS_V32`, the task id a task's events are read by; v66, the
    // leg a row was booked in, which settles that leg's claim).
    const ledgerSteps = [...NATIVE_USAGE_V59, ...SPEND_RESERVATIONS_V66].filter((sql) => sql.startsWith('ALTER TABLE usage ')).map((sql) => `${sql};`);
    outside.exec([EVENTS_SCHEMA, ...EVENTS_V32.map((sql) => `${sql};`), USAGE_SCHEMA, ...USAGE_V29.map((sql) => `${sql};`), ...USAGE_V41.map((sql) => `${sql};`), ...ledgerSteps].join('\n'));
    expect(turn('after')).toEqual({ kept: 1, billed: true });
    expect(said).toHaveLength(1);
    outside.exec('DROP TABLE usage;');
    expect(store.addUsage(usage).ok).toBe(false);
    expect(said).toHaveLength(2);
    outside.close();
    store.close();
  });
});

// One writer (scale step 4): `doctor`, and `memory` export beside a running daemon, open the store for reading alone —
// no migration, no header stamped, no write — and a store this Briefy would migrate is the daemon's, refused here.
describe('a store opened for reading', () => {
  it('reads what the writer wrote, writes nothing, and refuses a store at another version', async () => {
    const path = join(await tempDir(), 'briefy.sqlite');
    const writer = openStore(path);
    if (!writer.ok) throw writer.error;
    const id = writer.value.addTask('measure boot', 'investigate');
    writer.value.close();
    const reading = openStore(path, undefined, { reading: true });
    if (!reading.ok) throw reading.error;
    const rows = reading.value.tasks();
    expect(rows.ok && rows.value.map((r) => r.id)).toEqual([id.ok ? id.value : '']);
    expect(reading.value.addTask('a write', 'investigate').ok).toBe(false);
    reading.value.close();
    const db = openDb(path);
    db.exec(`PRAGMA user_version = ${String(SCHEMA_VERSION - 1)}`);
    db.close();
    const older = openStore(path, undefined, { reading: true });
    expect(older.ok ? 'opened' : older.error.message).toContain('start the daemon once');
    expect(Number(openDb(path).prepare('PRAGMA user_version').get()?.['user_version'])).toBe(SCHEMA_VERSION - 1);
  });
});


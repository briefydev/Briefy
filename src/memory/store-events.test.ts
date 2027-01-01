// The event log at heavy size (2026-09-25): a task read by its id, finished work sealed into a tape that reads back as
// the same log, finished words packed, and a seq never handed out twice — whatever was packed or sealed away.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ACK, createBus, type RootBus, type Stamped } from '../core/events.js';
import { recordLog } from '../harness/keep-log.js';
import { tempDir } from '../workers/fixture.js';
import { onHost, ranAlone } from '../workers/jail-fixture.js';
import { openDb } from './db.js';
import { rewind, seedStore } from './fixture.js';
import { openStore, type Store } from './store.js';
import { tapeOf } from './tape.js';

/** Every tape decompressed, counted: a page read must not decompress the whole tape again per scroll step. */
const zstd = vi.hoisted(() => ({ compressed: 0, decompressed: 0 }));
vi.mock(import('node:zlib'), async (importOriginal) => (await import('./zstd-fixture.js')).zstdCounted(importOriginal, zstd));

/** How finely a live event's seq divides the step after its handle's last one (`store-events.ts LIVE_STEPS`). */
const LIVE_STEPS = 65_536;
const tool = (taskId: string, seq: number, name = 'Read'): Stamped => ({ type: 'worker.tool', taskId, workerId: 'w', name, input: { file_path: `f${String(seq)}.ts` }, parent: null, id: `c${String(seq)}`, seq, at: seq, repo: '/r' });
const words = (turnId: string, text: string, seq: number): Stamped => ({ type: 'turn.delta', turnId, text, seq, at: seq, repo: '/r' });
const seqs = (r: ReturnType<Store['events']>): readonly number[] => (r.ok ? r.value.map((e) => e.seq) : []);
/** A new store on disk, or another handle on an existing file. */
const onDisk = async (existing?: string): Promise<{ readonly path: string; readonly store: Store }> => {
  const path = existing ?? join(await tempDir(), 'store.sqlite');
  const opened = openStore(path);
  if (!opened.ok) throw opened.error;
  return { path, store: opened.value };
};
const put = (store: Store, events: readonly Stamped[]): void => {
  for (const e of events) store.appendEvent(e);
};
/** Each WAL frame whose database-size field is nonzero ends one committed write transaction. */
const commits = (path: string): number => {
  const wal = readFileSync(`${path}-wal`);
  if (wal.length === 0) return 0;
  const frame = wal.readUInt32BE(8) + 24;
  let count = 0;
  for (let offset = 32; offset + frame <= wal.length; offset += frame) count += Number(wal.readUInt32BE(offset + 4) !== 0);
  return count;
};

describe('a task read by its id', () => {
  it('reads the task’s own events — not one that names it inside, not task 83 for 8 — the newest, oldest first', () => {
    const store = seedStore([]);
    put(store, [tool('8', 1), tool('83', 2), tool('8', 3), { type: 'tool.result', turnId: 't1', callId: 'm4', name: 'delegate', output: { taskId: '8' }, ms: 9, seq: 4, at: 4, repo: '/r' }, tool('8', 5)]);
    expect(seqs(store.events('8', 2))).toEqual([3, 5]);
    expect(seqs(store.events('8', 10, ['worker.tool']))).toEqual([1, 3, 5]);
    store.close();
  });

  it('replays a red merge stored with its task under `workId` as the same fact, with the rows around it', async () => {
    const { path, store: fresh } = await onDisk();
    put(fresh, [tool('4', 1), tool('4', 3)]);
    fresh.close();
    const db = openDb(path), old = { type: 'merge.red', workId: '4', into: 'main', checks: ['test'], seq: 2, at: 2, repo: '/r' };
    db.prepare('INSERT INTO events (seq, at, type, body) VALUES (2, 2, ?, ?)').run(old.type, JSON.stringify(old));
    db.close();
    const { store } = await onDisk(path);
    const replayed = store.recent(['worker.tool', 'merge.red'], 10, '/r');
    expect(replayed.ok ? replayed.value : replayed.error).toEqual([tool('4', 1), { type: 'merge.red', taskId: '4', into: 'main', checks: ['test'], seq: 2, at: 2, repo: '/r' }, tool('4', 3)]);
    expect(seqs(store.events('4', 10))).toEqual([1, 3]);
    store.close();
  });

  it('takes a v31 store’s rows with it: they are read by id the moment it opens', async () => {
    const { path, store: fresh } = await onDisk();
    put(fresh, [tool('4', 1)]);
    fresh.close();
    // Back to what v31 wrote: no column, no indexes, no tapes — and none of what came after.
    const db = openDb(path);
    rewind(db, 31);
    db.close();
    const opened = openStore(path);
    if (!opened.ok) throw opened.error;
    expect(seqs(opened.value.events('4', 10))).toEqual([1]);
    opened.value.close();
  });
});

describe('a line read by its key', () => {
  /** How many other lines' tasks stand after the line's first: past any window a newest-so-many read keeps. */
  const OTHERS = 300;
  const stamped = (seq: number) => ({ seq, at: seq, repo: '/r' });
  const filed = (taskId: string, id: string, seq: number): Stamped => ({ type: 'task.created', taskId, brief: `about ${id}`, compiled: null, line: { id, text: 'add a README' }, ...stamped(seq) });

  it('finds every event of the line, however old, and none of another line or one that only names it', () => {
    const store = seedStore([]);
    const others = Array.from({ length: OTHERS }, (_, i) => filed(String(i + 10), `r1:t${String(i + 10)}`, i + 2));
    put(store, [
      filed('1', 'r1:t1', 1), ...others,
      filed('2', 'r1:t1', 400), filed('3', 'r1:t10', 401), { type: 'task.created', taskId: '4', brief: 'r1:t1', compiled: null, ...stamped(402) },
      { type: 'files.copied', folder: '/p', commit: 'c', files: [], line: { id: 'r1:t1', text: 'add a README' }, ...stamped(403) },
      { type: 'repo.initialised', folder: '/n', files: 0, ignored: false, how: 'hand', setup: { line: 'r1:t1', ignore: '' }, made: { place: 'p', line: 'l', asked: 'h', key: 'r1:t2', copies: [], ignore: '' }, ...stamped(404) },
      { type: 'line.undone', line: 'r1:t1', tasks: ['1', '2'], ...stamped(405) },
    ]);
    const types = ['task.created', 'files.copied', 'repo.initialised', 'line.undone'];
    expect(seqs(store.recent(types, Number.MAX_SAFE_INTEGER, undefined, { line: 'r1:t1' }))).toEqual([1, 400, 403, 404, 405]);
    // Filtered before the limit: the newest of the line, never the newest of the log.
    expect(seqs(store.recent(['task.created'], 1, undefined, { line: 'r1:t1' }))).toEqual([400]);
    expect(seqs(store.recent(types, Number.MAX_SAFE_INTEGER, undefined, { line: 'r1:t2' }))).toEqual([404]);
    store.close();
  });
});

describe('finished work sealed into a tape', () => {
  const milestone = (seq: number): Stamped => ({ type: 'task.done', taskId: '7', summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'b', firstDone: false, reviewOf: null, seq, at: seq, repo: '/r' });

  it('reads back as the same log, keeps milestones live, and grows again after a resume', () => {
    const store = seedStore([]);
    put(store, [tool('7', 1), tool('7', 2), milestone(3), tool('9', 4)]);
    const before = store.events('7', 100);
    const tape = store.seal('7');
    expect(tape.ok && tape.value?.events).toBe(2);
    expect(store.events('7', 100)).toEqual(before);
    // The stream left the live table; the milestone and another task's stream did not.
    const live = store.recent(['worker.tool', 'task.done'], 100);
    expect(live.ok && live.value.map((e) => e.seq)).toEqual([3, 4]);
    // A resumed worker writes on; the next seal takes the new rows into the same tape.
    put(store, [tool('7', 5)]);
    expect(seqs(store.events('7', 100))).toEqual([1, 2, 3, 5]);
    store.seal('7');
    const grown = store.tapeOf('7');
    expect(grown.ok && grown.value?.events).toBe(3);
    expect(seqs(store.events('7', 2, ['worker.tool']))).toEqual([2, 5]);
    expect(store.seal('7')).toEqual({ ok: true, value: null });
    store.close();
  });

  it('never hands a seq out twice, when the newest rows were the ones sealed away', async () => {
    const { path, store } = await onDisk();
    put(store, [milestone(1), tool('7', 2), tool('7', 3)]);
    store.seal('7');
    expect(store.lastSeq()).toBe(3);
    store.close();
    const again = openStore(path);
    if (!again.ok) throw again.error;
    expect(again.value.lastSeq()).toBe(3);
    again.value.close();
  });

  it('refuses unreserved stamps across shared handles during counter failure and recovers', async () => {
    const { path, store: daemon } = await onDisk();
    const a = createBus((event) => daemon.nextSeq(event));
    expect(a.emit({ type: 'chat.cleared' })?.seq).toBe(1);
    const { store: host } = await onDisk(path);
    const b = createBus((event) => host.nextSeq(event));
    const delivered: number[] = [];
    for (const bus of [a, b]) bus.subscribe((event) => delivered.push(event.seq));
    const db = openDb(path);
    db.exec("CREATE TRIGGER refuse_write BEFORE UPDATE ON upkeep WHEN OLD.name = 'seq' BEGIN SELECT RAISE(ABORT, 'shared counter refused'); END");
    // Neither a seeded handle nor a first allocation may publish a kept event's stamp the counter did not reserve. A
    // live event needs none on a seeded handle — it is numbered after that handle's last seq — and on a first
    // allocation is refused like the rest.
    for (const bus of [a, b]) expect(() => bus.emit({ type: 'chat.cleared' })).toThrow('shared counter refused');
    expect(() => b.emit({ type: 'turn.thinking', turnId: 't1', tokens: 1, ended: false })).toThrow('shared counter refused');
    const live = 1 + 1 / LIVE_STEPS;
    expect(a.emit({ type: 'turn.thinking', turnId: 't1', tokens: 1, ended: false })?.seq).toBe(live);
    expect(delivered).toEqual([live]);
    expect(daemon.lastSeq()).toBe(1);
    expect(host.lastSeq()).toBe(1);
    expect(seqs(daemon.recent(['chat.cleared'], 100))).toEqual([1]);
    db.exec('DROP TRIGGER refuse_write');
    const recovered = [b, a, b, a].map((bus) => bus.emit({ type: 'chat.cleared' })?.seq);
    expect(recovered).toEqual([2, 3, 4, 5]);
    expect(delivered).toEqual([live, ...recovered]);
    expect(seqs(host.recent(['chat.cleared'], 100))).toEqual([1, 2, 3, 4, 5]);
    db.close();
    host.close();
    daemon.close();
  });

  it('numbers live events from memory, after their handle\'s last seq and before its next, with no write', async () => {
    const { path, store: daemon } = await onDisk();
    const { store: host } = await onDisk(path);
    const a = createBus((event) => daemon.nextSeq(event));
    const b = createBus((event) => host.nextSeq(event));
    const thinking = (bus: RootBus): number | undefined => bus.emit({ type: 'turn.thinking', turnId: 't1', tokens: 1, ended: false })?.seq;
    expect([a, b].map((bus) => bus.emit({ type: 'chat.cleared' })?.seq)).toEqual([1, 2]);
    const before = commits(path);
    const live = [a, a, b].map(thinking);
    expect(commits(path)).toBe(before);
    // Each after its own handle's last seq, which no other handle took: no two meet, and none is a kept event's.
    expect(live).toEqual([1 + 1 / LIVE_STEPS, 1 + 2 / LIVE_STEPS, 2 + 1 / LIVE_STEPS]);
    expect(a.emit({ type: 'chat.cleared' })?.seq).toBe(3);
    expect(thinking(a)).toBe(3 + 1 / LIVE_STEPS);
    expect(daemon.lastSeq()).toBe(3);
    expect(daemon.recent(['turn.thinking'], 10)).toEqual({ ok: true, value: [] });
    host.close();
    daemon.close();
  });

  it('drops late emits without delivery or stamps and logs once per event type', async () => {
    const { path, store } = await onDisk();
    const { store: observer } = await onDisk(path);
    const delivered: Stamped[] = [];
    const forwarded: Stamped[] = [];
    const scoped: Stamped[] = [];
    const bus = createBus((event) => store.nextSeq(event), (event) => { forwarded.push(event); });
    bus.subscribe((event) => { delivered.push(event); });
    const repo = bus.forRepo('/r');
    repo.subscribe((event) => { scoped.push(event); });
    const first = repo.emit({ type: 'chat.cleared' });
    expect(first?.seq).toBe(1);
    store.close();
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      for (const emitter of [bus, repo]) {
        expect(emitter.emit({ type: 'chat.cleared' })).toBeNull();
        expect(emitter.emit({ type: 'turn.thinking', turnId: 't1', tokens: 1, ended: false })).toBeNull();
      }
      expect(delivered).toEqual([first]);
      expect(scoped).toEqual([first]);
      expect(forwarded).toEqual([first]);
      expect(observer.lastSeq()).toBe(1);
      expect(observer.recent(['chat.cleared', 'turn.thinking'], 10)).toMatchObject({ value: [first] });
      expect(log.mock.calls.map(([line]) => line)).toEqual([
        expect.stringMatching(/ store closed: chat\.cleared dropped\n$/u),
        expect.stringMatching(/ store closed: turn\.thinking dropped\n$/u),
      ]);
    } finally {
      log.mockRestore();
      observer.close();
    }
  });

  it('halves persistence commits across shared counters, rolls back a failed insert, and continues after restart', async () => {
    const { path, store: daemon } = await onDisk();
    put(daemon, [tool('7', 1), tool('7', 2), tool('7', 5)]);
    const { store: host } = await onDisk(path);
    const other = openStore(path);
    if (!other.ok) throw other.error;
    const db = openDb(path);
    const a = createBus((event) => daemon.nextSeq(event));
    db.exec("CREATE TRIGGER refuse_event BEFORE INSERT ON events WHEN NEW.type = 'store.degraded' BEGIN SELECT RAISE(ABORT, 'event insert refused'); END");
    expect(() => a.emit({ type: 'store.degraded', detail: 'first allocation' })).toThrow('event insert refused');
    expect(daemon.lastSeq()).toBe(5);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const legacy = createBus(() => daemon.nextSeq());
    legacy.subscribe((e) => { daemon.appendEvent(e); });
    for (let i = 0; i < 5; i += 1) legacy.emit({ type: 'chat.cleared' });
    const before = commits(path);
    expect(before).toBe(10);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const heard: number[] = [];
    const transcript = recordLog(daemon, a, { persisted: true });
    // Three handles on one file — the daemon's and two more, as `doctor` and `memory` open while it runs — share one counter.
    const b = createBus((event) => host.nextSeq(event));
    b.subscribe((s) => { heard.push(s.seq); });
    const c = createBus((event) => other.value.nextSeq(event));
    const order = [a, b, c, a, b].map((bus) => bus.forRepo('/r').emit({ type: 'chat.cleared' })?.seq);
    expect(order).toEqual([11, 12, 13, 14, 15]);
    expect(heard).toEqual([12, 15]);
    expect(commits(path)).toBe(before / 2);
    expect(seqs(daemon.recent(['chat.cleared'], 100))).toEqual([6, 7, 8, 9, 10, ...order]);
    expect(daemon.recent(['chat.cleared'], 1)).toMatchObject({ value: [{ seq: 15, repo: '/r' }] });
    const told: number[] = [];
    a.forRepo('/r').subscribe((s) => told.push(s.seq));
    a.inject({ type: 'chat.cleared', seq: 7, at: 7, repo: '/r' });
    expect(told).toEqual([7]);
    expect(seqs(daemon.recent(['chat.cleared'], 100))).toHaveLength(10);
    // Both the first allocation and an already-seeded counter must survive an insert rolling back.
    const fresh = openStore(path);
    if (!fresh.ok) throw fresh.error;
    const failing = createBus((event) => fresh.value.nextSeq(event));
    for (const bus of [failing, a]) {
      expect(() => bus.emit({ type: 'store.degraded', detail: 'refuse' })).toThrow('event insert refused');
      expect(daemon.lastSeq()).toBe(15);
    }
    expect(failing.emit({ type: 'chat.cleared' })?.seq).toBe(16);
    expect(() => a.emit({ type: 'worker.tool', taskId: '7', workerId: 'w', name: 'Read', input: { invalid: 1n }, parent: null, id: 'bad' })).toThrow(/BigInt/iu);
    expect(daemon.lastSeq()).toBe(16);
    // A live event takes nothing from the counter: it is numbered after the seq this handle took last, 14.
    expect(a.emit({ type: 'turn.thinking', turnId: 't1', tokens: 1, ended: false })?.seq).toBe(14 + 1 / LIVE_STEPS);
    expect(daemon.recent(['turn.thinking'], 100)).toEqual({ ok: true, value: [] });
    expect(seqs(daemon.events('7', 10))).toEqual([1, 2, 5]);
    db.close();
    fresh.value.close();
    other.value.close();
    host.close();
    transcript.close();
    const again = openStore(path);
    if (!again.ok) throw again.error;
    const restarted = createBus((event) => again.value.nextSeq(event));
    expect(restarted.emit({ type: 'chat.cleared' })?.seq).toBe(17);
    expect(seqs(again.value.recent(['chat.cleared'], 100))).toEqual([6, 7, 8, 9, 10, ...order, 16, 17]);
    again.value.close();
  });

  onHost('persists every event from a daemon and two hosts allocating concurrently, then reopens above them all', async () => {
    const { path, store } = await onDisk();
    store.close();
    const program = `
      import { openStore } from ${JSON.stringify(join(import.meta.dirname, 'store.ts'))};
      import { createBus } from ${JSON.stringify(join(import.meta.dirname, '../core/events.ts'))};
      const opened = openStore(process.argv[1]);
      if (!opened.ok) throw opened.error;
      const store = opened.value;
      const bus = createBus((event) => store.nextSeq(event));
      const seqs = Array.from({ length: 40 }, () => bus.emit({ type: 'chat.cleared' })?.seq);
      store.close();
      console.log(JSON.stringify(seqs));
    `;
    const writers = await Promise.all(['daemon', 'host-a', 'host-b'].map(() => ranAlone(program, [path], z.array(z.number()))));
    const again = openStore(path);
    if (!again.ok) throw again.error;
    for (const writer of writers) expect(writer).toEqual([...writer].sort((a, b) => a - b));
    const allocated = writers.flat().sort((a, b) => a - b);
    expect(allocated).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    expect(seqs(again.value.recent(['chat.cleared'], 200))).toEqual(allocated);
    const bus = createBus((event) => again.value.nextSeq(event));
    expect(bus.emit({ type: 'chat.cleared' })?.seq).toBe(121);
    again.value.close();
  });

  it('says a tape changed after it was sealed, and never reads it as a different log', async () => {
    const { path, store } = await onDisk();
    put(store, [tool('7', 1), tool('7', 2)]);
    store.seal('7');
    const db = openDb(path);
    db.exec("UPDATE tapes SET hash = 'tampered' WHERE task_id = '7'");
    db.close();
    const read = store.events('7', 10);
    expect(read.ok ? '' : read.error.message).toContain('does not match the fingerprint');
    store.close();
  });

  it('loses nothing a fixture wrote with one seq twice, and keeps the order it was written in', () => {
    const store = seedStore([]);
    put(store, [tool('7', 1, 'Read'), tool('7', 1, 'Bash')]);
    const names = (): readonly string[] => {
      const read = store.events('7', 10);
      return read.ok ? read.value.map((e) => ('name' in e ? e.name : e.type)) : [];
    };
    expect(names()).toEqual(['Read', 'Bash']);
    store.seal('7');
    expect(names()).toEqual(['Read', 'Bash']);
    store.close();
  });

  it('finds the finished tasks whose stream is still live', () => {
    const store = seedStore([]);
    for (const [id, state] of [['1', 'merged'], ['2', 'running'], ['3', 'done']] as const) {
      store.ensureTask(id, 'a task', 'implement');
      store.updateTask(id, { state });
    }
    put(store, [tool('1', 1), tool('2', 2), tool('3', 3)]);
    store.seal('3');
    expect(store.sealable(['done', 'failed', 'merged'])).toEqual({ ok: true, value: ['1'] });
    store.close();
  });

  // A pane scrolled back through a long log, a page per step: every event once and in order, the live rows after the
  // tape joined to it, and the tape decompressed once for them all.
  it('pages back through a long tape and its live rows by seq, every event once, decompressing the tape once', () => {
    const store = seedStore([]);
    const progress = (seq: number): Stamped => ({ type: 'task.progress', taskId: '543', check: 'test', ok: true, ms: 52, runs: 1, seq, at: seq, repo: '/r' });
    const sealed = Array.from({ length: 26_468 }, (_, i) => (i % 3 === 2 ? progress(i + 1) : tool('543', i + 1)));
    put(store, sealed);
    store.seal('543');
    put(store, [tool('543', 26_469), progress(26_470), tool('543', 26_471)]);
    const before = zstd.decompressed;
    const pages: (readonly number[])[] = [];
    for (let page = seqs(store.events('543', 1000, ['worker.tool'])); page.length > 0 && pages.length < 50; page = seqs(store.events('543', 1000, ['worker.tool'], page[0]))) pages.unshift(page);
    const tools = [...sealed.filter((e) => e.type === 'worker.tool').map((e) => e.seq), 26_469, 26_471];
    expect(pages.flat()).toEqual(tools);
    expect(pages.length).toBe(Math.ceil(tools.length / 1000));
    expect(zstd.decompressed - before).toBe(1);
    store.close();
  });
});

describe('a tape made off the loop (scale step 1)', () => {
  it('is the tape a seal makes, and one written over a tape sealed again meanwhile moves nothing — its rows stay', () => {
    const [here, there] = [seedStore([]), seedStore([])];
    for (const store of [here, there]) put(store, [tool('9', 1), tool('9', 2), tool('9', 3)]);
    const read = here.sealRead('9');
    if (!read.ok || read.value === null) throw new Error('nothing to seal');
    const made = tapeOf([], read.value.moving);
    expect(here.sealWrite(read.value, made)).toEqual(there.seal('9'));
    expect(seqs(here.events('9', 10))).toEqual([1, 2, 3]);
    // A second read, then a seal by another hand before it is written: the late write moves nothing.
    put(here, [tool('9', 4)]);
    const late = here.sealRead('9');
    if (!late.ok || late.value === null) throw new Error('nothing to seal');
    put(here, [tool('9', 5)]);
    const sealed = here.seal('9');
    expect(here.sealWrite(late.value, tapeOf([], late.value.moving))).toEqual({ ok: true, value: null });
    expect(here.tapeOf('9')).toEqual(sealed);
    expect(seqs(here.events('9', 10))).toEqual([1, 2, 3, 4, 5]);
    here.close();
    there.close();
  });
});

describe('finished words packed', () => {
  const texts = (store: Store): readonly string[] => {
    const r = store.recent(['turn.delta', 'tool.called'], 100);
    return r.ok ? r.value.map((e) => (e.type === 'turn.delta' ? e.text : `[${e.type}]`)) : [];
  };
  const called = (seq: number): Stamped => ({ type: 'tool.called', turnId: 't1', callId: `k${String(seq)}`, name: 'board', input: {}, seq, at: seq, repo: '/r' });

  it('joins neighbours of one turn, never across a call, another turn or an ack', () => {
    const store = seedStore([]);
    put(store, [words('t1', 'Two ', 1), words('t1', 'things', 2), called(3), words('t1', ' and ', 4), words('t2', 'other', 5), words('t1', 'more', 6), words('t1', `${ACK}run #1`, 7), words('t1', 'end', 8)]);
    // A worker's stream between two pieces is not on the replayed stream, so it does not part them.
    put(store, [tool('4', 9), words('t1', '.', 10)]);
    const packed = store.packWords();
    expect(packed.ok && packed.value).toEqual({ packed: 2, more: false });
    expect(texts(store)).toEqual(['Two things', '[tool.called]', ' and ', 'other', 'more', `${ACK}run #1`, 'end.']);
    store.close();
  });

  it('picks up where it stopped: words still streaming join the row they began', () => {
    const store = seedStore([]);
    put(store, [words('t1', 'a', 1), words('t1', 'b', 2)]);
    store.packWords();
    put(store, [words('t1', 'c', 3), words('t1', 'd', 4)]);
    store.packWords();
    expect(texts(store)).toEqual(['abcd']);
    expect(store.lastSeq()).toBe(4);
    store.close();
  });

  it('packs a store bigger than one page, a page at a time', () => {
    const store = seedStore([]);
    const many = Array.from({ length: 12_000 }, (_, i) => words('t1', 'x', i + 1));
    put(store, many);
    let passes = 0;
    for (let more = true; more; passes += 1) {
      const r = store.packWords();
      more = r.ok && r.value.more;
    }
    expect(passes).toBeGreaterThan(1);
    expect(texts(store)).toEqual(['x'.repeat(12_000)]);
    store.close();
  });

  /** One repo's words as it reads them back; every repo's with none given, a bare folder's with `''`. */
  const own = (store: Store, repo?: string): readonly string[] => {
    const r = store.recent(['turn.delta'], 100, repo);
    return r.ok ? r.value.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])) : [];
  };
  const packedIn = (store: Store): unknown => {
    const r = store.packWords();
    return r.ok && r.value;
  };

  it('keeps each repo its own words when two answer at once: every chat numbers its turns from t1', () => {
    const store = seedStore([]);
    const piece = (repo: string, text: string, seq: number): Stamped => ({ ...words('t1', text, seq), repo });
    put(store, [piece('/a', 'A one. ', 1), piece('/b', 'B ', 2), piece('/b', 'whole ', 3)]);
    const first = packedIn(store);
    put(store, [piece('/b', 'answer.', 4), piece('/a', 'A two.', 5), piece('/b', ' B end.', 6), piece('/a', ' A three.', 7), piece('/a', ' A end.', 8)]);
    const second = packedIn(store);
    expect(own(store, '/a')).toEqual(['A one. ', 'A two.', ' A three. A end.']);
    expect(own(store, '/b')).toEqual(['B whole answer.', ' B end.']);
    expect(own(store).join('')).toBe('A one. B whole answer.A two. B end. A three. A end.');
    expect([first, second]).toEqual([{ packed: 1, more: false }, { packed: 2, more: false }]);
    store.close();
  });

  it('keeps a bare folder its own words: no stamp and an empty one are one place, and no repo\'s', () => {
    const store = seedStore([]);
    put(store, [{ type: 'turn.delta', turnId: 't1', text: 'bare ', seq: 1, at: 1 }, { ...words('t1', 'folder', 2), repo: '' }, { ...words('t1', 'A', 3), repo: '/a' }, { ...words('t1', ' again', 4), repo: '' }]);
    expect(packedIn(store)).toEqual({ packed: 1, more: false });
    expect(own(store, '')).toEqual(['bare folder', ' again']);
    expect(own(store, '/a')).toEqual(['A']);
    store.close();
  });
});

describe('the conversation read by words, by dates, by turn and from its oldest end', () => {
  const said = (turnId: string, input: string, seq: number): Stamped => ({ type: 'turn.started', turnId, kind: 'chat', input, seq, at: seq * 10, repo: '/r' });
  const read = (store: Store, limit: number, from: Parameters<Store['recent']>[3]): readonly number[] => seqs(store.recent(['turn.started', 'turn.delta'], limit, '/r', from));

  it('keeps every word given in any case as its characters, stops before until, keeps the turns named, and the oldest when asked', () => {
    const store = seedStore([]);
    put(store, [said('t1', 'Cut the NPM release', 1), words('t1', 'npm release cut', 2), said('t2', 'cap at 50%', 3), said('t3', 'cap at 500', 4), said('t1', 'npm again', 5), { ...words('t9', 'npm release elsewhere', 6), repo: '/s' }]);
    expect(read(store, 10, { words: ['npm', 'release'] })).toEqual([1, 2]);
    expect(read(store, 10, { words: ['50%'] })).toEqual([3]);
    expect(read(store, 10, { until: 30 })).toEqual([1, 2]);
    expect(read(store, 10, { turns: ['t1'] })).toEqual([1, 2, 5]);
    expect(read(store, 2, {})).toEqual([4, 5]);
    expect(read(store, 2, { before: 4 })).toEqual([2, 3]);
    expect(read(store, 2, { order: 'oldest' })).toEqual([1, 2]);
    expect(read(store, 2, { order: 'oldest', seq: 3 })).toEqual([3, 4]);
    store.close();
  });
});

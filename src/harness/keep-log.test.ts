// The transcript recorded and kept (2026-09-25): a finished task's stream sealed and a finished answer packed a turn
// of the loop after they end, an older store caught up at boot, and nothing touched once the daemon has closed it. A
// tape is made on the jobs thread (scale step 1), so a seal is waited for, not a turn.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBus, type EventBus, type PendingEvent, type Stamped } from '../core/events.js';
import { openDb } from '../memory/db.js';
import { seedStore } from '../memory/fixture.js';
import { openStore } from '../memory/store.js';
import { tempDir, until } from '../workers/fixture.js';
import { recordLog } from './keep-log.js';
import { ok } from '../core/result.js';
import { tapeOf } from '../memory/tape.js';
import * as jobs from './jobs.js';

type Event = Parameters<EventBus['emit']>[0];

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
const call = (taskId: string, id: string): Event => ({ type: 'worker.tool', taskId, workerId: 'w', name: 'Read', input: {}, parent: null, id });
const done = (taskId: string): Event => ({ type: 'task.done', taskId, summary: 's', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null });
/** How long a seal on the jobs thread is waited for: the thread's start and the tape's making, under a loaded suite. */
const SEALED_MS = 10_000;
const liveCalls = (store: ReturnType<typeof seedStore>): number => {
  const r = store.recent(['worker.tool'], 100);
  return r.ok ? r.value.length : -1;
};

describe('the transcript, recorded and kept', () => {
  it('drains active and queued seals and every packing page before one close, with no later writes', async () => {
    const store = seedStore([]);
    const bus = createBus();
    const started = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const release = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const make = vi.spyOn(jobs, 'tapeOff').mockImplementation(async (ask) => {
      const at = ask.taskId === '7' ? 0 : 1;
      started[at]?.resolve(undefined);
      await release[at]?.promise;
      return ok(tapeOf([], ask.moving));
    });
    const writes: string[] = [];
    let closed = false;
    const touched = (what: string): void => {
      expect(closed).toBe(false);
      writes.push(what);
    };
    let pages = 0;
    const close = vi.fn(() => { closed = true; store.close(); });
    const unsubscribe = vi.fn();
    const transcript = recordLog({
      ...store,
      appendEvent: (e) => { touched(e.type); return store.appendEvent(e); },
      sealRead: (id) => { touched(`read ${id}`); return store.sealRead(id); },
      sealWrite: (read, made) => { touched(`sealed ${read.taskId}`); return store.sealWrite(read, made); },
      packWords: () => {
        touched('pack');
        const r = store.packWords();
        pages += 1;
        return r.ok ? ok({ ...r.value, more: pages < 2 }) : r;
      },
      close,
    }, { subscribe: (hear) => { const off = bus.subscribe(hear); return () => { unsubscribe(); off(); }; } });
    try {
      bus.emit(call('7', 'a'));
      bus.emit(done('7'));
      bus.emit(call('8', 'b'));
      bus.emit(done('8'));
      for (const text of ['kept ', 'words']) bus.emit({ type: 'turn.delta', turnId: 'last', text });
      bus.emit({ type: 'turn.error', turnId: 'last', message: 'stopped' });
      await started[0]?.promise;
      const drain = transcript.drain();
      expect(transcript.drain()).toBe(drain);
      const drained = vi.fn();
      void drain.then(drained);
      const beforeLate = writes.length;
      bus.emit(done('late'));
      expect(writes).toHaveLength(beforeLate);
      release[0]?.resolve(undefined);
      await started[1]?.promise;
      expect(writes.filter((w) => w.startsWith('sealed'))).toEqual(['sealed 7']);
      expect(close).not.toHaveBeenCalled();
      expect(drained).not.toHaveBeenCalled();
      release[1]?.resolve(undefined);
      await drain;
      expect(make).toHaveBeenCalledTimes(2);
      expect(writes.filter((w) => w.startsWith('sealed'))).toEqual(['sealed 7', 'sealed 8']);
      expect(pages).toBe(2);
      expect(liveCalls(store)).toBe(0);
      expect(store.recent(['turn.delta'], 10)).toMatchObject({ value: [{ text: 'kept words' }] });
      transcript.close();
      transcript.close();
      const beforeClose = [...writes];
      bus.emit(call('late', 'after close'));
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(writes).toEqual(beforeClose);
      expect(close).toHaveBeenCalledTimes(1);
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
      for (const gate of release) gate.resolve(undefined);
      await transcript.drain();
      transcript.close();
      make.mockRestore();
    }
  });

  it('seals a task’s stream once it ends, and its log reads the same', async () => {
    const store = seedStore([]);
    const bus = createBus();
    recordLog(store, bus);
    bus.emit(call('7', 'a'));
    bus.emit(call('7', 'b'));
    expect(liveCalls(store)).toBe(2);
    bus.emit(done('7'));
    expect(await until(() => liveCalls(store) === 0, SEALED_MS)).toBe(true);
    const log = store.events('7', 10);
    expect(log.ok && log.value.map((e) => e.type)).toEqual(['worker.tool', 'worker.tool', 'task.done']);
    expect(store.tapeOf('7').ok && store.tapeOf('7')).toMatchObject({ value: { events: 2 } });
  });

  it('packs an answer once its turn ends', async () => {
    const store = seedStore([]);
    const bus = createBus();
    recordLog(store, bus);
    for (const text of ['Two ', 'things.']) bus.emit({ type: 'turn.delta', turnId: 't1', text });
    bus.emit({ type: 'turn.done', turnId: 't1', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 2 });
    await tick();
    const words = store.recent(['turn.delta'], 10);
    expect(words.ok && words.value.map((e) => (e.type === 'turn.delta' ? e.text : ''))).toEqual(['Two things.']);
  });

  // Task rows 81, 98: the front's status words and thought are gone with the turn they described — never a fact of
  // the transcript.
  it('keeps no status word or thought of the front: they were only for whoever watched the turn', async () => {
    const recorded = { store: seedStore([]), bus: createBus() };
    recordLog(recorded.store, recorded.bus);
    recorded.bus.emit({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board first.' });
    recorded.bus.emit({ type: 'turn.thinking', turnId: 't1', tokens: 150, ended: false });
    await tick();
    expect(recorded.store.recent(['turn.doing', 'turn.thinking'], 10)).toEqual({ ok: true, value: [] });
  });

  it('catches up at boot on a store an older Briefy left: finished work sealed, answers packed', async () => {
    const store = seedStore([]);
    store.ensureTask('3', 'a task', 'implement');
    store.updateTask('3', { state: 'merged' });
    const old: readonly Stamped[] = [
      { type: 'worker.tool', taskId: '3', workerId: 'w', name: 'Read', input: {}, parent: null, id: 'a', seq: 1, at: 1 },
      { type: 'turn.delta', turnId: 't1', text: 'a', seq: 2, at: 2 },
      { type: 'turn.delta', turnId: 't1', text: 'b', seq: 3, at: 3 },
    ];
    for (const e of old) store.appendEvent(e);
    recordLog(store, createBus(store.lastSeq()));
    expect(await until(() => liveCalls(store) === 0, SEALED_MS)).toBe(true);
    expect(store.recent(['turn.delta'], 10).ok && store.recent(['turn.delta'], 10)).toMatchObject({ value: [{ text: 'ab' }] });
  });

  it.each(['listener', 'emitter'] as const)('writes nothing and keeps nothing once closed with %s persistence', async (mode) => {
    const path = join(await tempDir(), 'store.sqlite');
    const lost: string[] = [];
    const opened = openStore(path, (line) => { lost.push(line); });
    if (!opened.ok) throw opened.error;
    const store = opened.value;
    const touched: string[] = [];
    const watched = { ...store, appendEvent: (e: Stamped) => (touched.push(e.type), store.appendEvent(e)), sealRead: (id: string) => (touched.push(`seal ${id}`), store.sealRead(id)) };
    const next = (event: PendingEvent): number | null => store.nextSeq(event);
    const bus = createBus(mode === 'emitter' ? next : 0);
    const delivered: Stamped[] = [];
    bus.subscribe((e) => delivered.push(e));
    const transcript = recordLog(watched, bus, { persisted: mode === 'emitter' });
    bus.emit(done('7'));
    const db = openDb(path);
    const rows = (): number => Number(db.prepare('SELECT COUNT(*) AS rows FROM events').get()?.['rows']);
    expect(rows()).toBe(1);
    transcript.close();
    if (mode === 'listener') bus.emit(call('7', 'late'));
    else expect(bus.emit(call('7', 'late'))).toBeNull();
    await tick();
    // The done was written before the close; the seal it asked for and the late call were not.
    expect(touched).toEqual(mode === 'listener' ? ['task.done'] : []);
    expect(rows()).toBe(1);
    expect(lost).toEqual([]);
    expect(delivered.map((e) => e.type)).toEqual(mode === 'listener' ? ['task.done', 'worker.tool'] : ['task.done']);
    db.close();
  });
});

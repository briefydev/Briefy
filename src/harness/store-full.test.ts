// A store that cannot write (a full disk): the warning reaches every client of every repo without the store, is said once
// while it lasts and once when it is over, and nothing that could not be written is said. A paid call that cannot be recorded is `invocation-stream.test.ts`'s. The full disk is a
// database whose writes are refused at their commit, where SQLite's log meets it.
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { attempt, err } from '../core/result.js';
import { NO_AUTH } from '../evals/scripted.js';
import { tempDir } from '../workers/fixture.js';
import { bootShared, type Shared } from './boot.js';
import { forThisClient } from './serve.js';

const disk = vi.hoisted(() => ({ full: false }));
vi.mock('../memory/db.js', async (load) => {
  const real = await load<typeof import('../memory/db.js')>();
  const refuse = (): void => {
    if (disk.full) throw new Error('database or disk is full');
  };
  return {
    ...real,
    openDb: (path: string): ReturnType<typeof real.openDb> => {
      const db = real.openDb(path);
      return {
        ...db,
        exec: (sql) => {
          if (/^(?:COMMIT|RELEASE)/u.test(sql)) refuse();
          db.exec(sql);
        },
      };
    },
  };
});

const FULL = 'database or disk is full';
const quiet = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
afterEach(() => { disk.full = false; quiet.mockClear(); });

type Room = { readonly shared: Shared; readonly db: string; readonly heard: Stamped[]; readonly degraded: () => readonly Extract<Stamped, { type: 'store.degraded' }>[] };
const opened = async (): Promise<Room> => {
  const db = join(await tempDir(), 'store.sqlite');
  const booted = await bootShared({ cwd: await tempDir(), db, auth: NO_AUTH, workers: 'none', preferred: null });
  if (!booted.ok) throw new Error(booted.error);
  const heard: Stamped[] = [];
  booted.value.bus.subscribe((event) => { heard.push(event); });
  return { shared: booted.value, db, heard, degraded: () => heard.filter((e) => e.type === 'store.degraded') };
};
/** What is said when the writes are back is said on the turn after the write that landed. */
const turn = (): Promise<void> => new Promise((done) => { setImmediate(done); });

describe('a store that cannot write', () => {
  it('says so once to every repo while it lasts, and once when a write lands again', async () => {
    const { shared, db, heard, degraded } = await opened();
    const first = shared.bus.emit({ type: 'chat.cleared' });
    disk.full = true;
    // Nothing that was not written is said: each emit still refuses, and no listener hears it.
    for (const repo of ['/a', '/b', '/a']) expect(() => shared.bus.forRepo(repo).emit({ type: 'task.dismissed', taskId: '7' })).toThrow(FULL);
    expect(heard.map((e) => e.type)).toEqual(['chat.cleared', 'store.degraded']);
    const [warning] = degraded();
    if (warning === undefined) throw new Error('no warning reached the bus');
    expect(warning.detail).toContain(db);
    expect(warning.detail).toContain(FULL);
    // After what a client's tail holds, and before the next event the store numbers.
    expect(warning.seq).toBeGreaterThan(first?.seq ?? Number.NaN);
    expect(Number.isInteger(warning.seq)).toBe(false);
    for (const repo of ['/a', '/b']) expect(forThisClient({ repo }, warning)).toBe(true);
    expect(shared.store.recent(['store.degraded'], 10)).toEqual({ ok: true, value: [] });

    disk.full = false;
    // A call that wrote nothing, and a write that was rolled back, are no proof the disk has room.
    expect(shared.store.spendReservations().ok).toBe(true);
    const spend = { id: 1, taskId: '7', workerId: 'w', dispatchId: 'd', requestHash: 'h', at: 1, tokens: 1, endedAt: null, producer: null, proof: 'ledger' as const, unknown: false };
    expect(shared.store.settleSpend(spend)).toEqual({ ok: true, value: 0 });
    expect(shared.store.transaction(() => { shared.store.nextSeq(); return err(new Error('rolled back')); }).ok).toBe(false);
    await turn();
    expect(degraded()).toHaveLength(1);

    const after = shared.bus.emit({ type: 'chat.cleared' });
    await turn();
    expect(heard.slice(-2)).toMatchObject([{ type: 'chat.cleared', seq: after?.seq }, { type: 'store.degraded', over: true, seq: (after?.seq ?? 0) + 1 }]);
    expect(degraded()).toHaveLength(2);

    // A second outage is said afresh.
    disk.full = true;
    expect(() => shared.bus.emit({ type: 'chat.cleared' })).toThrow(FULL);
    expect(degraded().map((e) => e.over)).toEqual([undefined, true, undefined]);
    // And a shutdown with the disk still full ends.
    await shared.close();
  });

  it('does not call a failure over on the strength of its own warning', async () => {
    const { shared, heard, degraded } = await opened();
    // One write refused and the next taken: the warning itself is written, and is still heard first.
    disk.full = true;
    quiet.mockImplementationOnce(() => { disk.full = false; return true; });
    expect(() => shared.bus.emit({ type: 'chat.cleared' })).toThrow(FULL);
    await turn();
    expect(degraded().map((e) => e.over)).toEqual([undefined]);
    shared.bus.emit({ type: 'chat.cleared' });
    await turn();
    expect(heard.map((e) => e.type)).toEqual(['store.degraded', 'chat.cleared', 'store.degraded']);
    expect(degraded().map((e) => e.over)).toEqual([undefined, true]);
    await shared.close();
  });

  it('answers a refused write that nobody branches on, and never throws it', async () => {
    const { shared, degraded } = await opened();
    disk.full = true;
    const usage = { taskId: null, workerId: 'front', role: '', path: 'front', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
    expect(shared.store.addUsage(usage)).toMatchObject({ ok: false, error: { message: FULL } });
    expect(degraded()).toHaveLength(1);
    await shared.close();
  });

  it('goes on saying each row that was written, from before the first event the store would number', async () => {
    const { shared, heard } = await opened();
    const rows = (): readonly string[] => heard.filter((e) => e.type === 'task.row').map((e) => e.taskId);
    expect(shared.store.addTask('one', 'implement').ok).toBe(true);
    disk.full = true;
    await turn();
    expect(rows()).toEqual(['1']);
    disk.full = false;
    expect(shared.store.addTask('two', 'implement').ok).toBe(true);
    await turn();
    expect(rows()).toEqual(['1', '2']);
    await shared.close();
  });

  it('says a refusal inside a transaction after it unwinds, so the warning is not taken back with it', async () => {
    const { shared, degraded } = await opened();
    const outer = shared.store.transaction(() => {
      disk.full = true;
      const inner = attempt(() => shared.bus.emit({ type: 'chat.cleared' }));
      disk.full = false;
      return inner;
    });
    expect(outer).toMatchObject({ ok: false, error: { message: FULL } });
    expect(degraded()).toEqual([]);
    await turn();
    expect(degraded()).toHaveLength(1);
    expect(shared.store.recent(['store.degraded'], 10)).toEqual({ ok: true, value: degraded() });
    await shared.close();
  });
});

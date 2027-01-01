// How long Briefy's store keeps a kept file (`kept-retention.ts`): a real store of records and a store folder of the
// test's own, each task's end and each folder's time handed in — the store stamps a row with the clock it writes at —
// and what is left read back off the disk. A pass reused after its folder went runs its check again and keeps the file
// anew: the verifier's own test of that is in `kept.test.ts`. A keep and a removal of the same folder meet only under
// its lock (`kept.ts keptLock`): the tests that put one inside the other hold the removal at its `rm`, and hear who asks
// for the lock, so no order rests on time.
import { lstat, mkdir, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBus, type KeptFile } from '../core/events.js';
import { madeAsk, madeHeld, madeIn, madeLine, madeLines, type Made, type MadeHeld } from '../core/made.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { REPLAYED_EVENTS } from '../core/rpc.js';
import type { TaskRow } from '../memory/store.js';
import { tempDir } from '../workers/fixture.js';
import { fakeDone } from './completion-fixture.js';
import { freshStore, tasksSeenAs } from './fixture.js';
import { keepTrimming, trimKept } from './kept-retention.js';
import { keeping, stillKept } from './kept.js';
import { madeOf } from '../memory/made-of.js';
import { keptBy, keptInStore } from './task-fixture.js';
import type { Check } from './verify.js';

/** Who asks for a lock, heard as each one asks: the real lock all the same. */
const asking = vi.hoisted(() => ({ heard: new Set<(key: string) => void>() }));
vi.mock(import('../core/serialize.js'), async (original) => {
  const real = await original();
  return { ...real, oneAtATime: <T>(key: string, work: () => Promise<T>): Promise<T> => { for (const hear of asking.heard) hear(key); return real.oneAtATime(key, work); } };
});
// Every call is the real one: a test can hold the sweep's removal at its `rm`, or have a folder go as its time is set.
vi.mock(import('node:fs/promises'), async (original) => {
  const fs = await original();
  return { ...fs, rm: vi.fn(fs.rm), utimes: vi.fn(fs.utimes) };
});

const DAY_MS = 86_400_000;
/** When the tests' tasks ended and their folders were written: 1 November 2026. */
const T = Date.UTC(2026, 10, 1);
const day = (n: number): number => T + n * DAY_MS;
/** Long past every month a test could mean. */
const FAR = day(10_000);
const NONE = ok({ folders: 0, bytes: 0 });
/** A store folder of the right shape, read back as its fingerprint. */
const FOLDER = /^[\da-f]{2}\/([\da-f]{64})$/u;
/** What every reading of a record says once the store let its copy go. */
const GONE = 'Briefy’s copy is gone from its store';
/** Words that would promise a copy is there: the store's place, or that Briefy keeps it. */
const PROMISE = /still keeps it|Briefy’s copy:|Briefy’s copy →|artifacts\/|kept by Briefy|only in Briefy’s store/u;

const must = (r: Result<unknown, Error>): void => {
  if (!r.ok) throw r.error;
};
type Ends = Partial<Pick<TaskRow, 'updatedAt' | 'mergedAt'>>;

/** A store of records with a bus that keeps what it says there, an empty store of kept files, and the tasks as a sweep
 *  reads them — the list, and each one again: each ended when the test says. */
const world = async () => {
  const store = freshStore(), bus = createBus((e) => store.nextSeq(e)), root = await tempDir(), ends = new Map<string, Ends>();
  const ended = (row: TaskRow): TaskRow => ({ ...row, ...ends.get(row.id) });
  const book = {
    ...tasksSeenAs(store, ended),
    task: (id: string) => { const row = store.task(id); return row.ok && row.value !== null ? ok(ended(row.value)) : row; },
  };
  const task = (): string => { const id = store.addTask('render the film', 'run'); if (!id.ok) throw id.error; return id.value; };
  const left = async (): Promise<readonly string[]> => (await readdir(root, { recursive: true })).flatMap((path) => FOLDER.exec(path)?.[1] ?? []).sort();
  return { store, bus, root, ends, book, task, left };
};
type World = Awaited<ReturnType<typeof world>>;

/** One sweep at `now`, and the store's folders left after it. */
const at = async (w: World, now: number): Promise<readonly unknown[]> => [await trimKept({ book: w.book, bus: w.bus, root: w.root, now }), await w.left()];

/** A file a check kept, in the store: bytes of its own under its fingerprint. */
const kept = (w: World, name: string): Promise<KeptFile> => keptInStore(w.root, `out/${name}.mp4`, `the ${name} film`);
/** The same, its folder written at T. */
const written = async (w: World, name: string): Promise<KeptFile> => {
  const file = await kept(w, name);
  await utimes(join(w.root, dirname(file.at ?? '')), new Date(T), new Date(T));
  return file;
};
/** A running task's check keeps `name`'s very bytes again, in a checkout of its own: its verdict is not written yet. */
const keptAgain = async (w: World, name: string): Promise<Check> => {
  const cwd = await tempDir(), path = `out/${name}.mp4`;
  await made(join(cwd, path), `the ${name} film`);
  return keeping(cwd, { name: 'render', keeps: [path] }, { name: 'render', ok: true, evidence: 'rendered' }, { store: w.root });
};

/** Task `id`'s verdict: its render check kept `files`. */
const verified = (w: World, id: string, files: readonly KeptFile[]): void => {
  w.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [{ name: 'render', ok: true, evidence: 'rendered', rule: '', kept: [...files] }] });
};
type Save = { readonly file: KeptFile; readonly as: 'draft' | 'final'; readonly saved: string | null; readonly already?: true };
/** One save of `id`'s files into the person's folder, as its record says it: where each went, or null where not. */
const saved = (w: World, id: string, files: readonly Save[]): void => {
  w.bus.emit({ type: 'task.saved', taskId: id, folder: 'Film', head: '', passed: true, files: files.map(({ file, ...said }) => ({ ...file, why: said.saved === null ? 'Exports is a link' : '', ...said })) });
};
/** Task `id` done, as a completion is: its record, and a draft of what its render kept saved at once into the person's
 *  folder (`kept-saved.ts saveDraft`; a room's /done writes no verdict) — ended at `end` where one is said. */
const done = (w: World, id: string, files: readonly KeptFile[], end?: number): void => {
  must(fakeDone(w.store, id, { verification: keptBy(files) }));
  saved(w, id, files.map((file) => ({ file, as: 'draft', saved: `Exports/Drafts/${basename(file.path)}` })));
  if (end !== undefined) w.ends.set(id, { updatedAt: end });
};
/** Task `id` done as a completion is, but no draft of what its render kept reached the person's folder — `Exports` is a
 *  link, and its record says so: Briefy's copy is the only one there is. */
const refused = (w: World, id: string, files: readonly KeptFile[]): void => {
  must(fakeDone(w.store, id, { verification: keptBy(files) }));
  saved(w, id, files.map((file) => ({ file, as: 'draft', saved: null })));
};
/** Task `id` moved to `state`, and ended (where that ends it) when `ends` says. */
const moved = (w: World, id: string, state: string, ends: Ends = {}): void => {
  must(w.store.updateTask(id, { state }));
  w.ends.set(id, ends);
};

/** A file of `bytes` at `path` — four of them unless said — and the folders on the way to it. */
const made = async (path: string, bytes = 'kept'): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, bytes);
};

/** Every word a task's record is said in: its one line, its report's lines and its take's question. */
const wordsOf = (record: Made): readonly string[] => [madeLine(record), ...madeLines(record), madeAsk(record) ?? ''];

describe('Briefy’s store keeps a kept file while a task needs it, then thirty days', () => {
  // The word goes first: written after the whole sweep, a stop mid-sweep lost it for every folder already gone, and the
  // records named a place in the store for good (the read of the fix round).
  it('writes what goes on its task before the folder goes, and keeps a folder whose word the store cannot keep', async () => {
    const w = await world(), id = w.task(), film = await written(w, 'reel');
    done(w, id, [film], T);
    const closed = createBus((e) => { if (e.type === 'task.unkept') throw new Error('the store is closed'); return w.store.nextSeq(e); });
    expect([await trimKept({ book: w.book, bus: closed, root: w.root, now: day(31) }), await w.left()]).toEqual([NONE, [film.sha256]]);
    expect(await at(w, day(31))).toEqual([ok({ folders: 1, bytes: film.bytes }), []]);
    expect(madeLines(madeOf(w.store, id))).toContain(GONE);
  });

  it('keeps a file while any task that names it is unfinished, by its verdict or by its save alone', async () => {
    const w = await world(), [reel, deck] = [await kept(w, 'reel'), await kept(w, 'deck')];
    const [running, reopened, finished] = [w.task(), w.task(), w.task()];
    verified(w, running, [reel]);
    done(w, reopened, [deck]);
    moved(w, reopened, 'queued');
    done(w, finished, [reel], T);
    expect(await at(w, FAR)).toEqual([NONE, [reel.sha256, deck.sha256].sort()]);
  });

  it('removes a folder thirty days after the last of the tasks that name it ended, and not a day before', async () => {
    const w = await world(), reel = await written(w, 'reel'), [failed, finished] = [w.task(), w.task()];
    verified(w, failed, [reel]);
    moved(w, failed, 'failed', { updatedAt: day(5) });
    done(w, finished, [reel], T);
    expect(await at(w, day(34))).toEqual([NONE, [reel.sha256]]);
    expect(await at(w, day(35))).toEqual([ok({ folders: 1, bytes: reel.bytes }), []]);
  });

  it('keeps a taken task’s file while its record shows no copy in your folder, and lets it go thirty days after the merge once one is there', async () => {
    const w = await world(), [reel, deck] = [await written(w, 'reel'), await written(w, 'deck')], taken = w.task(), both = [reel.sha256, deck.sha256].sort();
    // Finished before drafts were saved, so its verdict is all its record holds; renamed two days after its merge, which
    // is when it ended.
    verified(w, taken, [reel, deck]);
    moved(w, taken, 'merged', { mergedAt: T, updatedAt: day(2) });
    w.bus.emit({ type: 'task.merged', taskId: taken, branch: 'feat/film', files: [], auto: false });
    const unrecorded = await at(w, FAR);
    saved(w, taken, [{ file: reel, as: 'final', saved: null }, { file: deck, as: 'final', saved: null }]);
    const unsaved = await at(w, FAR);
    saved(w, taken, [{ file: reel, as: 'final', saved: 'Exports/Final/Film_reel_v01.mp4' }, { file: deck, as: 'final', saved: 'Exports/Final/Film_deck_v01.mp4', already: true }]);
    expect([unrecorded, unsaved, await at(w, day(29))]).toEqual([[NONE, both], [NONE, both], [NONE, both]]);
    expect(await at(w, day(30))).toEqual([ok({ folders: 2, bytes: reel.bytes + deck.bytes }), []]);
  });

  it('keeps a file a done task’s record shows no copy of in your folder, a month after it was done and more', async () => {
    const w = await world(), [reel, deck] = [await written(w, 'reel'), await written(w, 'deck')], [waiting, drafted] = [w.task(), w.task()];
    // Done and waiting for its take, its draft refused: the take copies its final from Briefy's copy, the only one.
    refused(w, waiting, [reel]);
    w.ends.set(waiting, { updatedAt: T });
    // Its draft saved, the other goes a month on: a take then copies its final from that draft.
    done(w, drafted, [deck], T);
    expect(await at(w, FAR)).toEqual([ok({ folders: 1, bytes: deck.bytes }), [reel.sha256]]);
  });

  it('keeps a file of a task its goal’s landing took, with no take of its own, while its record shows no copy in your folder', async () => {
    const w = await world(), reel = await written(w, 'reel'), carried = w.task();
    refused(w, carried, [reel]);
    // A goal's landing moves its tasks to merged and writes no `task.merged` of theirs (`goal-tasks.ts markCarried`).
    moved(w, carried, 'merged', { mergedAt: T });
    expect(await at(w, FAR)).toEqual([NONE, [reel.sha256]]);
  });

  it('removes a folder no task names thirty days after it was written, whatever a check’s receipt says of it', async () => {
    const w = await world(), probe = await written(w, 'probe');
    // The merge gate's throwaway run kept it, and that run's receipt names it: a cache that stands a week at most.
    must(w.store.keepReceipt({ key: 'gate-run', repo: w.root, tree: 'b'.repeat(40), head: 'a'.repeat(40), name: 'render', at: T, body: JSON.stringify({ name: 'render', ok: true, evidence: 'rendered', kept: [probe] }) }));
    expect(await at(w, day(29))).toEqual([NONE, [probe.sha256]]);
    expect(await at(w, day(30))).toEqual([ok({ folders: 1, bytes: probe.bytes }), []]);
  });

  it('leaves a folder whose bytes a task kept again inside the month, though every task its records name ended a month ago', async () => {
    const w = await world(), [again, other] = [await written(w, 'reel'), await written(w, 'deck')], cwd = await tempDir();
    done(w, w.task(), [again, other], T);
    // A running task's check keeps the reel's very bytes again; its verdict is not written yet.
    await made(join(cwd, again.path), 'the reel film');
    const rekept = await keeping(cwd, { name: 'render', keeps: [again.path] }, { name: 'render', ok: true, evidence: 'rendered' }, { store: w.root });
    expect([rekept.kept?.map((file) => file.sha256), await at(w, day(30))]).toEqual([[again.sha256], [ok({ folders: 1, bytes: other.bytes }), [again.sha256]]]);
  });

  it('keeps anew the bytes a check keeps again while their folder goes, and never loses them with it', async () => {
    const w = await world(), reel = await written(w, 'reel'), held: { again?: Promise<Check> } = {};
    done(w, w.task(), [reel], T);
    // The sweep holds the reel's folder, its time read again, and is about to remove it as a running task's check keeps
    // the very bytes: the removal goes on once that check asks for the folder, or is done.
    vi.mocked(rm).mockImplementationOnce(async (path, how) => {
      const asked = new Promise<void>((resolve) => { asking.heard.add((key) => { if (key.endsWith(reel.sha256)) resolve(); }); });
      held.again = keptAgain(w, 'reel');
      await Promise.race([asked, held.again]);
      await rm(path, how);
    });
    const swept = await trimKept({ book: w.book, bus: w.bus, root: w.root, now: day(30) }), rekept = await held.again;
    asking.heard.clear();
    expect([swept, rekept?.kept?.map((file) => file.at), await stillKept(rekept?.kept ?? [], w.root), await w.left()]).toEqual([ok({ folders: 1, bytes: reel.bytes }), [reel.at], true, [reel.sha256]]);
  });

  it('moves bytes kept again into place anew where their folder goes between the look and the new time', async () => {
    const w = await world(), reel = await written(w, 'reel');
    vi.mocked(utimes).mockImplementationOnce(async (path) => {
      await rm(path, { recursive: true });
      throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
    });
    const again = await keptAgain(w, 'reel');
    expect([again.kept?.map((file) => file.at), await stillKept(again.kept ?? [], w.root)]).toEqual([[reel.at], true]);
  });

  it('leaves a folder whose task was taken up again while the sweep read the records', async () => {
    const w = await world(), reel = await written(w, 'reel'), id = w.task();
    done(w, id, [reel], T);
    // Resumed just after the sweep read the tasks, before it removed anything: it needs its file again.
    const book = { ...w.book, tasks: () => { const read = w.book.tasks(); must(w.store.updateTask(id, { state: 'queued' })); return read; } };
    expect([await trimKept({ book, bus: w.bus, root: w.root, now: day(30) }), await w.left()]).toEqual([NONE, [reel.sha256]]);
  });

  it('writes what went on each task whose record names it, so every reading of the record says Briefy’s copy is gone', async () => {
    const w = await world(), [reel, deck, probe] = [await written(w, 'reel'), await written(w, 'deck'), await written(w, 'probe')];
    const [film, other, failed] = [w.task(), w.task(), w.task()], ids = [film, other, failed];
    must(w.store.updateTask(film, { repo: '/work/film' }));
    done(w, film, [reel, deck], T);
    done(w, other, [deck], T);
    // Failed with its draft refused: Briefy's copy was its only one, and it goes a month on all the same.
    verified(w, failed, [probe]);
    saved(w, failed, [{ file: probe, as: 'draft', saved: null }]);
    moved(w, failed, 'failed', { updatedAt: T });
    expect(await at(w, day(30))).toEqual([ok({ folders: 3, bytes: reel.bytes + deck.bytes + probe.bytes }), []]);
    // A word for each folder on each task that names it, written before the folder went: the fingerprints alone, on the
    // task's own repo's stream — what a client there reads on attach.
    const told = w.store.recent(['task.unkept'], 10), mine = w.store.recent(REPLAYED_EVENTS, 100, '/work/film');
    const byTask = (told.ok ? told.value : []).reduce<Record<string, readonly string[]>>((all, e) => (e.type === 'task.unkept' ? { ...all, [`${e.taskId} ${e.repo ?? ''}`]: [...(all[`${e.taskId} ${e.repo ?? ''}`] ?? []), ...e.fingerprints].sort() } : all), {});
    expect([byTask, mine.ok ? mine.value.filter((e) => e.type === 'task.unkept').map((e) => e.repo) : []])
      .toEqual([{ [`${film} /work/film`]: [reel.sha256, deck.sha256].sort(), [`${other} `]: [deck.sha256], [`${failed} `]: [probe.sha256] }, ['/work/film', '/work/film']]);
    const replay = w.store.recent(REPLAYED_EVENTS, 100), held = (replay.ok ? replay.value : []).reduce<MadeHeld | undefined>((had, e) => madeHeld(had, e), undefined);
    const daemon = ids.map((id) => wordsOf(madeOf(w.store, id))), client = ids.map((id) => wordsOf(madeIn(held, id)));
    expect([client, daemon.map((words) => words.filter((line) => PROMISE.test(line))), daemon.map((words) => words.filter((line) => line.includes(GONE)).length)]).toEqual([daemon, [[], [], []], [3, 2, 3]]);
    // The same bytes kept again for the task: Briefy's copy is back where it was.
    await kept(w, 'reel');
    verified(w, film, [reel]);
    expect(madeLines(madeOf(w.store, film))).toContain(`Briefy’s copy → artifacts/${reel.at ?? ''}`);
  });

  it('never touches a link, a file or a folder of another shape, nor anything a link points to', async () => {
    const w = await world(), away = await tempDir(), secrets = [join(away, 'one', 'secret.txt'), join(away, 'fan', '2'.repeat(64), 'secret.txt')];
    await made(join(w.root, '00', '0'.repeat(64), 'final.mp4'));
    for (const secret of secrets) await made(secret);
    await mkdir(join(w.root, '11'));
    await symlink(join(away, 'one'), join(w.root, '11', '1'.repeat(64)));
    await symlink(join(away, 'fan'), join(w.root, '22'));
    // A file where a folder would be, a fingerprint under another fan, capitals, one letter short, a keeping's room.
    const odd = [`33/${'3'.repeat(64)}`, `44/${'5'.repeat(64)}/final.mp4`, `AA/${'A'.repeat(64)}/final.mp4`, `66/${'6'.repeat(63)}/final.mp4`, 'parts/room/final.mp4'];
    for (const path of odd) await made(join(w.root, path));
    expect(await trimKept({ book: w.book, bus: w.bus, root: w.root, now: FAR })).toEqual(ok({ folders: 1, bytes: 4 }));
    const there = await Promise.all([`11/${'1'.repeat(64)}`, '22', ...odd].map(async (path) => (await tryCatch(() => lstat(join(w.root, path)))).ok));
    expect([there.every(Boolean), there.length, await Promise.all(secrets.map((secret) => readFile(secret, 'utf8')))]).toEqual([true, 7, ['kept', 'kept']]);
  });

  it('removes nothing at all where the tasks or a task’s record cannot be read', async () => {
    const w = await world(), [named, unnamed] = [await kept(w, 'reel'), await kept(w, 'probe')], finished = w.task();
    done(w, finished, [named], T);
    const locked = (): Result<never, Error> => err(new Error('database is locked'));
    const swept = await Promise.all([{ ...w.book, tasks: locked }, { ...w.book, events: locked }].map((book) => trimKept({ book, bus: w.bus, root: w.root, now: FAR })));
    expect([swept.map((one) => one.ok), await w.left()]).toEqual([[false, false], [named.sha256, unnamed.sha256].sort()]);
  });

  it('sweeps once as the daemon starts, and says one line in its log for a sweep that removed anything', async () => {
    const w = await world();
    await written(w, 'probe');
    const said = await new Promise<string>((resolve) => {
      const stop = keepTrimming({ book: w.book, bus: w.bus, root: w.root, clock: () => day(30), log: (line) => { stop(); resolve(line); } });
    });
    expect([said, await w.left()]).toEqual(['kept files: removed 1 folder (1 KB) from Briefy’s store, none needed for 30 days', []]);
  });

  it('says once in its log why a sweep removed nothing, and again when the reason changes', async () => {
    const w = await world(), why = ['database is locked', 'database is locked', 'disk I/O error'], said: string[] = [];
    const probe = await written(w, 'probe');
    await new Promise<void>((resolve) => {
      const tasks = (): Result<never, Error> => {
        const next = why.shift();
        if (next === undefined) { stop(); resolve(); }
        return err(new Error(next ?? 'disk I/O error'));
      };
      const stop = keepTrimming({ book: { ...w.book, tasks }, bus: w.bus, root: w.root, clock: () => day(30), everyMs: 1, log: (line) => { said.push(line); } });
    });
    const head = 'kept files: removed nothing from Briefy’s store, as the tasks could not be read:';
    expect([said, await w.left()]).toEqual([[`${head} database is locked`, `${head} disk I/O error`], [probe.sha256]]);
  });
});

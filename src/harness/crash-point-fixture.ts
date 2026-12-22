// Enumerated crash points (S3). The seeded restart tests crash by letting one spied store write land and then throwing
// (`restart.test.ts crashMergeRun`); this is the same injection over every store call, at a chosen durable write.
// A durable write is a top-level store call after which the file's `data_version` moved, read on a second connection:
// a commit, never a statement inside an open transaction and never a read.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBus, type EventBus, type Stamped } from '../core/events.js';
import { err, type Result } from '../core/result.js';
import { openDb } from '../memory/db.js';
import type { Store } from '../memory/store.js';
import { freshStore } from './fixture.js';
import { board, bareOrigin, git, readyTask, type Ready } from './task-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { fakeDone } from './completion-fixture.js';
import { publicationService } from './pr-publication-fixture.js';
import type { Gh } from './gh.js';
import { afterRestart } from './restart.js';
import { reconcileReservations } from './spend-reservations.js';
import { countsOf, preservedAfterBoot, snapshot } from './restart-proof-fixture.js';

/** What every call of a crashed process meets: nothing it asks for happens any more. */
const CRASHED = 'injected crash: the process is gone';

type CrashPoint = {
  /** The handle every caller of the crashed run is given. */
  readonly store: Store;
  readonly writes: () => number;
  readonly crashed: () => boolean;
  /** The dead process's handle let go, as the kernel lets it go; nothing is flushed that had not committed. */
  readonly close: () => void;
};

/** `crashAfter(n)` is asked after the n-th durable write; true crashes right there, with that write committed. From
 *  then on every store call throws and `onCrash` has told the remote, so nothing a caught error would go on to do lands. */
const crashAt = (store: Store, path: string, o: { readonly crashAfter: (n: number) => boolean; readonly onCrash?: () => void }): CrashPoint => {
  const observer = openDb(path);
  const version = (): number => Number(observer.prepare('PRAGMA data_version').get()?.['data_version']);
  let seen = version(), writes = 0, depth = 0, crashed = false;
  const settle = (): void => {
    depth -= 1;
    if (depth !== 0 || crashed) return;
    const now = version();
    if (now === seen) return;
    seen = now;
    writes += 1;
    if (!o.crashAfter(writes)) return;
    crashed = true;
    o.onCrash?.();
    throw new Error(`${CRASHED} (right after durable write ${String(writes)})`);
  };
  const proxy = new Proxy(store, {
    get: (target, key) => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        if (crashed) throw new Error(CRASHED);
        depth += 1;
        let out: unknown;
        try { out = Reflect.apply(value, target, args); } catch (cause) { settle(); throw cause; }
        settle();
        return out;
      };
    },
  });
  return { store: proxy, writes: () => writes, crashed: () => crashed, close: () => { observer.close(); store.close(); } };
};

/** A bare origin that logs every ref update it accepts (`post-receive`), and refuses all pushes once `refuse` is called:
 *  a crashed pusher reaches nothing. `received` are the `<old> <new> <ref>` lines, one per ref update. */
const countedOrigin = (bare: string): { readonly received: (ref?: string) => readonly string[]; readonly refuse: () => void; readonly accept: () => void } => {
  const log = join(bare, 'received.log'), gone = join(bare, 'pusher-gone');
  writeFileSync(join(bare, 'hooks', 'pre-receive'), `#!/bin/sh\ncat > /dev/null\n[ -e '${gone}' ] && exit 1\nexit 0\n`, { mode: 0o755 });
  writeFileSync(join(bare, 'hooks', 'post-receive'), `#!/bin/sh\ncat >> '${log}'\n`, { mode: 0o755 });
  const lines = (): readonly string[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((line) => line !== '') : []);
  return {
    received: (ref) => lines().filter((line) => ref === undefined || line.endsWith(` ${ref}`)),
    refuse: () => { writeFileSync(gone, ''); },
    accept: () => { rmSync(gone, { force: true }); },
  };
};

/** A `gh` that answers nothing once its process has crashed. */
const gone = (gh: Gh, crashed: () => boolean): Gh => (cwd, args, how) => (crashed() ? Promise.resolve(err(CRASHED)) : gh(cwd, args, how));

type Row = NonNullable<ReturnType<typeof board>>;
/** The ready task filed again in a store on disk at `path`, settled by `done` from its row: what a restart reopens. */
const onDisk = (r: Ready, path: string, done: (store: Store, row: Row) => Result<void, Error>): { readonly store: Store; readonly row: Row } => {
  const row = board(r.store, r.id);
  if (row === undefined) throw new Error(`no task #${r.id}`);
  const store = freshStore(path);
  const filed = store.ensureTask(r.id, row.brief, row.mode);
  if (!filed.ok) throw filed.error;
  const settled = done(store, row);
  if (!settled.ok) throw settled.error;
  r.store.close();
  return { store, row };
};

/** One world a crash point runs in: its store file, the handle opened on it, its repo, and how its remote learns the
 *  pusher is gone — and answers again for the daemon booted after it. */
export type World = { readonly path: string; readonly store: Store; readonly repo: string; readonly refuse: () => void; readonly revive: () => void };

/** The daemon booted again over the crashed file: its remote reachable, a new handle, and the restart's repair, with
 *  every recorded state checked against the file as the crash left it (`restart-proof-fixture.ts preservedAfterBoot`). */
export const rebooted = (w: World): { readonly store: Store; readonly bus: EventBus; readonly seen: readonly Stamped[] } => {
  w.revive();
  const before = snapshot(w.path), store = freshStore(w.path), bus = createBus(), seen: Stamped[] = [];
  bus.subscribe((e) => { seen.push(e); });
  reconcileReservations(store);
  afterRestart(store, bus, w.repo, undefined);
  const counts = countsOf();
  preservedAfterBoot(before, snapshot(w.path), counts);
  if (counts.recordedStateChecks === 0 || counts.lostRecordedStates !== 0 || counts.completionEvidenceViolations !== 0) {
    store.close();
    throw new Error(`the restart did not keep what was recorded: ${JSON.stringify(counts)}`);
  }
  return { store, bus, seen };
};

type Flow<W extends World> = (w: W, store: Store) => Promise<unknown>;

/** `flow` run in `w` until `crashAfter` says so, and the crashed handle let go: the file as that crash leaves it. */
const crashedAt = async <W extends World>(w: W, flow: Flow<W>, crashAfter: (n: number) => boolean): Promise<void> => {
  const crash = crashAt(w.store, w.path, { crashAfter, onCrash: w.refuse });
  await flow(w, crash.store).catch((cause: unknown) => { if (!crash.crashed()) throw cause; });
  if (!crash.crashed()) throw new Error('the crash point was never reached');
  crash.close();
};

/** Run `flow` uncrashed once to count its durable writes, then, in a fresh world each, crash it right after write n for
 *  every n. `check` is the restart and its invariants, given the crashed world and n. The count comes back. */
export const eachCrash = async <W extends World>(o: { readonly world: () => Promise<W>; readonly flow: Flow<W>; readonly check: (w: W, n: number) => Promise<void> }): Promise<number> => {
  const counted = await o.world();
  const probe = crashAt(counted.store, counted.path, { crashAfter: () => false });
  await o.flow(counted, probe.store);
  probe.close();
  const total = probe.writes();
  for (let n = 1; n <= total; n += 1) {
    const w = await o.world();
    await crashedAt(w, o.flow, (k) => k === n);
    await o.check(w, n);
  }
  return total;
};

export type PublicationWorld = World & {
  readonly id: string; readonly branch: string; readonly checkout: string; readonly gh: Gh;
  /** PRs the service created, and ref updates origin accepted for the work's branch: the two external effects. */
  readonly creates: () => number; readonly pushes: () => number; readonly head: () => string;
};

/** A finished task in a store on disk, a counted bare origin and a PR service that a crashed process no longer reaches. */
export const publicationWorld = async (): Promise<PublicationWorld> => {
  const r = await readyTask(), origin = bareOrigin(r.repo), counted = countedOrigin(origin);
  const path = join(await tempDir(), 'crash.sqlite');
  const { store, row } = onDisk(r, path, (s, at) => fakeDone(s, at.id, { branch: at.branch, repo: at.repo, worktree: at.worktree, base: at.base, summary: at.summary }));
  const branch = row.branch ?? '', service = publicationService();
  let down = false;
  return {
    path, store, repo: r.repo, id: r.id, branch, checkout: r.path, gh: gone(service.gh, () => down),
    creates: () => service.calls.filter((call) => call[1] === 'create').length,
    pushes: () => counted.received(`refs/heads/${branch}`).length,
    head: () => git(origin, ['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`]).trim(),
    refuse: () => { down = true; counted.refuse(); },
    revive: () => { down = false; counted.accept(); },
  };
};

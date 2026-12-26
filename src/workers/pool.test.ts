// The warm pool's one promise (R1): a task starts at 0 ms because a spare is already booted. That promise is
// only kept while the spare matches what the task asks for — and once the role table names a model (M16 16.5),
// every task asks for one. A spare warmed without a model matches none of them, so it is closed and respawned
// on every single task, and nothing anywhere notices: `pool.state` still says `ready`, the check gate stays
// green, and the only trace is five seconds a developer feels and cannot explain. This is that gate.
//
// The pool's other promise is to a task that outlives the daemon running it: its checkout is on disk after the
// restart, and both halves of getting it back — not deleting it, and handing it to the worker that resumes —
// are gated below (bugs ledger: "interrupted by a daemon restart may still not resume", 2026-09-05).
import * as wayOut from './way-out.js';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KILL, WORKER } from '../core/budgets.js';
import { createBus, type Stamped } from '../core/events.js';
import { headOf } from '../core/repo.js';
import { createSemaphore } from '../core/semaphore.js';
import { commitFiles, fixtureRepo, gitIn, gitSync, tempDir, tempRepo, until } from './fixture.js';
import { terminalWith } from './terminal-env-fixture.js';
import { createBrowsers } from './browsers.js';
import { createPool, type Leased, type Pool, type PoolOptions } from './pool.js';
import { createWarmth, type Warmth } from './warmth.js';
import { adapterOf, capabilityNamed } from '../evals/kit.js';
import type { AdapterId, Decision, RoomSpawn, SpawnOptions, Worker, WorkerEvent, WorkerAdapter, WorkerRef } from './adapter.js';
import type { CommandShell } from './open-launch.js';
import { holdSettings } from '../core/setting.js';
import { moveAll, type Mover } from './sandbox-move.js';
import { ownWorkIn } from '../memory/store-goals.js';
import { OWNER } from './owner-mark.js';
import { HEAD_REFUSAL } from './head-guard.js';
import type { Worktree } from './worktree.js';
import type { Asker } from '../harness/ask.js';
import { runCheck } from '../harness/check-lane.js';
import { useKeptOut } from '../core/secrets.js';
import { egressPolicy } from '../harness/egress-policy.js';
import type { Profile } from '../harness/modes.js';
import { seedStore } from '../memory/fixture.js';
import { runCommand } from './raw-tools.js';
import { openLaunch } from '../tools/session-launch.js';
import { ended, hostBackend, onHost, signalPid } from './jail-fixture.js';
import { pinnedDirs } from './daemon-git.js';
import { installsOf, keepInstalls, picturesOf } from './scratch.js';
import { jailSpecOf, real, type Jail, type JailBackend } from './jail.js';
import { paths, socketTooLong, toolHome } from '../core/paths.js';
import { spawnEnv, workerEnv } from './env.js';
import * as environment from './worker-git.js';
import * as homes from './agent-homes.js';
import * as config from '../core/config.js';
import * as logging from '../core/log.js';
import { seeNamed } from './named-folders.js';
import * as unreached from './unreached.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import { standInDoor } from './room-fixture.js';
import * as owned from './owned.js';
import * as poolRoom from './pool-room.js';
import * as keeper from './keeper-client.js';
import { SOCKET_SCRATCH } from './jail-backend.js';
import { TASK_BRIEF_FILE } from './rules-files.js';
import { createEgress } from './egress.js';
import { closed as closeListener, holding } from './door-fixture.js';

const MODEL = 'm-one';
const OTHER = 'm-two';

/** Home-scratch scenarios supply their own short home, independent of an enclosing worker's lease hint. */
const withHomeScratch = async (run: () => Promise<void>): Promise<void> => {
  const original = paths.home;
  const home = mkdtempSync('/tmp/pool-home-');
  Object.defineProperty(paths, 'home', { value: home });
  vi.stubEnv(SOCKET_SCRATCH, undefined);
  try { await run(); } finally {
    Object.defineProperty(paths, 'home', { value: original });
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
};

/** A pool over one scripted adapter, recording the model every spawn was given. `on` puts a second pool over a
 *  repo the first one already used, which is the only way to write down what a daemon restart does to it. */
type Spawned = { readonly id: string; readonly home: string | null; readonly model: string | null; readonly profile: string; readonly context: readonly string[]; readonly env: Readonly<Record<string, string>>; readonly toolOwner: string | undefined; readonly forbid: SpawnOptions['forbid']; readonly textOnly: true | undefined; readonly asks: SpawnOptions['onPermission']; readonly asYou: SpawnOptions['asYou']; readonly allowHost: SpawnOptions['allowHost']; /** Whether it is offered a run outside the sandbox. */ readonly outside: boolean };
const envOf = (spawned: readonly Spawned[], id: string): Spawned['env'] => {
  const seen = spawned.findLast((s) => s.id === id);
  if (seen === undefined) throw new Error(`no spawn for ${id}`);
  return seen.env;
};
const sameShells = (before: Leased, after: Leased, spawned: readonly Spawned[]): void => {
  if (process.platform !== 'darwin') return;
  const dir = before.jail.shells;
  if (dir === undefined) throw new Error('macOS worker has no prepared shells');
  expect(after.jail.shells).toBe(dir);
  expect(envOf(spawned, after.worker.id)['COPILOT_BASH_PATH']).toBe(join(dir, 'bash'));
};
const toolsOf = (pool: Pool, worker: Spawned | undefined) => {
  if (worker?.toolOwner === undefined) throw new Error('pool did not register worker tools');
  const door = pool.toolDoor?.door(worker.toolOwner);
  if (door === null || door === undefined) throw new Error('pool lost the worker tool door');
  return door.tools(worker.toolOwner);
};
const toolDoorOf = (pool: Pool) => {
  if (pool.toolDoor === undefined) throw new Error('pool has no worker tool door');
  return pool.toolDoor;
};
const ownerFor = (spawned: readonly Spawned[], id: string): string => {
  const owner = spawned.findLast((s) => s.id === id)?.toolOwner;
  if (owner === undefined) throw new Error(`no tools for ${id}`);
  return owner;
};
type PoolStand = { readonly pool: Pool; readonly spawned: Spawned[]; /** Who each permission request came from, as the gate is told. */ readonly askedBy: WorkerRef[]; /** Every `worker.dial(…)` this pool made, as `<workerId>:<profile>` (§4). */ readonly told: string[]; /** Every worker closed, by id (P15). */ readonly closed: string[]; /** Every worker let go at a stop, by id (scale step 3). */ readonly released: string[]; /** Holds this worker's close open until the call it hands back, which fails the close when it is given a reason. */ readonly holdClose: (workerId: string) => (fails?: string) => void; readonly events: Stamped[]; /** This pool's real processes still in the process table, counted off `ps` rather than off its own books. */ readonly alive: () => number };

/** What P15 adds to a stand: the daemon's warmth shared with other pools, how a spare is weighed, and a real
 *  process per worker running in its checkout, the way every adapter's client does. */
type Daemonish = Partial<Pick<PoolOptions, 'shared' | 'sessions' | 'held' | 'started' | 'ranSandboxed'>> & { /** What every card is answered; a yes where unsaid. */ readonly answer?: Decision; readonly onGone?: PoolOptions['onGone']; readonly warmth?: Warmth; readonly weigh?: PoolOptions['weigh']; readonly process?: 'real'; readonly jail?: JailBackend; readonly size?: () => number; readonly parkAfterMs?: number; /** A graceful stop lets workers that can be let go run on (scale step 3). */ readonly keepRooms?: boolean; readonly ephemeral?: boolean; readonly fence?: PoolOptions['fence'] } & Pick<PoolOptions, 'onExecutorExit' | 'nativeOwner' | 'sessionAuthority' | 'egress' | 'traced' | 'terminalOf' | 'restsOn' | 'movers' | 'dialledHere' | 'open'> & Pick<WorkerAdapter['capability'], 'mayOpen'> & { /** What the gate decides of every call, once it does. */ readonly decision?: Promise<Decision> };

// **No stand outlives its test** (the owner, 2026-10-18: "it should auto clean its mess"). Only a worker's close
// stopped its process, so a worker the pool never closed — a spare, a test cut short by a failure or its timeout —
// left one behind: 66 of them, parentless since Oct 14, 171 MB, killed by hand. Now each one is killed as its test
// ends, however it ends, and each one leaves of itself once the test process that started it is gone.
/** This file's run, on every stand's mark, so the last test can ask `ps` for any left. */
const RUN = `pool-stand-${randomBytes(4).toString('hex')}`;
/** A worker's stand-in process: alive until `parent` is no longer its parent (on macOS and Linux an orphan's parent
 *  becomes another). Named by its starter, not read at its own start: a parent may be gone before the child looks. */
const watchParent = (parent: string): string => `const parent = ${parent}; setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 250)`;
const stands = new Set<ChildProcess>();
const standing = (child: ChildProcess): ChildProcess => {
  stands.add(child);
  child.once('exit', () => stands.delete(child));
  return child;
};
afterEach(async () => {
  const left = [...stands].filter((c) => c.pid !== undefined && c.exitCode === null && c.signalCode === null);
  await Promise.all(left.map((c) => new Promise((resolve) => { c.once('exit', resolve); c.kill('SIGKILL'); })));
  stands.clear();
});

const sharedOf = (o: Daemonish): Pick<PoolOptions, 'shared' | 'sessions' | 'held'> => ({ ...(o.held === undefined ? {} : { held: o.held }), ...(o.shared === undefined ? {} : { shared: o.shared }), ...(o.sessions === undefined ? {} : { sessions: o.sessions }) });
/** What tells the pool whose work a task is, and what it does with the user's own. */
const whoseOf = (o: Daemonish): Pick<PoolOptions, 'traced' | 'terminalOf' | 'shared' | 'sessions' | 'held' | 'started' | 'ranSandboxed' | 'restsOn' | 'movers' | 'open' | 'dialledHere'> => ({
  ...(o.started === undefined ? {} : { started: o.started }),
  ...(o.ranSandboxed === undefined ? {} : { ranSandboxed: o.ranSandboxed }),
  dialledHere: () => o.dialledHere?.() === true,
  ...sharedOf(o),
  ...(o.movers === undefined ? {} : { movers: o.movers }),
  ...(o.open === undefined ? {} : { open: o.open }),
  ...(o.traced === undefined ? {} : { traced: o.traced }),
  ...(o.terminalOf === undefined ? {} : { terminalOf: o.terminalOf }),
  ...(o.restsOn === undefined ? {} : { restsOn: o.restsOn }),
});
const fenceOf = (o: Daemonish): Pick<PoolOptions, 'fence' | 'onExecutorExit' | 'onGone' | 'nativeOwner' | 'sessionAuthority' | 'egress' | keyof ReturnType<typeof whoseOf>> => ({
  ...whoseOf(o),
  ...(o.onGone === undefined ? {} : { onGone: o.onGone }),
  ...(o.egress === undefined ? {} : { egress: o.egress }),
  ...(o.fence === undefined ? {} : { fence: o.fence }),
  ...(o.onExecutorExit === undefined ? {} : { onExecutorExit: o.onExecutorExit }),
  ...(o.nativeOwner === undefined ? {} : { nativeOwner: o.nativeOwner }),
  ...(o.sessionAuthority === undefined ? {} : { sessionAuthority: o.sessionAuthority }),
});

const repoForPool = async (repo: string | undefined): Promise<string> => repo ?? await tempRepo();

/** Another CLI of the stand: the native one, or one that may open and runs its commands in this shell. */
type Also = { readonly alsoNative?: true; readonly alsoOpens?: CommandShell };
const adaptersForPool = (adapter: WorkerAdapter, { alsoNative, alsoOpens }: Also): readonly WorkerAdapter[] => {
  const also = [...(alsoNative === true ? [{ ...adapter.capability, id: 'codex-native' as const }] : []), ...(alsoOpens === undefined ? [] : [{ ...adapter.capability, id: 'claude-code' as const, mayOpen: alsoOpens }])];
  return [adapter, ...also.map((capability): WorkerAdapter => ({ ...adapter, capability, spawn: (o) => ({ ...adapter.spawn(o), capability }) }))];
};

/** What a stand's adapter says of itself: the scripted one's own, with what the test gives it. */
const capabilityFor = (o: Pick<WorkerAdapter['capability'], 'roomOnly' | 'mayOpen' | 'bin'> & { readonly adapter?: AdapterId }): WorkerAdapter['capability'] => ({
  ...capabilityNamed(o.adapter ?? 'codex', 'plan', [MODEL, OTHER]), ...(o.roomOnly === undefined ? {} : { roomOnly: o.roomOnly }), ...(o.mayOpen === undefined ? {} : { mayOpen: o.mayOpen }), ...(o.bin === undefined ? {} : { bin: o.bin }),
});

const poolOn = async (o: { readonly spareModel: () => string | null; readonly adapter?: AdapterId; readonly on?: string; readonly profile?: Profile; readonly roomOnly?: true; readonly context?: PoolOptions['context']; readonly goalFiles?: PoolOptions['goalFiles']; readonly rules?: (taskId: string | null) => string; readonly bin?: () => string | null; readonly given?: Pick<WorkerAdapter, 'setup'>; readonly onClose?: () => void } & Also & Daemonish): Promise<PoolStand> => {
  const spawned: Spawned[] = [];
  const askedBy: WorkerRef[] = [];
  const told: string[] = [];
  const closed: string[] = [];
  const released: string[] = [];
  const closing = new Map<string, Promise<undefined>>();
  const events: Stamped[] = [];
  // Every process this stand starts carries its own mark on its command line, so `ps` can count them.
  const mark = `${RUN}-${randomBytes(4).toString('hex')}`;
  const bus = createBus();
  bus.subscribe((e) => events.push(e));
  const scripted = adapterOf((s) => {
    const lease = s.toolBridge?.register([{ name: 'browser', description: 'Task browser', inputSchema: { type: 'object' } }], () => Promise.resolve(ok('task browser')));
    spawned.push({ id: s.workerId, home: s.vendorHome, model: s.model ?? null, profile: s.profile, context: (s.context ?? []).map((c) => c.name), env: spawnEnv(s), toolOwner: lease?.owner, forbid: s.forbid, textOnly: s.textOnly, asks: s.onPermission, asYou: s.asYou, allowHost: s.allowHost, outside: s.browser?.outside !== undefined });
    // This pool test never runs a turn: the worker only has to exist, be identifiable and be closable.
    return async function* send(): AsyncGenerator<WorkerEvent> {
      await Promise.resolve();
    };
  }, capabilityFor(o));
  // A worker that writes down every time the dial reached it — the wire §4 adds, and the only way to see it.
  const adapter = {
    ...scripted,
    ...o.given,
    spawn: (s: Parameters<typeof scripted.spawn>[0]) => {
      const child = o.process === 'real' ? standing(spawn(process.execPath, ['-e', `${watchParent(String(process.pid))} // ${mark}`], { cwd: s.cwd, stdio: 'ignore' })) : null;
      const close = async (): Promise<void> => {
        closed.push(s.workerId);
        o.onClose?.();
        child?.kill();
        await closing.get(s.workerId);
        s.onExecutorExit?.({ code: 0, signal: null, closedBy: 'lease-retired', error: null, stdout: '', stderr: 'retired\n', outputComplete: true });
      };
      return { ...scripted.spawn(s), dial: (p: Profile): number => told.push(`${s.workerId}:${p}`), close, release: () => { released.push(s.workerId); return Promise.resolve(); }, park: async () => { await close(); return ok('scratch-session'); } };
    },
  };
  const pool = createPool({
    repo: await repoForPool(o.on),
    adapters: adaptersForPool(adapter, o),
    browsers: createBrowsers({ taskOf: () => null, shotsFor: () => '', installed: () => Promise.resolve(false) }),
    rules: (taskId) => ({ rules: o.rules?.(taskId) ?? '', card: '', feedback: '', profile: '', settings: '', dropped: {} }),
    profile: () => o.profile ?? 'auto-edits',
    size: o.size ?? (() => 1),
    fanOut: () => KILL.fanOut,
    bus,
    onPermission: (ref) => { askedBy.push(ref); return o.decision ?? Promise.resolve(o.answer ?? 'allow'); },
    onAsk: () => Promise.resolve(''),
    forbid: () => null,
    ephemeral: o.ephemeral !== false,
    keepRooms: () => o.keepRooms === true,
    jail: o.jail ?? 'off',
    spareModel: o.spareModel,
    ...(o.context === undefined ? {} : { context: o.context }),
    ...(o.goalFiles === undefined ? {} : { goalFiles: o.goalFiles }),
    warmth: o.warmth ?? createWarmth({ idleMs: WORKER.idleSpareMs }),
    weigh: o.weigh ?? { afterMs: WORKER.weighAfterMs, into: () => undefined },
    fleet: createSemaphore({ all: () => KILL.wipLimit, here: () => KILL.wipLimit }),
    parkAfterMs: o.parkAfterMs ?? WORKER.parkAfterMs,
    named: () => [],
    ...fenceOf(o),
  });
  const alive = (): number => execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(mark)).length;
  const holdClose = (workerId: string): ((fails?: string) => void) => {
    const held = Promise.withResolvers<undefined>();
    closing.set(workerId, held.promise);
    return (fails) => {
      if (fails === undefined) held.resolve(undefined);
      else held.reject(new Error(fails));
    };
  };
  return { pool, spawned, askedBy, told, closed, released, holdClose, events, alive };
};

const expectWriteBoundary = ({ worktree, jail, port }: Leased, { readOnly }: { readonly readOnly: boolean }): void => {
  const pin = pinnedDirs(worktree.path);
  if (pin === undefined) throw new Error('missing checkout pin');
  const sources = [join(worktree.path, '.briefy.json'), join(worktree.path, 'new.ts'), join(pin.gitdir, 'HEAD'), join(pin.common, 'objects', 'new'), join(pin.common, 'refs', 'heads', 'briefy', 'side'), join(pin.common, 'refs', 'heads', 'main')];
  expect(sources.map((p) => jail.rules.reads(p))).toEqual(sources.map(() => true));
  expect(sources.slice(0, 2).map((p) => jail.rules.writes(p))).toEqual([!readOnly, !readOnly]);
  if (readOnly) {
    expect(sources.map((p) => jail.rules.writes(p))).toEqual(sources.map(() => false));
    const profile = jail.wrap('/bin/true', []).args.join(' ');
    for (const path of [worktree.path, pin.gitdir, pin.common]) expect(profile.slice(profile.lastIndexOf('(deny file-write* (subpath'))).toContain(`(subpath "${real(path)}")`);
  }
  const scratch = spawnEnv({ jail, port })['TMPDIR'] ?? '';
  expect(jailSpecOf(jail)?.scratch).toBe(scratch);
  expect(jail.rules.writes(join(scratch, 'review-scratch'))).toBe(true);
  expect(jail.rules.writes(scratch)).toBe(false);
  expect(jail.rules.writes(join(paths.home, 'tmp', 'another-task', 'file'))).toBe(false);
  // The pictures its goals take are its own to read, spare or not, and no other checkout's are.
  expect([picturesOf(worktree.path), picturesOf(`${worktree.path}-other`)].map((dir) => jail.rules.reads(join(dir, 'a.jpg')))).toEqual([true, false]);
  const vendor = jailSpecOf(jail)?.vendor[0];
  if (vendor === undefined) throw new Error('missing private vendor home');
  expect(jail.rules.writes(join(vendor, 'session'))).toBe(true);
  // The home and the folder its hooks write into are written in, never themselves moved or replaced.
  const facts = join(vendor, 'briefy');
  expect([jail.rules.writes(join(facts, 'PreToolUse.aaaaaa.req')), jail.rules.writes(facts), jail.rules.writes(vendor), [vendor, facts].every((dir) => jailSpecOf(jail)?.pinned?.includes(dir))]).toEqual([true, false, false, true]);
};

/** Warm one spare, then ask for a task on MODEL: was the spare the worker the task got? */
const takes = async (spareModel: () => string | null): Promise<{ readonly warmedOn: string | null; readonly reused: boolean; readonly ran: readonly (string | null)[] }> => {
  const { pool, spawned } = await poolOn({ spareModel });
  await pool.warm();
  const spare = spawned[0];
  const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/one' });
  const reused = got.ok && got.value.worker.id === spare?.id;
  await pool.close();
  return { warmedOn: spare?.model ?? null, reused, ran: spawned.map((x) => x.model) };
};

/** A fresh repo with a pool over it and its spare booted. */
const warmOn = async (): Promise<{ readonly repo: string; readonly pool: Pool }> => {
  const repo = await tempRepo();
  const { pool } = await poolOn({ spareModel: () => null, on: repo });
  await pool.warm();
  return { repo, pool };
};

const TASK = '1';
const HALF_DONE = 'half-done.txt';
const WORK = 'the work in progress\n';

/** A task running in a warm slot with work it has not committed, the daemon that ran it killed — nothing parked,
 *  because a killed daemon parks nothing — and the daemon that comes after it, warm, over the same repo. A warm
 *  slot keeps its own directory when a task claims it, so what a restart finds is a checkout named `slot-…`
 *  holding `briefy/task-1`; and the second pool lives in this same process, so it has the same pid the first
 *  one's slot names were cut from, which is what a machine hands back out after a reboot. */
const restarted = async (fence?: PoolOptions['fence']): Promise<{ readonly repo: string; readonly left: Worktree; readonly pool: Pool; readonly spawned: readonly Spawned[] }> => {
  const { repo, pool } = await warmOn();
  const ran = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/one' });
  if (!ran.ok) throw new Error(ran.error);
  writeFileSync(join(ran.value.worktree.path, HALF_DONE), WORK);
  await pool.close();
  const next = await poolOn({ spareModel: () => null, on: repo, ...(fence === undefined ? {} : { fence }) });
  await next.pool.warm();
  return { repo, left: ran.value.worktree, pool: next.pool, spawned: next.spawned };
};

const checkoutsOf = (repo: string): string => execFileSync('git', ['-C', repo, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });

// Task row 107: a warm slot cut a `briefy/slot-…` branch that stood in the developer's `git branch` for as long as the
// daemon ran. A slot has no branch; its claim cuts the task's at its HEAD, and that is the one branch there is.
describe('a warm slot', () => {
  const branchesOf = (repo: string): readonly string[] => execFileSync('git', ['-C', repo, 'branch', '--format=%(refname:short)'], { encoding: 'utf8' }).split('\n').filter((b) => b !== '');

  it.each(['missing', 'broken'] as const)('allows missing Git diagnostics but refuses broken Git: %s', async (failure) => {
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL, size: () => 0 });
    const probe = vi.spyOn(environment, 'workerGit').mockResolvedValue({
      ok: false,
      error: 'git unavailable to workers: probe refused',
      ...(failure === 'missing' ? { missing: 'git' as const } : {}),
    });
    try {
      const got = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', model: MODEL, branch: 'feat/git-diagnostic' });
      if (failure === 'missing') {
        if (!got.ok) throw new Error(got.error);
        expect(spawned.map((worker) => worker.id)).toContain(got.value.worker.id);
        expect(existsSync(got.value.worktree.path)).toBe(true);
      } else {
        expect(got).toEqual({ ok: false, error: 'git unavailable to workers: probe refused' });
        expect(spawned).toEqual([]);
      }
    } finally {
      probe.mockRestore();
      await pool.close();
    }
  });

  it.each([{ warm: 0 }, { warm: 1 }])('writes literal task context on a claim with $warm warm spares and replaces or clears it on resume', async ({ warm }) => {
    let size = warm;
    const repo = await tempRepo();
    await commitFiles(repo, { '.briefy.json': JSON.stringify({ checks: [] }) }, 'Configure checks');
    const { pool, spawned } = await poolOn({ on: repo, spareModel: () => MODEL, size: () => size });
    const brief = 'Keep src/x/frames.html.\n  Literal `$word` and 雪.\n';
    const request = { adapter: 'codex', taskId: TASK, mode: 'implement', model: MODEL, branch: 'feat/context', brief, commit: { brief: 'signed.identifier', attribution: 'briefy' } } as const;
    try {
      await pool.warm();
      size = 0;
      let got = await pool.acquire(request);
      if (!got.ok) throw new Error(got.error);
      const pin = pinnedDirs(got.value.worktree.path);
      if (pin === undefined) throw new Error('checkout has no recorded Git directory');
      const file = join(pin.gitdir, TASK_BRIEF_FILE);
      expect(readFileSync(file, 'utf8')).toBe(brief);
      expect(readFileSync(join(got.value.worktree.path, 'AGENTS.md'), 'utf8')).not.toContain(brief);
      expect(spawned).toHaveLength(1);
      expect(envOf(spawned, got.value.worker.id)['GIT_CONFIG_VALUE_0']).toBeUndefined();
      await pool.park(got.value);
      got = await pool.acquire({ ...request, brief: 'Replacement: docs/new-research.md\n', fresh: false, commit: { brief: 'replacement.identifier', attribution: 'briefy' } });
      if (!got.ok) throw new Error(got.error);
      expect(readFileSync(file, 'utf8')).toBe('Replacement: docs/new-research.md\n');
      await pool.park(got.value);
      got = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', model: MODEL, branch: 'feat/context', fresh: false });
      if (!got.ok) throw new Error(got.error);
      expect(existsSync(file)).toBe(false);
    } finally {
      await pool.close();
    }
  });

  it('keeps private scratch through claims, rotations, resumes and a daemon restart, then cleans the lease', () => withHomeScratch(async () => {
    const repo = await tempRepo();
    let size = 1;
    const { pool, spawned } = await poolOn({ on: repo, spareModel: () => MODEL, parkAfterMs: 0, ephemeral: false, size: () => size });
    const door = toolDoorOf(pool);
    try {
      await pool.warm();
      // Claims refill in the background; keep that work explicit so the scratch check awaits its spawn.
      size = 0;
      const scratch = spawned[0]?.env['TMPDIR'] ?? '';
      expect(scratch.startsWith(`${real(paths.home)}/`)).toBe(true);
      expect(statSync(scratch).mode & 0o777).toBe(0o700);
      const got = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', model: MODEL, branch: 'feat/scratch', brief: 'Preserve through rotations\n' });
      if (!got.ok) throw new Error(got.error);
      expect(got.value.worker.id).toBe(spawned[0]?.id);
      const claimedOwner = ownerFor(spawned, got.value.worker.id);
      const file = join(mkdtempSync(join(scratch, 'case-')), 'result');
      expect(socketTooLong(join(file, 'service.sock'))).toBe('');
      writeFileSync(file, 'kept through sessions');
      const rotated = await pool.rotate(got.value, null);
      if (!rotated.ok) throw new Error(rotated.error);
      sameShells(got.value, rotated.value, spawned);
      const contextFile = join(gitSync(rotated.value.worktree.path, ['rev-parse', '--absolute-git-dir']), TASK_BRIEF_FILE);
      expect(readFileSync(contextFile, 'utf8')).toBe('Preserve through rotations\n');
      expect(door.door(claimedOwner)).toBeNull();
      const rotatedOwner = ownerFor(spawned, rotated.value.worker.id);
      const answer = Promise.withResolvers<string>();
      const waiting = pool.waitOn(rotated.value, answer.promise);
      expect(await until(() => pool.parked(rotated.value) !== null, 5_000)).toBe(true);
      const parked = pool.parked(rotated.value);
      if (parked === null) throw new Error('worker did not park');
      expect(door.door(rotatedOwner)).toBeNull();
      answer.resolve('answered');
      await waiting;
      await parked.answered;
      const reopened = await parked.resume();
      if (!reopened.ok) throw new Error(reopened.error);
      expect(reopened.value.lease.worker.id).toBe(rotated.value.worker.id);
      expect(envOf(spawned, reopened.value.lease.worker.id)['TMPDIR']).toBe(scratch);
      sameShells(got.value, reopened.value.lease, spawned);
      const reopenedOwner = ownerFor(spawned, reopened.value.lease.worker.id);
      expect(reopenedOwner).not.toBe(rotatedOwner);
      await pool.park(reopened.value.lease);
      expect(door.door(reopenedOwner)).toBeNull();
      const resumed = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/scratch', fresh: false });
      if (!resumed.ok) throw new Error(resumed.error);
      expect(envOf(spawned, rotated.value.worker.id)['TMPDIR']).toBe(scratch);
      const env = envOf(spawned, resumed.value.worker.id);
      expect([env['TMPDIR'], env['TMP'], env['TEMP']]).toEqual([scratch, scratch, scratch]);
      expect(readFileSync(file, 'utf8')).toBe('kept through sessions');
      size = 1;
      await pool.warm();
      expect(new Set(spawned.map((s) => s.env['TMPDIR'])).size).toBeGreaterThan(1);
      await pool.park(resumed.value);
      await pool.close();
      const next = await poolOn({ on: repo, spareModel: () => MODEL, size: () => 0 });
      try {
        next.pool.inherit(TASK, resumed.value.worktree);
        const again = await next.pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/scratch', fresh: false });
        if (!again.ok) throw new Error(again.error);
        expect(again.value.worktree.path).toBe(resumed.value.worktree.path);
        expect(envOf(next.spawned, again.value.worker.id)['TMPDIR']).toBe(scratch);
        expect(readFileSync(file, 'utf8')).toBe('kept through sessions');
        const nextOwner = ownerFor(next.spawned, again.value.worker.id);
        await next.pool.release(again.value);
        expect(toolDoorOf(next.pool).door(nextOwner)).toBeNull();
      } finally { await next.pool.close(); }
      expect(existsSync(scratch)).toBe(false);
    } finally {
      await pool.close();
    }
    expect(spawned.map((s) => existsSync(s.env['TMPDIR'] ?? ''))).not.toContain(true);
  }));

  it('stands in no branch of yours, and its claim cuts the task’s own at its HEAD', async () => {
    const { repo, pool } = await warmOn();
    expect(branchesOf(repo).filter((b) => b.startsWith('briefy/'))).toEqual([]);
    const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/one' });
    if (!got.ok) throw new Error(got.error);
    expect(got.value.worktree.branch).toBe('feat/one');
    expect(branchesOf(repo).filter((b) => b !== 'main' && b !== 'master')).toEqual(['feat/one']);
    expect(execFileSync('git', ['-C', repo, 'rev-parse', 'feat/one'], { encoding: 'utf8' })).toBe(execFileSync('git', ['-C', got.value.worktree.path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }));
    await pool.close();
  });
});

// The audit at 2e70869c (2026-11-16): a task's "Constraint: Never touch src/x.ts" was in no worker's `forbid`, and the
// HEAD guard never read the raw API workers' `bash`. A spare booted before its task holds both once it is claimed, and
// the worker a rotation hands the task holds them too.
describe('what a task’s worker is held to before each call', () => {
  it('refuses the guarded file of Briefy’s own check and refuses a move of HEAD, on the spare it claims and after a rotation', async () => {
    const repo = await fixtureRepo({ 'src/x.ts': 'x\n', 'src/y.ts': 'y\n' }, 'base');
    const { pool, spawned } = await poolOn({ spareModel: () => null, on: repo });
    await pool.warm();
    const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/one', brief: 'Fix src/y.ts', guarded: 'src/x.ts' });
    if (!got.ok) throw new Error(got.error);
    const at = got.value.worktree.path;
    for (const lease of [got, await pool.rotate(got.value, null)]) {
      if (!lease.ok) throw new Error(lease.error);
      const forbid = spawned.find((s) => s.id === lease.value.worker.id)?.forbid ?? (() => 'no spawn');
      expect(forbid('Edit', { file_path: join(at, 'src/x.ts') })).toBe('src/x.ts is disallowed by the task’s Constraint: Never touch src/x.ts');
      expect(forbid('Edit', { file_path: join(at, 'src/y.ts') })).toBeNull();
      expect(forbid('bash', { command: 'git switch main' })).toBe(HEAD_REFUSAL);
    }
    expect(got.value.worker.id).toBe(spawned[0]?.id);
    await pool.close();
  });
});

describe('a release', () => {
  it('keeps a claimed warm worker’s task attribution after park revokes its live binding', async () => {
    const observed = vi.fn<NonNullable<PoolOptions['onExecutorExit']>>();
    const gone: string[] = [];
    const { pool } = await poolOn({ spareModel: () => MODEL, onExecutorExit: observed, onGone: (id) => gone.push(id) });
    try {
      await pool.warm();
      const acquired = await pool.acquire({ adapter: 'codex', taskId: '7', mode: 'implement', model: MODEL, branch: 'feat/exit-evidence' });
      if (!acquired.ok) throw new Error(acquired.error);
      const held = acquired.value;
      expect(gone).toEqual([]);
      await pool.park(held);
      // Whoever kept something by this worker's id (`harness/answers.ts gone`) is told it was let go.
      expect(gone).toEqual([held.worker.id]);
      expect(observed).toHaveBeenCalledExactlyOnceWith(
        { workerId: held.worker.id, taskId: '7', mode: 'implement' },
        { code: 0, signal: null, closedBy: 'lease-retired', error: null, stdout: '', stderr: 'retired\n', outputComplete: true },
      );
    } finally { await pool.close(); }
  });

  // R20 pass 7, B3: the pool's own removals were never examined. A spare's checkout is the pool's; a leased one is
  // a worker's, and a release took it with `--force`.
  it('keeps a leased checkout holding work nobody committed, and gives a clean one back', async () => {
    const { pool } = await poolOn({ spareModel: () => null });
    const leases = await Promise.all(['1', '2'].map((taskId) => pool.acquire({ adapter: 'codex', taskId, mode: 'implement', branch: `feat/task-${taskId}` })));
    const [held, clean] = leases.map((l) => (l.ok ? l.value : null));
    if (held === null || clean === null || held === undefined || clean === undefined) throw new Error('no leases');
    writeFileSync(join(held.worktree.path, HALF_DONE), WORK);
    await Promise.all([pool.release(held), pool.release(clean)]);
    expect([existsSync(join(held.worktree.path, HALF_DONE)), existsSync(clean.worktree.path)]).toEqual([true, false]);
    await pool.close();
  });
});

describe('a finished task’s worker', () => {
  /** A task's worker and its review, each in a checkout of its own. */
  const reviewed = async (pool: Pool, taskId: string): Promise<{ readonly worker: Leased; readonly review: Leased }> => {
    const worker = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', branch: `feat/task-${taskId}` });
    const review = await pool.acquire({ adapter: 'codex', taskId, mode: 'review', branch: `review/task-${taskId}` });
    if (!worker.ok || !review.ok) throw new Error('no leases');
    return { worker: worker.value, review: review.value };
  };
  /** The task at work on a pool that keeps no spare. */
  const working = async (): Promise<PoolStand & { readonly lease: Leased }> => {
    const stand = await poolOn({ spareModel: () => null, size: () => 0 });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/one' });
    if (!got.ok) throw new Error(got.error);
    return { ...stand, lease: got.value };
  };
  const again = (pool: Pool, branch = 'feat/again'): ReturnType<Pool['acquire']> => pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch, fresh: false });
  const pathOf = (got: Awaited<ReturnType<Pool['acquire']>>): string => (got.ok ? got.value.worktree.path : got.error);

  it('is held no longer once it has closed, and neither is its review’s', async () => {
    const { pool, closed } = await poolOn({ spareModel: () => null, size: () => 0 });
    const paths: string[] = [];
    for (const taskId of ['1', '2', '3']) {
      const { worker, review } = await reviewed(pool, taskId);
      await pool.park(review);
      await pool.park(worker);
      paths.push(worker.worktree.path, review.worktree.path);
    }
    expect({ closed: closed.length, checkouts: paths.filter((path) => existsSync(path)).length }).toEqual({ closed: 6, checkouts: 6 });
    // The pool closes every worker it still holds.
    const held = vi.spyOn(poolRoom, 'closeLeg'), logged = vi.spyOn(logging, 'log');
    try {
      await pool.close();
      expect(held).not.toHaveBeenCalled();
      // An ephemeral pool takes their checkouts with it all the same.
      expect(paths.filter((path) => existsSync(path)), logged.mock.calls.flat().join('\n')).toEqual([]);
    } finally { held.mockRestore(); logged.mockRestore(); }
  });

  it('has the daemon log say why its checkout stayed where git would not remove it', async () => {
    const { pool, lease } = await working(), { path, repo } = lease.worktree;
    gitSync(repo, ['worktree', 'lock', path]);
    await pool.park(lease);
    const logged = vi.spyOn(logging, 'log').mockImplementation(() => undefined);
    try {
      await pool.close();
      expect(existsSync(path)).toBe(true);
      expect(logged.mock.calls.flat().filter((line) => line.startsWith(`${path} could not be removed: `) && line.includes('locked'))).toHaveLength(1);
    } finally { logged.mockRestore(); gitSync(repo, ['worktree', 'unlock', path]); }
  });

  it('leaves its checkout to the next one: the first to end, then the other, then an earlier daemon’s', async () => {
    const asked: string[] = [];
    const { left, pool } = await restarted((checkout) => { asked.push(checkout); return Promise.resolve(null); });
    const { worker, review } = await reviewed(pool, TASK);
    await pool.park(review);
    await pool.park(worker);
    pool.inherit(TASK, left);
    const first = await again(pool);
    // One claim takes them all, so a second one beside it starts in none of them.
    const beside = pathOf(await again(pool, 'feat/beside'));
    // This pool saw its own workers end: only an earlier daemon's checkout is asked about.
    expect({ first: pathOf(first), asked }).toEqual({ first: review.worktree.path, asked: [] });
    expect([worker.worktree.path, review.worktree.path, left.path]).not.toContain(beside);
    await pool.close();
  });

  it('is closed again before the next one starts, where its close failed', async () => {
    const { pool, spawned, lease } = await working();
    const sweep = vi.spyOn(owned, 'endLegConfirmed').mockResolvedValue(err('owned process is still present'));
    try {
      await expect(pool.park(lease)).rejects.toThrow('owned process is still present');
      expect((await again(pool)).ok).toBe(false);
      expect(spawned).toHaveLength(1);
      sweep.mockResolvedValue(ok({ count: 0, kb: 0, forced: 0 }));
      expect(pathOf(await again(pool))).toBe(lease.worktree.path);
      expect(spawned).toHaveLength(2);
    } finally { sweep.mockRestore(); await pool.close(); }
  });

  it('puts no checkout back over the next one’s when its close ends late', async () => {
    const { pool, spawned, closed, holdClose, lease } = await working();
    const letClose = holdClose(lease.worker.id);
    const parking = pool.park(lease), claiming = again(pool);
    await vi.waitFor(() => { expect(closed).toContain(lease.worker.id); });
    expect(spawned).toHaveLength(1);
    letClose();
    const next = pathOf(await claiming);
    await parking;
    const beside = pathOf(await again(pool, 'feat/beside'));
    await pool.close();
    expect(next).toBe(lease.worktree.path);
    expect(beside).not.toBe(next);
  });
});

// 2026-10-20: after weeks of work 187 finished checkouts filled the owner's disk. One that ends clean, where a spare is
// wanted, is that spare (`slots.ts slotFrom`): the next task starts in it, with no new checkout cut.
describe('a finished task’s checkout', () => {
  /** A task's checkout, parked, on a pool that wanted no spare when the task took it and wants one now. */
  const finished = async (files: Readonly<Record<string, string>> = {}, on?: string): Promise<PoolStand & { readonly lease: Leased }> => {
    let size = 0;
    const stand = await poolOn({ spareModel: () => null, size: () => size, ...(on === undefined ? {} : { on }) });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/one', brief: 'The finished task' });
    if (!got.ok) throw new Error(got.error);
    if (Object.keys(files).length > 0) await commitFiles(got.value.worktree.path, files, 'the task');
    await stand.pool.park(got.value);
    size = 1;
    return { ...stand, lease: got.value };
  };

  it('becomes the next warm slot with no new `git worktree add`, and the next task starts in it', async () => {
    const { pool, spawned, lease } = await finished();
    const oldScratch = spawnEnv(lease)['TMPDIR'] ?? '';
    writeFileSync(join(oldScratch, 'leftover'), 'the finished task');
    const trace = join(await tempDir(), 'git.trace');
    const pin = pinnedDirs(lease.worktree.path);
    if (pin === undefined) throw new Error('checkout has no recorded Git directory');
    expect(readFileSync(join(pin.gitdir, TASK_BRIEF_FILE), 'utf8')).toBe('The finished task');
    process.env['GIT_TRACE'] = trace;
    const recycled = await pool.recycle?.(lease.worktree).finally(() => { delete process.env['GIT_TRACE']; });
    expect(existsSync(join(pin.gitdir, TASK_BRIEF_FILE))).toBe(false);
    const calls = readFileSync(trace, 'utf8').split('\n');
    const spare = spawned.at(-1)?.id;
    expect(existsSync(oldScratch)).toBe(false);
    const next = await pool.acquire({ adapter: 'codex', taskId: '2', mode: 'implement', branch: 'feat/two' });
    if (!next.ok) throw new Error(next.error);
    const nextScratch = envOf(spawned, next.value.worker.id)['TMPDIR'] ?? '';
    expect(nextScratch).not.toBe(oldScratch);
    expect(existsSync(join(nextScratch, 'leftover'))).toBe(false);
    expect(statSync(nextScratch).mode & 0o777).toBe(0o700);
    await pool.close();
    expect({ recycled, old: existsSync(lease.worktree.path), added: calls.filter((l) => l.includes(' worktree add ')).length, moved: calls.filter((l) => l.includes(' worktree move ')).length }).toEqual({ recycled: true, old: false, added: 0, moved: 1 });
    // The spare booted on the recycled checkout is the worker the next task got.
    expect(next.value.worker.id).toBe(spare);
  });

  it('keeps what the finished task’s Maven builds installed for that task alone, also in its next checkout', async () => {
    const { pool, lease } = await finished();
    const installs = (id: string, worktree: string): string => join(toolHome(), 'maven', 'installed', installsOf({ id, goalId: null, worktree }), 'module');
    mkdirSync(installs(TASK, lease.worktree.path), { recursive: true });
    await pool.recycle?.(lease.worktree);
    keepInstalls({ id: TASK, worktree: lease.worktree.path });
    const other = await pool.acquire({ adapter: 'codex', taskId: '2', mode: 'implement', branch: 'feat/two' });
    const again = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/one', fresh: false });
    if (!other.ok || !again.ok) throw new Error('no checkout');
    const seen = [existsSync(installs('2', other.value.worktree.path)), existsSync(installs(TASK, again.value.worktree.path))];
    await pool.close();
    rmSync(join(toolHome(), 'maven'), { recursive: true, force: true });
    expect(seen).toEqual([false, true]);
  });

  // Review of #933: the slot kept its worker's installed folders and its own git dir, and an unchanged lockfile says
  // nothing of a patched package, an `npm install --no-save` or a worktree config — the next task inherited them.
  it('keeps nothing its worker wrote: the repo’s installed folders cloned again, and its own git dir as new', async () => {
    const repo = await tempRepo();
    await commitFiles(repo, { '.gitignore': 'node_modules/\n' }, 'ignore installs');
    mkdirSync(join(repo, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(repo, 'node_modules', 'pkg', 'index.js'), 'the repo’s own\n');
    const { pool, lease } = await finished({ 'WORK.md': 'done\n' }, repo);
    const gitDirOf = (path: string): string => execFileSync('git', ['-C', path, 'rev-parse', '--absolute-git-dir'], { encoding: 'utf8' }).trim();
    mkdirSync(join(lease.worktree.path, 'node_modules', 'unsaved'));
    writeFileSync(join(lease.worktree.path, 'node_modules', 'unsaved', 'index.js'), 'installed with --no-save\n');
    writeFileSync(join(gitDirOf(lease.worktree.path), 'config.worktree'), '[core]\n\tsparseCheckout = true\n');
    const recycled = await pool.recycle?.(lease.worktree);
    const next = await pool.acquire({ adapter: 'codex', taskId: '2', mode: 'implement', branch: 'feat/two' });
    const at = next.ok ? next.value.worktree.path : '';
    const own = gitDirOf(at);
    const slot = { recycled, unsaved: existsSync(join(at, 'node_modules', 'unsaved')), pkg: readFileSync(join(at, 'node_modules', 'pkg', 'index.js'), 'utf8'), config: readFileSync(join(own, 'config.worktree'), 'utf8'), reflog: readFileSync(join(own, 'logs', 'HEAD'), 'utf8').includes('the task') };
    await pool.close();
    // Its `config.worktree` is made again from yours, empty where yours has none (`checkout-common.ts worktreeConfig`).
    expect(slot).toEqual({ recycled: true, unsaved: false, pkg: 'the repo’s own\n', config: '', reflog: false });
  });

  it('is refused, and left where it is, when its package-lock.json is not the base’s', async () => {
    const { pool, lease } = await finished({ 'package-lock.json': '{ "lockfileVersion": 3 }\n' });
    const scratch = spawnEnv(lease)['TMPDIR'] ?? '';
    expect(existsSync(scratch)).toBe(true);
    const recycled = await pool.recycle?.(lease.worktree);
    expect(existsSync(scratch)).toBe(false);
    const there = existsSync(join(lease.worktree.path, 'package-lock.json'));
    await pool.close();
    expect({ recycled, there }).toEqual({ recycled: false, there: true });
  });
});

describe('a task the daemon was killed in the middle of', () => {
  it('resumes in the checkout that daemon left, instead of on git refusing a branch it already has out', async () => {
    const { left, pool } = await restarted();
    // What the boot hands over off the board: the new pool has never heard of this task.
    pool.inherit(TASK, left);
    const again = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', from: left.branch, branch: 'feat/one' });
    const where = again.ok ? again.value.worktree.path : again.error;
    const work = existsSync(join(left.path, HALF_DONE)) ? readFileSync(join(left.path, HALF_DONE), 'utf8') : '';
    await pool.close();

    // Without it the acquire answered `fatal: 'briefy/task-1' is already used by worktree at …`, git's own words
    // on the row, and the work stayed in a directory nothing pointed at any more (2026-09-05).
    expect(where).toBe(left.path);
    expect(work).toBe(WORK);
  });

  // Front-door E4 (D18): the earlier daemon's worker may still run in that checkout — the row the restart paused does not
  // stop it. Before the fence the resume started a second worker there at once, beside the one still writing.
  it('starts no worker in that checkout while an earlier life still runs in it, and takes it up once that has gone', async () => {
    const still = ['an earlier worker still runs in its checkout (pid 4312 codex, started by 812)'];
    const asked: string[] = [];
    const { left, pool, spawned } = await restarted((checkout) => { asked.push(checkout); return Promise.resolve(still.shift() ?? null); });
    pool.inherit(TASK, left);
    const claim: Parameters<Pool['acquire']>[0] = { adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/one', fresh: false };
    const before = spawned.length;
    const refused = await pool.acquire(claim);
    const startedWhileHeld = spawned.length - before;
    const again = await pool.acquire(claim);
    const where = again.ok ? again.value.worktree.path : again.error;
    await pool.close();
    expect(refused.ok ? 'started' : refused.error).toBe('an earlier worker still runs in its checkout (pid 4312 codex, started by 812)');
    expect({ startedWhileHeld, where, asked: asked.length }).toEqual({ startedWhileHeld: 0, where: left.path, asked: 2 });
  });

  it('does not let the next daemon cut a spare over that checkout, however pids are handed back out', async () => {
    const { repo, left, pool } = await restarted();
    const work = existsSync(join(left.path, HALF_DONE));
    const listed = checkoutsOf(repo);
    await pool.close();

    // A spare cut over that path force-removes it: the commit survives on the branch, the uncommitted half does not.
    expect(work).toBe(true);
    // The checkout is still git's and still the one the task was left in. It is listed as `detached`, not as
    // being on its branch (1.40): a worker's HEAD is detached so that nothing it commits writes the developer's
    // ref store, and the branch is advanced onto those commits from outside the jail. What this case is about is
    // the *path* not being taken over, so that is what it asks — and the branch still being there is asked too,
    // because it is where the work would survive if the path were lost.
    expect(listed).toContain(left.path);
    expect(listed).toContain('detached');
    expect(execFileSync('git', ['-C', repo, 'branch', '--list', left.branch], { encoding: 'utf8' })).toContain(left.branch);
  });
});

describe('the warm pool', () => {
  it('reports an overlong scratch home without rejecting a refill or acquire', () => withHomeScratch(async () => {
    const original = paths.home;
    Object.defineProperty(paths, 'home', { value: join(original, 'long-'.repeat(16)) });
    const { pool, spawned, events } = await poolOn({ spareModel: () => MODEL });
    try {
      await pool.warm();
      expect(events).toContainEqual(expect.objectContaining({ type: 'pool.state', state: 'empty' }));
      const got = await pool.acquire({ adapter: 'codex', taskId: TASK, mode: 'implement', branch: 'feat/scratch-failure' });
      expect(got.ok ? 'started' : got.error).toContain('set BRIEFY_HOME to a shorter directory');
      expect(spawned).toEqual([]);
    } finally {
      await pool.close();
      Object.defineProperty(paths, 'home', { value: original });
    }
  }));

  it.each([
    { warm: true, mode: 'review', answer: undefined, readOnly: true },
    { warm: false, mode: 'review', answer: undefined, readOnly: true },
    { warm: true, mode: 'investigate', answer: true, readOnly: true },
    { warm: false, mode: 'investigate', answer: true, readOnly: true },
    { warm: true, mode: 'investigate', answer: undefined, readOnly: false },
    { warm: false, mode: 'investigate', answer: undefined, readOnly: false },
  ] as const)('starts warm=$warm $mode answer=$answer with its expected write boundary', async ({ warm, mode, answer, readOnly }) => {
    const { pool } = await poolOn({ spareModel: () => MODEL, jail: 'seatbelt' });
    try {
      if (warm) await pool.warm();
      const request = { adapter: 'codex', taskId: '1', mode, ...(answer === undefined ? {} : { answer }), model: MODEL, branch: 'feat/reader' } as const;
      let got = await pool.acquire(request);
      for (const phase of ['acquired', 'rotated', 'reacquired'] as const) {
        if (!got.ok) throw new Error(`${phase}: ${got.error}`);
        expect(got.value.mode).toBe(mode);
        expectWriteBoundary(got.value, { readOnly });
        if (phase === 'acquired') got = await pool.rotate(got.value, null);
        else if (phase === 'rotated') {
          await pool.park(got.value);
          got = await pool.acquire({ ...request, fresh: false });
        }
      }
    } finally {
      await pool.close();
    }
  });

  it('starts a job answered from its own text without tools, never on a spare that has them, and keeps that on a rotation', async () => {
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL });
    try {
      await pool.warm();
      const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'review', textOnly: true, model: MODEL, branch: 'feat/reader' });
      if (!got.ok) throw new Error(got.error);
      await pool.rotate(got.value, null);
      expect(spawned.filter((s) => s.textOnly === true)).toHaveLength(2);
    } finally { await pool.close(); }
  });

  it('keeps the spare when it was warmed on the model the task asks for — that identity is the 0 ms', async () => {
    const kept = await takes(() => MODEL);
    expect(kept.warmedOn).toBe(MODEL);
    expect(kept.reused).toBe(true);
  });

  it('keeps no spare for a CLI that only ever opens rooms (rooms P3)', async () => {
    const { pool, spawned } = await poolOn({ spareModel: () => null, roomOnly: true });
    await pool.warm();
    expect(spawned).toEqual([]);
    await pool.close();
  });

  it('throws the spare away when it was warmed without one, which every task would pay once a role names a model', async () => {
    const lost = await takes(() => null);
    expect(lost.warmedOn).toBeNull();
    expect(lost.reused).toBe(false);
    // Closed unused, and a second worker booted on the task's own model: two boots to start one task.
    expect(lost.ran).toContain(MODEL);
  });

  it('respawns a spare warmed before /context changed, so the task gets today\'s servers (owner, 2026-10-01)', async () => {
    let servers = [{ name: 'code', command: ['index-server'], url: '' }];
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL, context: () => servers });
    await pool.warm();
    servers = [...servers, { name: 'hosted', command: [], url: 'https://context.example/mcp' }];
    const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/context' });
    expect(got.ok && got.value.worker.id === spawned[0]?.id).toBe(false);
    expect(spawned[0]?.context).toEqual(['code']);
    expect(spawned[1]?.context).toEqual(['code', 'hosted']);
    await pool.close();
  });

  it('respawns a spare booted beside other rules than its task is told, and keeps one booted beside the same', async () => {
    // One spare is warmed for each claim and none after it, so a spawn counted is the claim's own.
    let size = 1;
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL, size: () => size, rules: (taskId) => (taskId === '2' ? 'the user’s own rules' : 'every rule') });
    const spawnsFor = async (taskId: string): Promise<number> => {
      size = 1;
      await pool.warm();
      size = 0;
      const before = spawned.length;
      expect((await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `feat/rules-${taskId}` })).ok).toBe(true);
      return spawned.length - before;
    };
    expect([await spawnsFor('1'), await spawnsFor('2')]).toEqual([0, 1]);
    await pool.close();
  });

  it('starts a goal’s task on a spare’s checkout with its goal’s files folder, and gives a task of no goal the spare as it is', async () => {
    let size = 1;
    const files = await tempDir(), { pool, spawned } = await poolOn({ spareModel: () => MODEL, size: () => size, goalFiles: (taskId) => (taskId === '2' ? files : null) });
    const claimed = async (taskId: string) => {
      size = 1;
      await pool.warm();
      size = 0;
      const spare = spawned.at(-1), before = spawned.length, got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `feat/goal-files-${taskId}` });
      const worker = spawned.find((one) => got.ok && one.id === got.value.worker.id);
      return { spawns: spawned.length - before, folder: worker?.env['BRIEFY_GOAL_FILES'], onItsCheckout: worker?.env['TMPDIR'] === spare?.env['TMPDIR'] };
    };
    try {
      expect(await claimed('1')).toEqual({ spawns: 0, folder: undefined, onItsCheckout: true });
      expect(await claimed('2')).toEqual({ spawns: 1, folder: files, onItsCheckout: true });
    } finally { await pool.close(); }
  });

  it('gives a task its own context servers, and respawns a spare warmed with others', async () => {
    const [code, theirs] = [{ name: 'code', command: ['index-server'], url: '' }, { name: 'theirs', command: ['own-index'], url: '', here: true as const }];
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL, context: (taskId) => (taskId === '1' ? [theirs] : [code, theirs]) });
    const taken = async (taskId: string): Promise<string> => {
      await pool.warm();
      const got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `feat/servers-${taskId}` });
      return got.ok ? got.value.worker.id : got.error;
    };
    await pool.warm();
    const spare = spawned[0], own = await taken('1');
    expect([own === spare?.id, spare?.context, spawned.find((w) => w.id === own)?.context]).toEqual([false, ['code', 'theirs'], ['theirs']]);
    // Any other task takes a spare as it was warmed.
    const before = (await pool.warm(), spawned.length), other = await taken('2');
    expect(spawned.slice(0, before).find((w) => w.id === other)?.context).toEqual(['code', 'theirs']);
    await pool.close();
  });

  it('respawns a spare started before your setup changed, and keeps one started with today’s', async () => {
    let setup = 'one skill';
    const { pool, spawned } = await poolOn({ spareModel: () => MODEL, given: { setup: () => Promise.resolve(setup) } });
    const takenBy = async (taskId: string): Promise<string | false> => {
      await pool.warm();
      if (taskId === '2') setup = 'two skills';
      const got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `feat/setup-${taskId}` });
      return got.ok && got.value.worker.id;
    };
    expect(await takenBy('1')).toBe(spawned[0]?.id);
    const second = await takenBy('2');
    expect(spawned[1]?.id).toBeDefined();
    expect(second).not.toBe(spawned[1]?.id);
    await pool.close();
  });

  it('respawns a spare warmed on another binary than the last model refresh picked, and keeps one on today’s (row 63)', async () => {
    let bin = '/sdk/vendor/bin/codex';
    const retiring = Promise.withResolvers<undefined>();
    const { pool, spawned, closed, events, holdClose } = await poolOn({ spareModel: () => MODEL, bin: () => bin, onClose: () => { retiring.resolve(undefined); } });
    let letClose: (() => void) | undefined, acquiring: ReturnType<Pool['acquire']> | undefined;
    try {
      await pool.warm();
      expect(spawned).toHaveLength(1);
      const kept = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/same-bin' });
      expect(kept.ok && kept.value.worker.id).toBe(spawned[0]?.id);
      expect(closed).toEqual([]);
      await pool.warm();
      expect(spawned).toHaveLength(2);
      const stale = spawned[1];
      if (stale === undefined) throw new Error('no warm spare');
      letClose = holdClose(stale.id);
      bin = '/home/dev/bin/codex';
      acquiring = pool.acquire({ adapter: 'codex', taskId: '2', mode: 'implement', model: MODEL, branch: 'feat/new-bin' });
      await retiring.promise;
      // A blocked respawn must keep its place ahead of the claim's background refill.
      expect(events.filter((e) => e.type === 'pool.state' && e.state === 'warming')).toHaveLength(2);
      expect(spawned).toHaveLength(2);
      expect(closed).toEqual([stale.id]);
      letClose();
      const moved = await acquiring;
      expect(moved.ok && moved.value.worker.id).toBe(spawned[2]?.id);
      expect(moved.ok && moved.value.bin).toBe(bin);
      await pool.warm();
      expect(spawned).toHaveLength(4);
      expect(pool.spares('codex')).toBe(1);
      expect(closed).toEqual([stale.id]);
    } finally { letClose?.(); await acquiring; await pool.close(); }
  });

  it('moves a spare cut before a merge onto the HEAD the task forks from — never the old tree under the new base', async () => {
    const { repo, pool } = await warmOn();
    writeFileSync(join(repo, 'landed.txt'), 'merged after the spare booted\n');
    execFileSync('git', ['-C', repo, 'add', 'landed.txt']);
    execFileSync('git', ['-C', repo, 'commit', '-qm', 'landed']);
    const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/after-merge' });
    if (!got.ok) throw new Error(got.error);
    expect(got.value.worktree.base).toBe(head);
    expect(existsSync(join(got.value.worktree.path, 'landed.txt'))).toBe(true);
    await pool.close();
  });
});

describe('whose work a worker runs', () => {
  afterEach(() => { holdSettings({}); });
  const OWN = '1';
  /** What an open worker starts with, on a git taken to ask at a push. */
  const OPEN: NonNullable<PoolOptions['open']> = { ...openLaunch, way: () => Promise.resolve(ok('config')), others: () => Promise.resolve([]) };
  const LOOK = { tool: 'Bash', input: { command: 'ls' }, what: 'run: ls', blastRadius: 'the worktree', reversible: true };
  /** The terminal every line was typed in. */
  const HELD = 'only-the-terminal-holds-this', TERMINAL = terminalWith({ DEPLOY_TOKEN: HELD, JAVA_HOME: '/opt/jdk' });
  /** A repo whose user opens their own work, and a pool over it that knows task 1 as theirs. */
  const ownOn = async (o: Omit<Parameters<typeof poolOn>[0], 'spareModel' | 'on'> = {}) => {
    const repo = await tempRepo();
    holdSettings({ [repo]: { ownWork: 'open' } });
    return { repo, ...await poolOn({ spareModel: () => MODEL, on: repo, jail: 'seatbelt', mayOpen: '/bin/sh', open: OPEN, traced: (id) => id === OWN, terminalOf: () => TERMINAL, ...o }) };
  };
  const start = async (pool: Pool, taskId: string, more: Partial<Parameters<Pool['acquire']>[0]> = {}): Promise<Leased> => {
    const got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', model: MODEL, branch: `feat/own-${taskId}`, ...more });
    if (!got.ok) throw new Error(got.error);
    return got.value;
  };
  const kind = (l: Leased): readonly [JailBackend, boolean] => [l.jail.backend, l.open === true];

  it('opens the user’s own work alone, offers a run outside to the other alone, and tells the gate which of its workers is open', async () => {
    const { pool, spawned, askedBy } = await ownOn();
    try {
      const leases = [await start(pool, OWN), await start(pool, '2')];
      expect(leases.map(kind)).toEqual([['off', true], ['seatbelt', false]]);
      expect(leases.map((l) => spawned.find((s) => s.id === l.worker.id)?.outside)).toEqual([false, true]);
      for (const l of leases) await spawned.find((s) => s.id === l.worker.id)?.asks(LOOK);
      expect(askedBy.map((ref) => [ref.taskId, ref.open])).toEqual([[OWN, true], ['2', undefined]]);
    } finally { await pool.close(); }
  });

  it('starts and tells an open worker the dial as manual until the user sets it at this machine, and any other as it stands', async () => {
    let here = false;
    const { pool, spawned, told } = await ownOn({ profile: 'full-auto', dialledHere: () => here, size: () => 0 });
    try {
      const ids = [(await start(pool, OWN)).worker.id, (await start(pool, '2')).worker.id];
      expect(ids.map((id) => spawned.find((s) => s.id === id)?.profile)).toEqual(['manual', 'full-auto']);
      const said = (dial: Profile): readonly string[] => { told.length = 0; pool.dial(dial); return ids.flatMap((id) => told.filter((line) => line.startsWith(`${id}:`)).map((line) => line.slice(id.length + 1))); };
      expect([said('full-auto'), said('plan')]).toEqual([['manual', 'full-auto'], ['plan', 'plan']]);
      here = true;
      expect(said('full-auto')).toEqual(['full-auto', 'full-auto']);
    } finally { await pool.close(); }
  });

  it.each([[true, 2], [false, 1]] as const)('asks again for a call answered while its worker was parked in the sandbox, where the one after it is open: %s', async (opened, times) => {
    let own = false;
    const decision = Promise.withResolvers<Decision>(), { pool, spawned, askedBy } = await ownOn({ traced: (id) => own || id === '2', size: () => 0, parkAfterMs: 0, decision: decision.promise });
    try {
      // A task that comes back goes by the last reading of git, which one that opened has made.
      await start(pool, '2');
      const lease = await start(pool, OWN);
      void spawned.at(-1)?.asks(LOOK);
      expect(await until(() => pool.parked(lease) !== null, 5_000)).toBe(true);
      const parked = pool.parked(lease);
      decision.resolve('allow');
      await parked?.answered;
      own = opened;
      const next = await parked?.resume();
      expect(next?.ok === true && next.value.lease.open === true).toBe(opened);
      await spawned.at(-1)?.asks(LOOK);
      expect(askedBy).toHaveLength(times);
    } finally { await pool.close(); }
  });

  it.each([[OWN, true], ['2', undefined]] as const)('asks for a repo’s first commit as the worker of task %s that needs it would ask', async (taskId, open) => {
    const empty = await tempDir();
    execFileSync('git', ['init', '-q', empty]);
    writeFileSync(join(empty, 'notes.md'), 'mine\n');
    holdSettings({ [empty]: { ownWork: 'open' } });
    const { pool, askedBy } = await poolOn({ spareModel: () => MODEL, on: empty, jail: 'seatbelt', mayOpen: '/bin/sh', open: OPEN, traced: (id) => id === OWN, size: () => 0 });
    try {
      await start(pool, taskId);
      expect(askedBy.map((ref) => [ref.workerId, ref.open])).toEqual([['briefy', open]]);
    } finally { await pool.close(); }
  });

  it('opens nothing where the pool is told of nobody’s work, or the user keeps theirs in the sandbox', async () => {
    const untold = await poolOn({ spareModel: () => MODEL, jail: 'seatbelt', mayOpen: '/bin/sh', open: OPEN }), kept = await ownOn();
    try {
      holdSettings({ '': { ownWork: 'open' } });
      expect(kind(await start(untold.pool, OWN))).toEqual(['seatbelt', false]);
      holdSettings({ '': { ownWork: 'sandbox' } });
      expect(kind(await start(kept.pool, OWN))).toEqual(['seatbelt', false]);
    } finally { await untold.pool.close(); await kept.pool.close(); }
  });

  it('starts every spare in the sandbox, serves other work with it, and starts the user’s own on the same checkout', async () => {
    const { pool, spawned, closed } = await ownOn();
    try {
      await pool.warm();
      const other = await start(pool, '2');
      expect([other.worker.id, ...kind(other)]).toEqual([spawned[0]?.id, 'seatbelt', false]);
      await pool.warm();
      const spare = spawned[1];
      const own = await start(pool, OWN);
      expect(kind(own)).toEqual(['off', true]);
      expect(own.worker.id).not.toBe(spare?.id);
      expect(closed).toEqual([spare?.id]);
    } finally { await pool.close(); }
  });

  it('sandboxes a worker whose adapter does not say it may open, a review and an answer, though the work is the user’s own', async () => {
    const held = await poolOn({ spareModel: () => MODEL, jail: 'seatbelt', open: OPEN, traced: () => true }), { pool } = await ownOn({ traced: () => true });
    try {
      holdSettings({ '': { ownWork: 'open' } });
      const leases = [await start(held.pool, OWN), await start(pool, OWN, { mode: 'review' }), await start(pool, '2', { mode: 'investigate', answer: true }), await start(pool, '3', { mode: 'investigate' })];
      expect(leases.map(kind)).toEqual([['seatbelt', false], ['seatbelt', false], ['seatbelt', false], ['off', true]]);
    } finally { await held.pool.close(); await pool.close(); }
  });

  it.each([['before its checkout is cut', 0], ['as its worker is about to start', 1]] as const)('starts no worker beside what a session of its task left running with no sandbox, found %s, and starts it in that checkout once it is gone', async (_when, unseen) => {
    const held: string[] = []; let looks = 0, left: Result<readonly owned.Held[], string> = err('ps is gone');
    const table = vi.spyOn(owned, 'sessionTable').mockImplementation(() => Promise.resolve(left));
    const { pool, spawned } = await poolOn({ spareModel: () => null, size: () => 0, held: (id, line) => { held.push(`${id} ${line}`); }, shared: () => true, restsOn: (id, on) => id === on, sessions: { sessionOpens: () => ok(undefined), sessionEnded: () => ok(undefined), sessionsOpened: () => ok(new Set(looks++ < unseen ? [] : ['1'])) } });
    try {
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
      const starts = pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/one' });
      expect(await until(() => held.length === 1, 10_000)).toBe(true);
      expect([held, spawned.length]).toEqual([[expect.stringMatching(/^1 .*ps is gone; the work starts once it is gone, and Briefy keeps trying$/u)], 0]);
      left = ok([]);
      vi.advanceTimersByTime(KILL.leftoverRetryMs);
      const got = await starts;
      expect(got.ok && got.value.worktree.branch).toBe('feat/one');
      expect(spawned).toHaveLength(1);
    } finally { vi.useRealTimers(); table.mockRestore(); await pool.close(); }
  });

  it('decides how a task that takes a warm checkout starts only after the wait before it, and keeps nothing of it sandboxed until then', async () => {
    let looks = 0;
    const kept: unknown[] = [], sessions = { sessionOpens: () => ok(undefined), sessionEnded: () => ok(undefined), sessionsOpened: () => { looks += 1; return ok(new Set<string>()); } };
    // Its row counts as sandboxed until the look that ends the wait at the warm checkout: the first is before the claim.
    const { pool } = await ownOn({ sessions, shared: () => true, restsOn: (id, on) => id === on, ranSandboxed: () => looks < 2, started: (taskId, as) => { kept.push([taskId, as]); } });
    try {
      await pool.warm();
      expect(kind(await start(pool, OWN))).toEqual(['off', true]);
      expect(kept).toEqual([[OWN, 'open']]);
    } finally { await pool.close(); }
  });

  it('asks again whose work it is at each start of a task', async () => {
    let own = true;
    const { pool } = await ownOn({ traced: () => own });
    try {
      const first = await start(pool, OWN);
      own = false;
      const next = await pool.rotate(first, null);
      expect([kind(first), next.ok && kind(next.value)]).toEqual([['off', true], ['seatbelt', false]]);
    } finally { await pool.close(); }
  });

  onHost('closes the open workers of work that is no longer the user’s own, refuses what they ask after it, and runs its checks in the sandbox', async () => {
    const own = new Set([OWN, '3']), movers = new Set<Mover>(), { pool, spawned, closed, events, askedBy, alive } = await ownOn({ process: 'real', size: () => 0, movers, traced: (id) => own.has(id), restsOn: (id, on) => id === on });
    try {
      const [gone, other, kept] = [await start(pool, OWN), await start(pool, '2'), await start(pool, '3')], asks = (l: Leased): Spawned | undefined => spawned.find((s) => s.id === l.worker.id);
      const checks = gone.jail.forChecks(), before = checks.backend;
      expect(alive()).toBe(3);
      own.delete(OWN);
      expect(moveAll(movers).open(OWN, (id) => `#${id} moved`)).toEqual([OWN]);
      expect([asks(gone), asks(other), asks(kept)].map((s) => s?.forbid('Bash', { command: 'ls' }))).toEqual([MOVED_CALL, null, null]);
      expect([await asks(gone)?.asks(LOOK), askedBy]).toEqual([{ refused: MOVED_CALL }, []]);
      expect([before, checks.backend, kept.jail.forChecks().backend]).toEqual(['off', 'seatbelt', 'off']);
      expect(await until(() => alive() === 2, 10_000)).toBe(true);
      const next = await pool.rotate(gone, null);
      expect([next.ok && kind(next.value), closed]).toEqual([['seatbelt', false], [gone.worker.id]]);
      expect(events.flatMap((e) => (e.type === 'task.alert' ? [[e.taskId, e.detail]] : []))).toEqual([[OWN, `#${OWN} moved`]]);
    } finally { await pool.close(); }
    expect(movers.size).toBe(0);
  });

  it('runs the checks of an open worker with the terminal’s environment, and with a check’s own once its work is no longer the user’s own', async () => {
    const own = new Set([OWN]), movers = new Set<Mover>(), { pool } = await ownOn({ movers, traced: (id) => own.has(id), restsOn: () => true });
    try {
      const l = await start(pool, OWN), other = await start(pool, '2'), checks = l.jail.forChecks(), given = (jail: Jail) => [jail.opened?.terminal, jail.wrap('/bin/true', []).opened?.terminal];
      expect([given(checks), given(other.jail.forChecks())]).toEqual([[TERMINAL, TERMINAL], [undefined, undefined]]);
      const ran = await runCheck(l.worktree.path, checks.wrap('/bin/sh', ['-c', 'echo "$JAVA_HOME $CI"']), { ms: 60_000 });
      expect(ran.stdout).toBe('/opt/jdk 1\n');
      const waiting = checks.wrap('/bin/true', []);
      own.clear();
      moveAll(movers).open(OWN, () => 'moved');
      expect([given(checks), waiting.opened?.terminal, waiting.now?.().opened]).toEqual([[undefined, undefined], TERMINAL, undefined]);
    } finally { await pool.close(); }
  });

  it('says yes for the user in a session whose CLI takes it, only on full-auto and once that was set at this machine', async () => {
    let here = false;
    const rooms: RoomSpawn[] = [], capability = capabilityNamed('codex', 'plan', [MODEL]), scripted = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); }, capability);
    const opens = (s: SpawnOptions, room: RoomSpawn): Worker => { rooms.push(room); return { ...scripted.spawn(s), open: () => true }; };
    const holder = vi.spyOn(keeper, 'residentWorker').mockImplementation((_adapter, s, at) => opens(s, at.room));
    const door = { ...standInDoor(await tempDir(), capability), resident: true as const, own: () => Promise.reject(new Error('its holder reads this')), reads: { callsIn: () => [], takesYes: true as const }, open: opens };
    const { pool } = await ownOn({ profile: 'full-auto', dialledHere: () => here, size: () => 0, sessions: { sessionOpens: () => ok(undefined), sessionEnded: () => ok(undefined), sessionsOpened: () => ok(new Set()) } });
    try {
      await start(pool, OWN, { room: { door, spawn: { session: 'room-session', resume: false, cli: { file: '/stand-in', version: '1', note: '' }, told: () => undefined, token: null } } });
      const said = () => rooms[0]?.asks?.({ tool: 'Bash', input: {}, id: 'c-1', log: '', cwd: '' });
      expect(await said()).toBeNull();
      here = true;
      expect(await said()).toEqual({ allowed: true });
    } finally { await pool.close(); holder.mockRestore(); }
  });

  it('counts a session and its checks as sandboxed until its holder has answered, and lets both run open once it says so', async () => {
    let open = false;
    const kept: unknown[] = [], asks: SpawnOptions['onPermission'][] = [], rooms: RoomSpawn[] = [], capability = capabilityNamed('codex', 'plan', [MODEL]);
    const scripted = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); }, capability);
    const opens = (s: SpawnOptions, room: RoomSpawn): Worker => { asks.push(s.onPermission); rooms.push(room); return { ...scripted.spawn(s), open: () => open }; };
    const holder = vi.spyOn(keeper, 'residentWorker').mockImplementation((_adapter, s, at) => opens(s, at.room));
    const door = { ...standInDoor(await tempDir(), capability), resident: true as const, own: () => Promise.reject(new Error('its holder reads this')), open: opens };
    const { pool, askedBy } = await ownOn({ size: () => 0, started: (taskId, as) => { kept.push([taskId, as]); }, sessions: { sessionOpens: () => ok(undefined), sessionEnded: () => ok(undefined), sessionsOpened: () => ok(new Set()) } });
    try {
      const l = await start(pool, OWN, { room: { door, spawn: { session: 'room-session', resume: false, cli: { file: '/stand-in', version: '1', note: '' }, told: () => undefined, token: null } } });
      const checks = l.jail.forChecks(), waiting = checks.wrap('/bin/sh', ['-c', 'echo "$JAVA_HOME"']), given = () => [checks.backend, checks.opened?.terminal, waiting.now?.().opened?.terminal];
      await asks[0]?.(LOOK);
      expect([given(), waiting.opened, askedBy.map((ref) => ref.open), kept]).toEqual([['seatbelt', undefined, undefined], undefined, [undefined], []]);
      open = true;
      rooms[0]?.open?.runs?.(true);
      await asks[0]?.(LOOK);
      expect([given(), askedBy.map((ref) => ref.open), kept, l.leaves?.signal.aborted]).toEqual([['off', TERMINAL, TERMINAL], [undefined, true], [[OWN, 'open']], false]);
      expect((await runCheck(l.worktree.path, waiting, { ms: 60_000 })).stdout).toBe('/opt/jdk\n');
    } finally { await pool.close(); holder.mockRestore(); }
  });

  it.each([['allow', 0, 'main'], ['deny', 1, '']] as const)('asks at a push a check of an open worker makes, as that worker’s: %s', async (answer, exit, branches) => {
    const { pool, askedBy } = await ownOn({ answer }), remote = await tempDir();
    gitIn(remote, ['init', '-q', '--bare']);
    try {
      const own = await start(pool, OWN), push = `git push ${JSON.stringify(remote)} HEAD:refs/heads/main`;
      const ran = await runCheck(own.worktree.path, own.jail.forChecks().wrap('/bin/sh', ['-c', push]), { ms: 60_000 });
      expect([ran.exit, askedBy.map((ref) => [ref.taskId, ref.open])]).toEqual([exit, [[OWN, true]]]);
      expect(gitIn(remote, ['branch', '--format=%(refname:short)'])).toBe(branches);
    } finally { await pool.close(); }
  });

  it('keeps no secret of the terminal that a check of an open worker prints', async () => {
    const { pool } = await ownOn();
    useKeptOut([{ said: 'the value of DEPLOY_TOKEN', value: HELD }]);
    try {
      const own = await start(pool, OWN), ran = await runCheck(own.worktree.path, own.jail.forChecks().wrap('/bin/sh', ['-c', 'echo "$DEPLOY_TOKEN"; echo "$DEPLOY_TOKEN" >&2']), { ms: 60_000 });
      expect([ran.stdout, ran.stderr]).toEqual(['[secret hidden]\n', '[secret hidden]\n']);
    } finally { useKeptOut([]); await pool.close(); }
  });

  it('is not open for any of it where BRIEFY_JAIL=off runs every worker unconfined', async () => {
    const { pool, spawned } = await ownOn({ jail: 'off' });
    try {
      expect([kind(await start(pool, OWN)), kind(await start(pool, '2'))]).toEqual([['off', false], ['off', false]]);
      expect(spawned.filter((s) => s.asYou !== undefined)).toEqual([]);
    } finally { await pool.close(); }
  });

  it('has a push an open worker’s script makes asked of the gate as that worker’s, and gives a sandboxed one no such launch', async () => {
    const { pool, spawned, askedBy } = await ownOn();
    const remote = await tempDir();
    gitIn(remote, ['init', '-q', '--bare']);
    try {
      const [own, other] = [await start(pool, OWN), await start(pool, '2')];
      const of = (l: Leased): Spawned | undefined => spawned.find((s) => s.id === l.worker.id);
      expect(of(other)?.asYou).toBeUndefined();
      const begun = await of(own)?.asYou?.start({});
      if (begun === undefined) throw new Error('the open worker was given no launch');
      writeFileSync(join(own.worktree.path, 'ship.sh'), `git push ${JSON.stringify(remote)} HEAD:refs/heads/main\n`);
      const ran = await runCommand(own.worktree.path, 'sh ship.sh', own.jail, { env: { ...envOf(spawned, own.worker.id), ...begun.env } });
      begun.done();
      expect([ran.ok, askedBy.map((ref) => [ref.taskId, ref.open])]).toEqual([true, [[OWN, true]]]);
      expect(gitIn(remote, ['branch', '--format=%(refname:short)'])).toBe('main');
    } finally { await pool.close(); }
  });

  onHost('sends a sandboxed worker through the proxy, and an open one past it with no host asked about', async () => {
    const proxy = createEgress(() => Promise.resolve(false));
    await proxy.listening?.();
    const { pool, spawned } = await ownOn({ egress: proxy });
    try {
      const leases = [await start(pool, OWN), await start(pool, '2')];
      const given = leases.map((l) => { const s = spawned.find((each) => each.id === l.worker.id); return [l.jail.net, Object.keys(s?.env ?? {}).filter((name) => /proxy/iu.test(name)).length > 0, s?.allowHost !== undefined]; });
      expect(given).toEqual([['https', false, false], ['proxied', true, true]]);
    } finally { await pool.close(); proxy.close?.(); }
  });

  const notesIn = (events: readonly Stamped[]): (readonly [string, string])[] => events.flatMap((e) => (e.type === 'task.alert' ? [[e.taskId, e.detail] as const] : []));

  it('keeps the user’s own work in the sandbox where git asks at no push, and says so once on its row', async () => {
    const { pool, spawned, events } = await ownOn({ open: { ...OPEN, way: () => Promise.resolve(err('this git asks at no push')) } });
    try {
      await pool.warm();
      const first = await start(pool, OWN);
      // The spare is taken as it is: no spawn of its own carries the note.
      expect([first.worker.id, ...kind(first)]).toEqual([spawned[0]?.id, 'seatbelt', false]);
      const next = await pool.rotate(first, null);
      expect(next.ok && kind(next.value)).toEqual(['seatbelt', false]);
      expect(spawned.filter((s) => s.asYou !== undefined)).toEqual([]);
      expect(notesIn(events)).toEqual([[OWN, 'This task runs in Briefy’s sandbox: this git asks at no push']]);
    } finally { await pool.close(); }
  });

  it('says on its row why a task begun before the user opened their work rotates into the sandbox, and opens its next claim', async () => {
    const { repo, pool, events } = await ownOn();
    try {
      holdSettings({ '': { ownWork: 'sandbox' } });
      const first = await start(pool, OWN);
      expect(notesIn(events)).toEqual([]);
      holdSettings({ [repo]: { ownWork: 'open' } });
      const next = await pool.rotate(first, null);
      if (!next.ok) throw new Error(next.error);
      expect(kind(next.value)).toEqual(['seatbelt', false]);
      expect(notesIn(events)).toEqual([[OWN, expect.stringContaining('is read as a task starts')]]);
      await pool.park(next.value);
      expect(kind(await start(pool, OWN))).toEqual(['off', true]);
    } finally { await pool.close(); }
  });

  it('reads git in the shell of the CLI an open worker is switched to, before the next one starts', async () => {
    const asked: string[] = [], open: typeof OPEN = { ...OPEN, way: (_git, { each }) => { asked.push(...each.map(({ shell }) => shell)); return Promise.resolve(ok('config')); } };
    const { pool, events } = await ownOn({ alsoOpens: '$SHELL', open });
    try {
      const first = await start(pool, OWN), before = [...new Set(asked)], next = await pool.rotate(first, 'claude-code');
      if (!next.ok) throw new Error(next.error);
      expect([before, new Set(asked), kind(first), kind(next.value), notesIn(events)]).toEqual([['/bin/sh'], new Set(['/bin/sh', '$SHELL']), ['off', true], ['off', true], []]);
    } finally { await pool.close(); }
  });

  it('starts an open worker, and the next one of its task, in the environment of the terminal, which no event and no sandboxed worker holds', async () => {
    const { pool, spawned, events } = await ownOn();
    try {
      const own = await start(pool, OWN), other = await start(pool, '2'), next = await pool.rotate(own, null);
      if (!next.ok) throw new Error(next.error);
      const held = [own, next.value].map((l) => { const { DEPLOY_TOKEN, JAVA_HOME, PATH } = envOf(spawned, l.worker.id); return [DEPLOY_TOKEN, JAVA_HOME, PATH]; });
      expect(held).toEqual(Array(2).fill([HELD, '/opt/jdk', process.env['PATH']]));
      expect(JSON.stringify(envOf(spawned, other.worker.id))).not.toContain(HELD);
      expect(notesIn(events)).toEqual([]);
      expect(JSON.stringify([events, own.jail.wrapWorker('/bin/true', []), own.context])).not.toContain(HELD);
    } finally { await pool.close(); }
  });

  it('opens the user’s work without the terminal’s environment where none is held, with a worker’s own, and says so once on its row', async () => {
    const { pool, spawned, events } = await ownOn({ terminalOf: () => undefined });
    vi.stubEnv('DEPLOY_TOKEN', HELD);
    vi.stubEnv('JAVA_HOME', '/opt/jdk');
    try {
      const own = await start(pool, OWN), next = await pool.rotate(own, null);
      if (!next.ok) throw new Error(next.error);
      expect([kind(own), kind(next.value)]).toEqual([['off', true], ['off', true]]);
      expect(envOf(spawned, own.worker.id)).toMatchObject(Object.fromEntries(Object.entries(workerEnv()).filter(([name]) => ['HOME', 'USER', 'LANG'].includes(name))));
      expect(envOf(spawned, own.worker.id)).toMatchObject({ JAVA_HOME: '/opt/jdk' });
      expect(JSON.stringify(envOf(spawned, own.worker.id))).not.toContain(HELD);
      expect(notesIn(events)).toEqual([[OWN, expect.stringContaining('The environment of the terminal this task was typed in is not available')]]);
    } finally { await pool.close(); }
  });

  it('gives a sandboxed worker the same profile and environment whether or not the user opens their own work', async () => {
    const { pool, spawned } = await ownOn();
    /** What a start hands its process, but for the names each start makes anew: its id and its leg's mark. */
    const handed = (l: Leased): string => {
      const env = Object.fromEntries(Object.entries(envOf(spawned, l.worker.id)).filter(([name]) => name !== OWNER));
      return JSON.stringify([l.jail.wrapWorker('/bin/true', []), l.jail.forChecks().wrap('/bin/true', []), env]).replaceAll(l.worker.id, 'WORKER');
    };
    try {
      const opened = await start(pool, '2');
      holdSettings({ '': { ownWork: 'sandbox' } });
      const unset = await pool.rotate(opened, null);
      if (!unset.ok) throw new Error(unset.error);
      expect(kind(unset.value)).toEqual(['seatbelt', false]);
      expect(handed(opened)).toBe(handed(unset.value));
    } finally { await pool.close(); }
  });

  it('opens after a restart only the work whose row keeps that the user typed it', async () => {
    const store = seedStore([]), before = ownWorkIn(() => store, () => undefined), { asPerson } = before;
    const filed = (origin: Parameters<typeof store.addTaskFrom>[0]): string => {
      const id = store.addTaskFrom(origin, 'tidy the parser', 'implement');
      if (!id.ok) throw id.error;
      return id.value;
    };
    const kept = filed(asPerson({ kind: 'typed', ref: 't1' })), unkept = filed({ kind: 'typed', ref: 't1' });
    expect([kept, unkept].map(before.traced)).toEqual([true, false]);
    const { pool } = await ownOn({ traced: ownWorkIn(() => store, () => undefined).traced });
    try {
      expect([kind(await start(pool, kept)), kind(await start(pool, unkept))]).toEqual([['off', true], ['seatbelt', false]]);
    } finally { await pool.close(); store.close(); }
  });
});

// §4: the dial is one fact. Every worker is spawned in the position the developer is on, and every worker the
// pool holds — spare or leased — is told when it moves, so a running CLI's own status line follows `/mode` on
// its next redraw with no respawn.
describe('the dial reaches every worker', () => {
  /** A pool on `full-auto` with a spare warmed, one task taken, and the refill behind it settled: two workers,
   *  which is what makes "every worker the pool holds" mean anything. */
  const busy = async (): Promise<PoolStand> => {
    const stand = await poolOn({ spareModel: () => MODEL, profile: 'full-auto' });
    await stand.pool.warm();
    await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/one' });
    // The refill behind the claim is already booting the next spare, and a boot in flight counts: wait for it.
    await until(() => stand.pool.spares('codex') === 1, 10_000);
    return stand;
  };

  it('spawns every worker in the position the dial is on', async () => {
    const { pool, spawned } = await busy();
    try {
      expect(spawned.length).toBeGreaterThan(1);
      expect(new Set(spawned.map((w) => w.profile))).toEqual(new Set(['full-auto']));
      const [claimed, spare] = spawned;
      const owned = toolsOf(pool, claimed);
      expect(owned.tools.map((t) => t.name)).toEqual(['browser']);
      expect(owned.turn).toEqual(expect.any(String));
      expect(toolsOf(pool, spare).turn).toBeNull();
    } finally { await pool.close(); }
    for (const worker of spawned) expect(pool.toolDoor?.door(worker.toolOwner)).toBeNull();
  });

  it('tells the spare as well as the worker on a task — a spare claimed later would carry the old word for life', async () => {
    const { pool, told } = await busy();
    told.length = 0;
    pool.dial('manual');
    await pool.close();
    expect(told.length).toBeGreaterThan(1);
    expect(told.every((line) => line.endsWith(':manual'))).toBe(true);
  });
});

// P15: the idle cost of a daemon is its spares, and they were counted per repo. Every pool below shares one
// warmth, the way every attachment on a daemon does (`harness/boot.ts`).
describe('spares belong to the daemon, not to each repo', () => {
  const ADAPTER = 'codex';
  const SPARES_WAIT_MS = 10_000;
  /** Workers alive right now that no task holds: booted, idle, costing a process each. */
  const idle = (stands: readonly PoolStand[]): number => stands.reduce((sum, st) => sum + st.pool.spares(ADAPTER), 0);
  /** `want` spares across the stands, and no worker alive beyond them and the `onTasks` still running. */
  const settled = (stands: readonly PoolStand[], want: number, onTasks = 0): Promise<boolean> =>
    until(() => idle(stands) === want && stands.reduce((sum, st) => sum + st.spawned.length - st.closed.length, 0) === want + onTasks, SPARES_WAIT_MS);

  /** One task runs and the repo's spare is up, and the spare is still there after `ms`, longer than the idle time. */
  const keepsSpare = async (stand: PoolStand, ms: number): Promise<void> => {
    expect(await settled([stand], 1, 1)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, ms));
    expect(stand.pool.spares(ADAPTER)).toBe(1);
  };

  it('holds one spare for five repos that each ran a task — it was five — and keeps it where the last task was', async () => {
    const warmth = createWarmth({ idleMs: WORKER.idleSpareMs });
    const stands = await Promise.all([1, 2, 3, 4, 5].map(() => poolOn({ spareModel: () => null, warmth })));
    for (const [n, st] of stands.entries()) {
      const got = await st.pool.acquire({ adapter: ADAPTER, taskId: String(n + 1), mode: 'implement', branch: `feat/task-${String(n + 1)}` });
      if (!got.ok) throw new Error(got.error);
      await st.pool.release(got.value);
    }
    expect(await settled(stands, 1)).toBe(true);
    expect(stands.map((st) => st.pool.spares(ADAPTER))).toEqual([0, 0, 0, 0, 1]);
    // A repo that is not the warm one says `released`, which is what a row reads `starting` over on its next task.
    expect(stands[0]?.events.some((e) => e.type === 'pool.state' && e.state === 'released')).toBe(true);
    await Promise.all(stands.map((st) => st.pool.close()));
  });

  it('never closes a worker that is on a task when that repo’s spares are taken back', async () => {
    const warmth = createWarmth({ idleMs: WORKER.idleSpareMs });
    const [a, b] = await Promise.all([poolOn({ spareModel: () => null, warmth }), poolOn({ spareModel: () => null, warmth })]);
    const running = await a.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/long' });
    if (!running.ok) throw new Error(running.error);
    expect(await settled([a], 1, 1)).toBe(true);
    // The task in repo B takes the warmth: repo A's spare goes, repo A's worker on its task must not.
    const other = await b.pool.acquire({ adapter: ADAPTER, taskId: '2', mode: 'implement', branch: 'feat/other' });
    expect(other.ok).toBe(true);
    expect(await settled([a], 0, 1)).toBe(true);
    expect(a.closed).not.toContain(running.value.worker.id);
    expect(a.closed.length).toBeGreaterThan(0);
    await Promise.all([a.pool.close(), b.pool.close()]);
  });

  it('gives the last spare back once the warm repo has had no task for the idle time', async () => {
    const stand = await poolOn({ spareModel: () => null, warmth: createWarmth({ idleMs: 50 }) });
    const got = await stand.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/one' });
    if (!got.ok) throw new Error(got.error);
    // While a task runs the clock does not.
    await keepsSpare(stand, 200);
    await stand.pool.release(got.value);
    expect(await settled([stand], 0)).toBe(true);
    await stand.pool.close();
  });

  it('leaves no worker alive after close when two tasks start at once on a pool with no spare yet', async () => {
    // R20 review: each refill made its own list and the second overwrote the first, so one spare was out of reach
    // of a release and of `close` for the life of the daemon — and both saw room for the one spare `size` allows.
    const stand = await poolOn({ spareModel: () => null });
    const [one, two] = await Promise.all([
      stand.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/one' }),
      stand.pool.acquire({ adapter: ADAPTER, taskId: '2', mode: 'implement', branch: 'feat/two' }),
    ]);
    if (!one.ok || !two.ok) throw new Error('no workers');
    expect(await settled([stand], 1, 2)).toBe(true);
    await Promise.all([stand.pool.release(one.value), stand.pool.release(two.value)]);
    await stand.pool.close();
    expect(stand.spawned.length - stand.closed.length).toBe(0);
  });

  it('does not start the idle clock while a task is still being handed its worker', async () => {
    const stand = await poolOn({ spareModel: () => null, warmth: createWarmth({ idleMs: 150 }) });
    const first = await stand.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/one' });
    if (!first.ok) throw new Error(first.error);
    expect(await settled([stand], 1, 1)).toBe(true);
    // The second task is cutting its checkout when the first one ends: it is on its way to a worker, not idle.
    const second = stand.pool.acquire({ adapter: ADAPTER, taskId: '2', mode: 'implement', branch: 'feat/two' });
    await stand.pool.release(first.value);
    const running = await second;
    if (!running.ok) throw new Error(running.error);
    // The spare the second task took is replaced first, as booting one takes seconds on a slow runner.
    await keepsSpare(stand, 300);
    await stand.pool.close();
  });

  it('never warms a repo again once its pool has left, whatever touches its seat on the way out', () => {
    const warmth = createWarmth({ idleMs: WORKER.idleSpareMs });
    const released: string[] = [];
    const a = warmth.join('/repo/a', () => released.push('a'));
    const b = warmth.join('/repo/b', () => released.push('b'));
    b.touch();
    a.leave();
    a.touch();
    // The owner detached repo A: B keeps the warmth and its spares, and A is warm nowhere.
    expect(released).toEqual([]);
    expect(b.warm()).toBe(true);
    expect(a.warm()).toBe(false);
  });

  it('never lets a departed seat warm its repo, or start its idle clock, while another seat of that repo stays', async () => {
    const warmth = createWarmth({ idleMs: 20 });
    const released: string[] = [];
    const staying = warmth.join('/repo/a', () => released.push('staying'));
    const leaving = warmth.join('/repo/a', () => released.push('leaving'));
    staying.touch();
    leaving.leave();
    leaving.rest();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(leaving.warm()).toBe(false);
    expect(staying.warm()).toBe(true);
    expect(released).toEqual([]);
  });

  onHost('ends one start or one resume with the reason where a home cannot be made ready, and serves the next', async () => {
    const user = await tempDir(), config = join(user, 'config.toml'), broken = 'model = "a" "b"\n';
    vi.stubEnv('CODEX_HOME', user);
    try {
      const { pool, spawned } = await poolOn({ spareModel: () => null, size: () => 0, parkAfterMs: 1 }), claim = (taskId: string) => pool.acquire({ adapter: ADAPTER, taskId, mode: 'implement', branch: `feat/home-${taskId}`, fresh: false });
      writeFileSync(config, broken);
      const refused = await claim('1');
      expect([refused.ok ? '' : refused.error, spawned.length]).toEqual([expect.stringMatching(/^your Codex config\.toml could not be read \(line 1, column \d+\)/u), 0]);
      writeFileSync(config, 'model = "a"\n');
      const got = await claim('1');
      if (!got.ok) throw new Error(got.error);
      const answer = Promise.withResolvers<string>(), waiting = pool.waitOn(got.value, answer.promise);
      expect(await until(() => pool.parked(got.value) !== null, SPARES_WAIT_MS)).toBe(true);
      const parked = pool.parked(got.value);
      answer.resolve('answered');
      await waiting;
      await parked?.answered;
      writeFileSync(config, broken);
      const resumed = await parked?.resume();
      expect(resumed?.ok === false ? resumed.error : '').toMatch(/^your Codex config\.toml could not be read/u);
      writeFileSync(config, 'model = "a"\n');
      expect((await claim('2')).ok).toBe(true);
      expect((await claim('1')).ok).toBe(true);
      await pool.close();
    } finally { vi.unstubAllEnvs(); }
  });

  onHost('refuses a task that reaches a closed pool, so a departed repo neither takes the warmth nor starts a process', async () => {
    const warmth = createWarmth({ idleMs: WORKER.idleSpareMs });
    const [a, b] = await Promise.all([poolOn({ spareModel: () => null, warmth, process: 'real' }), poolOn({ spareModel: () => null, warmth, process: 'real' })]);
    await b.pool.warm();
    expect(await until(() => b.alive() === 1, SPARES_WAIT_MS)).toBe(true);
    await a.pool.close();
    const late = await a.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/late' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(late.ok).toBe(false);
    expect(a.spawned).toHaveLength(0);
    expect(b.pool.spares(ADAPTER)).toBe(1);
    // Counted off the process table: B's one spare, and nothing of A's.
    expect([a.alive(), b.alive()]).toEqual([0, 1]);
    await b.pool.close();
  });

  onHost('leaves no process of a closed pool when a task was on its way to a worker as it closed', async () => {
    // A second pool on the same repo keeps it the warm one, which is what lets a refill that starts after `close`
    // think it may keep what it boots — the double-refill leak's shape, with `close` in place of the other refill.
    const warmth = createWarmth({ idleMs: WORKER.idleSpareMs });
    const repo = await tempRepo();
    const keeper = await poolOn({ spareModel: () => null, warmth, on: repo, process: 'real' });
    const leaving = await poolOn({ spareModel: () => null, warmth, on: repo, process: 'real' });
    keeper.pool.warm().catch(() => undefined);
    const inFlight = leaving.pool.acquire({ adapter: ADAPTER, taskId: '1', mode: 'implement', branch: 'feat/one' });
    await leaving.pool.close();
    const got = await inFlight;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // Neither the refill the claim started nor the worker it was handed outlives the pool: counted, not assumed.
    expect(got.ok).toBe(false);
    expect(leaving.alive()).toBe(0);
    await keeper.pool.close();
    expect(await until(() => keeper.alive() === 0, SPARES_WAIT_MS)).toBe(true);
  });

  onHost('weighs a booted spare and puts the number on the event that says it is ready', async () => {
    const weighed: number[] = [];
    const stand = await poolOn({ spareModel: () => null, process: 'real', weigh: { afterMs: 300, into: (_adapter, bytes) => weighed.push(bytes) } });
    await stand.pool.warm();
    const said = await until(() => stand.events.some((e) => e.type === 'pool.state' && (e.residentMb ?? 0) > 0), SPARES_WAIT_MS);
    await stand.pool.close();
    expect(said).toBe(true);
    // A node process idling: tens of megabytes, not a guess and not zero.
    expect(weighed[0]).toBeGreaterThan(1_048_576);
  });

  // The developer drive, 2026-12-10: every line begun in the composer warms the pool, and a warm with nothing to do said
  // `ready` again for every CLI — 618 kept events in 50 minutes at rest.
  it('says ready once a refill warmed a spare, and nothing on a warm that had nothing to do', async () => {
    const stand = await poolOn({ spareModel: () => null });
    const readies = (): number => stand.events.filter((e) => e.type === 'pool.state' && e.state === 'ready' && e.residentMb === undefined).length;
    await stand.pool.warm();
    const first = readies();
    await stand.pool.warm();
    await stand.pool.warm();
    const after = readies();
    await stand.pool.close();
    expect([first > 0, after]).toEqual([true, first]);
  });

  /** A pool on a repo with no commits. */
  const onEmpty = async (): Promise<{ readonly empty: string; readonly stand: PoolStand }> => {
    const empty = await tempDir();
    execFileSync('git', ['init', '-q', empty]);
    return { empty, stand: await poolOn({ spareModel: () => null, on: empty }) };
  };

  it('says on the task or room that needed it that Briefy made the first commit, and only on that one', async () => {
    const { empty, stand } = await onEmpty();
    for (const taskId of ['1', '2']) expect((await stand.pool.acquire({ adapter: 'codex', taskId, mode: 'implement', branch: `feat/t${taskId}` })).ok).toBe(true);
    await stand.pool.close();
    expect(stand.events.flatMap((e) => (e.type === 'task.alert' ? [[e.taskId, e.detail]] : []))).toEqual([['1', `Briefy made the first commit in ${empty}: work branches from the last one`]]);
  });

  it('boots no spare in a repo with no commits, so nothing makes its first one before a task asks', async () => {
    const { empty, stand } = await onEmpty();
    await stand.pool.warm();
    const spares = stand.pool.spares('codex');
    await stand.pool.close();
    expect([spares, headOf(empty).born]).toEqual([0, false]);
  });
});

// P10: the tester is a rotation on the same adapter to a *different* model, and the builder comes back on its own —
// including when its own is none at all.
describe('a rotation names the model the next session runs', () => {
  const rotatedOn = async (model?: string | null): Promise<readonly (string | null)[]> => {
    const { pool, spawned } = await poolOn({ spareModel: () => null });
    const got = await pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/one' });
    if (!got.ok) throw new Error(got.error);
    const next = await pool.rotate(got.value, 'codex', model);
    await pool.close();
    return [...spawned.map((w) => w.model), next.ok ? next.value.model : 'refused'];
  };

  it('keeps this one when it names none — a rotation for context is the same mind on a fresh session', async () => {
    expect((await rotatedOn()).at(-1)).toBe(MODEL);
  });

  it('runs the one it names, on the same adapter', async () => {
    expect((await rotatedOn(OTHER)).at(-1)).toBe(OTHER);
  });

  it('runs the adapter’s own when it names none out loud, rather than inheriting the session before it', async () => {
    expect((await rotatedOn(null)).at(-1)).toBeNull();
  });
});

// R20 review of the rotate lane: the runner hands a kill, a `/tell`, a pause or a watch's verdict to the worker it holds,
// and it holds the one it rotated from until `rotate` answers. Every moment that answer waited on a close was a moment
// all of those reached a worker being closed, and the next one then ran its whole leg for a task already stopped.
describe('a rotation waits for its predecessor to stop', () => {
  it('holds a failed predecessor until its processes are reconciled and lets another task run', async () => {
    const stand = await poolOn({ spareModel: () => null, size: () => 0 });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: 'held', mode: 'review', branch: 'feat/held' });
    if (!got.ok) throw new Error(got.error);
    const fail = stand.holdClose(got.value.worker.id);
    const sweep = vi.spyOn(owned, 'endLegConfirmed').mockImplementation(async (_leg, _machine, close) => { await tryCatch(() => close?.() ?? Promise.resolve()); return err('owned process is still present'); });
    try {
      const rotating = stand.pool.rotate(got.value, null);
      fail('launcher did not confirm shutdown');
      expect((await rotating).ok).toBe(false);
      expect(stand.spawned).toHaveLength(1);
      const other = await stand.pool.acquire({ adapter: 'codex', taskId: 'other', mode: 'review', branch: 'feat/other' });
      expect(other.ok).toBe(true);
      const resumed = () => stand.pool.acquire({ adapter: 'codex', taskId: 'held', mode: 'review', branch: 'feat/held', fresh: false });
      expect((await resumed()).ok).toBe(false);
      expect(stand.spawned).toHaveLength(2);
      sweep.mockResolvedValue(ok({ count: 0, kb: 0, forced: 0 }));
      expect((await resumed()).ok).toBe(true);
      expect(stand.spawned).toHaveLength(3);
    } finally { sweep.mockRestore(); await stand.pool.close(); }
  });

  const SETTLE_MS = 300;
  const CLOSE_FAILED = 'the session would not end';
  /** Task 1 on a worker of a fresh pool — the lease a rotation starts from. */
  const onATask = async (o: Daemonish = {}): Promise<PoolStand & { readonly lease: Leased }> => {
    const stand = await poolOn({ spareModel: () => null, ...o });
    const taken = await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/rotated' });
    if (!taken.ok) throw new Error(taken.error);
    return { ...stand, lease: taken.value };
  };
  it.each(['confirmed', 'unconfirmed'] as const)('preserves %s worker closure through pool park', async (outcome) => {
    const { pool, lease, holdClose, closed } = await onATask();
    const release = holdClose(lease.worker.id);
    const parking = pool.park(lease);
    const checked = outcome === 'confirmed' ? expect(parking).resolves.toBeUndefined() : expect(parking).rejects.toThrow(CLOSE_FAILED);
    await vi.waitFor(() => { expect(closed).toContain(lease.worker.id); });
    release(outcome === 'confirmed' ? undefined : CLOSE_FAILED);
    try { await checked; } finally { await pool.close(); }
  });

  /** A rotation whose predecessor's close is held: what releases that close, and the rotation under way. */
  const rotatingHeld = async (t: Pick<Awaited<ReturnType<typeof onATask>>, 'pool' | 'lease' | 'closed' | 'holdClose'>) => {
    const release = t.holdClose(t.lease.worker.id), rotating = t.pool.rotate(t.lease, null);
    await vi.waitFor(() => { expect(t.closed).toContain(t.lease.worker.id); });
    return { release, rotating };
  };

  it('does not spawn a replacement or finish pool shutdown before the predecessor closes', async () => {
    const { pool, spawned, closed, lease, holdClose } = await onATask({ size: () => 0 });
    const { release: letClose, rotating } = await rotatingHeld({ pool, lease, closed, holdClose });
    expect(spawned).toHaveLength(1);
    let ended = false;
    const stopping = pool.close().then(() => { ended = true; });
    expect(ended).toBe(false);
    letClose();
    expect((await rotating).ok).toBe(false);
    await stopping;
    expect(ended).toBe(true);
    expect(spawned).toHaveLength(1);
  });

  it('returns one cleanup hold without a replacement or unhandled close rejection', async () => {
    const { pool, lease, holdClose, spawned, closed, events } = await onATask({ size: () => 0 });
    const { release: fail, rotating } = await rotatingHeld({ pool, lease, closed, holdClose });
    fail(CLOSE_FAILED);
    const result = await rotating;
    expect(result.ok ? '' : result.error).toContain(CLOSE_FAILED);
    expect(result.ok ? '' : result.error).toMatch(/^paused /u);
    expect(spawned).toHaveLength(1);
    expect(events.filter((event) => event.type === 'task.alert' && event.kind === 'rotate')).toHaveLength(0);
    await pool.close();
  });

  // Filed by the rotate lane's first round: a rotation that reached a closed pool spawned a worker nobody would close.
  onHost('refuses a rotation that reaches a closed pool, and starts nothing', async () => {
    const { pool, spawned, alive, lease } = await onATask({ process: 'real' });
    await pool.close();
    const before = spawned.length;
    const next = await pool.rotate(lease, null);
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    expect(next.ok ? 'rotated' : next.error).toContain('closed');
    expect(spawned).toHaveLength(before);
    expect(alive()).toBe(0);
  });
});

describe('a pool stand', () => {
  /** Its watch looks four times a second; a loaded machine starts a runtime in seconds. */
  const LEAVES_MS = 10_000;

  onHost('leaves of itself once the process that started it is gone, as a test fork killed mid-run is', async () => {
    const stand = `${watchParent('PARENT')} // ${RUN}-orphan`;
    const starter = `const c = require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(stand)}.replace('PARENT', String(process.pid))], { detached: true, stdio: 'ignore' }); console.log(c.pid); process.exit(0)`;
    const pid = Number(execFileSync(process.execPath, ['-e', starter], { encoding: 'utf8' }).trim());
    expect(pid).toBeGreaterThan(1);
    const gone = (): boolean => ended(pid);
    const left = await until(gone, LEAVES_MS);
    if (!left) signalPid(pid, 'SIGKILL');
    expect(left).toBe(true);
  });

  // Last in the file: every stand any test above started, by this run's mark, is gone once its test has ended.
  onHost('leaves no process carrying this run’s mark once every test above has ended', () => {
    expect(execFileSync('ps', ['-A', '-o', 'command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(RUN))).toEqual([]);
  });
});

describe('a worker whose model calls the daemon makes', () => {
  /** A command in the jail the pool gave a lease, with the environment its worker's commands run in. */
  const inLease = async (o: { readonly egress?: ReturnType<typeof createEgress> }) => {
    const stand = await poolOn({ spareModel: () => null, jail: hostBackend(), ...o });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/way-out' });
    if (!got.ok) throw new Error(got.error);
    const { worktree, jail } = got.value, env = stand.spawned.at(-1)?.env ?? {};
    return { net: jail.net, close: () => stand.pool.close(), curl: (args: string) => runCommand(worktree.path, `/usr/bin/curl -sS -m 10 ${args}`, jail, { env }) };
  };

  // Its commands had no network at all, so it could install nothing, while every other worker could.
  onHost('sends its commands out through the proxy alone: a listed site answers, one nobody allowed is a card, and nothing goes round it', async () => {
    const store = seedStore([]), ask = vi.fn<Asker['ask']>(() => Promise.resolve('no'));
    const policy = egressPolicy({ store, asker: { ask, withdraw: () => 0 }, bus: createBus(), repo: '/repo' });
    const proxy = createEgress(policy, (host) => host === 'registry.npmjs.org' ? (socket) => { socket.once('data', () => { socket.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello'); }); } : null);
    await proxy.listening?.();
    const lease = await inLease({ egress: proxy });
    try {
      expect(lease.net).toBe('proxied');
      expect(await lease.curl('--proxytunnel http://registry.npmjs.org:443/')).toEqual({ ok: true, value: 'hello' });
      expect(ask).not.toHaveBeenCalled();
      const unknown = await lease.curl('--proxytunnel http://nobody-allowed.test:443/');
      expect(unknown.ok ? '' : unknown.error).toContain('403');
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0]?.[0]).toContain('nobody-allowed.test');
      // Past the proxy, to an address kept for documentation: refused (curl's 7), where one let out would time out (28).
      const round = await lease.curl("--noproxy '*' http://192.0.2.1/");
      expect(round.ok ? '' : round.error).toContain('exit 7');
    } finally { await lease.close(); proxy.close?.(); store.close(); }
  });

  onHost('stays closed where no proxy runs, its own machine included', async () => {
    // Something that listens on this machine: a proxy the pool was not handed.
    const other = createEgress(() => Promise.resolve(false)), port = await other.listening?.() ?? 0;
    const lease = await inLease({});
    try {
      expect(lease.net).toBe('none');
      expect(port).toBeGreaterThan(0);
      for (const url of [`http://127.0.0.1:${String(port)}/`, 'http://192.0.2.1/']) {
        const tried = await lease.curl(url);
        expect(tried.ok ? '' : tried.error).toContain('exit 7');
      }
    } finally { await lease.close(); other.close?.(); }
  });
});

describe('the pool releases its network listeners', () => {
  const proxyWithSpares = async () => {
    const proxy = createEgress(() => Promise.resolve(false));
    const port = await proxy.listening?.();
    const spares = await Promise.all(Array.from({ length: 4 }, () => proxy.own?.(null) ?? Promise.resolve(0)));
    const ports = [port, ...spares].map((at) => { if (at === undefined || at === 0) throw new Error('test proxy did not listen'); return at; });
    return { proxy, ports };
  };
  const expectFreed = async (ports: readonly number[]): Promise<void> => {
    const rebound = await Promise.all(ports.map(holding));
    try { expect(rebound.filter((server) => server !== null)).toHaveLength(ports.length); }
    finally { await Promise.all(rebound.flatMap((server) => server === null ? [] : [closeListener(server)])); }
  };

  /** A real proxy with its spares, handed to `shutdown`; after it the proxy was closed once and every port it held
   *  can be bound again. */
  const closingProxy = async (shutdown: (proxy: Awaited<ReturnType<typeof proxyWithSpares>>['proxy']) => Promise<void>): Promise<void> => {
    const { proxy, ports } = await proxyWithSpares();
    const stopped = vi.spyOn(proxy, 'close');
    try {
      await shutdown(proxy);
      expect(stopped).toHaveBeenCalledTimes(1);
      await expectFreed(ports);
    } finally { proxy.close?.(); }
  };

  it('puts what a look at its sandbox’s way out found on the task’s row, waits for none, and ends it as the pool closes', async () => {
    const looks = vi.spyOn(wayOut, 'seeWayOut').mockImplementation(({ say }) => { say('its sandbox has no network'); return new Promise(() => undefined); });
    try {
      const stand = await poolOn({ spareModel: () => null });
      expect((await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/no-network' })).ok).toBe(true);
      expect(stand.events).toContainEqual(expect.objectContaining({ type: 'task.alert', taskId: '1', kind: 'declared', detail: 'its sandbox has no network' }));
      const signal = looks.mock.calls[0]?.[0].signal;
      expect(signal?.aborted).toBe(false);
      await stand.pool.close();
      expect(signal?.aborted).toBe(true);
    } finally { looks.mockRestore(); }
  });

  onHost('releases replaced and discarded spares once, and every proxy listener at shutdown', () => closingProxy(async (proxy) => {
    const released = vi.spyOn(proxy, 'release');
    const stand = await poolOn({ spareModel: () => null, egress: proxy });
    await stand.pool.warm();
    const spare = stand.spawned[0]?.id;
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/proxy-release' });
    expect(got.ok).toBe(true);
    expect(released.mock.calls).toEqual([[spare]]);
    await stand.pool.warm();
    await stand.pool.close();
    expect(released.mock.calls.flat().sort()).toEqual(stand.spawned.map((worker) => worker.id).sort());
  }));

  onHost('closes all five proxy listeners even when a worker cannot close', () => closingProxy(async (proxy) => {
    const stand = await poolOn({ spareModel: () => null, size: () => 0, egress: proxy, onClose: () => { throw new Error('worker close failed'); } });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/proxy-close-error' });
    expect(got.ok).toBe(true);
    await expect(stand.pool.close()).rejects.toThrow('worker close failed');
  }));
});

describe('a graceful stop (scale step 3)', () => {
  // A room the holder keeps runs on through the daemon's restart: the stop lets it go and never closes it. An eval's or a
  // test's pool, and a daemon told not to, close every worker as before.
  it.each([
    { keepRooms: true, ephemeral: false, released: 1, closed: 0 },
    { keepRooms: false, ephemeral: false, released: 0, closed: 1 },
    { keepRooms: true, ephemeral: true, released: 0, closed: 1 },
  ])('keep $keepRooms, ephemeral $ephemeral: $released let go, $closed closed', async (c) => {
    const { pool, closed, released } = await poolOn({ spareModel: () => null, keepRooms: c.keepRooms, ephemeral: c.ephemeral });
    const room = await pool.acquire({ adapter: 'codex', taskId: '7', mode: 'implement', branch: 'feat/kept' });
    const id = room.ok ? room.value.worker.id : room.error;
    await pool.close();
    expect([released.filter((r) => r === id).length, closed.filter((r) => r === id).length]).toEqual([c.released, c.closed]);
  });
});

describe('supervised native pool ownership admission', () => {
  const ownerProof = () => ({ owns: () => ok(undefined), check: () => ok(undefined), closing: () => undefined, retired: vi.fn(), failed: vi.fn() });
  const onNative = async (options: Pick<Daemonish, 'nativeOwner' | 'size' | 'sessionAuthority'> = {}) => {
    const cleanup = vi.spyOn(owned, 'endLegConfirmed').mockImplementation(async (_leg, _machine, close) => { await close?.(); return ok({ count: 0, kb: 0, forced: 0 }); });
    const stand = await poolOn({ adapter: 'codex-native', spareModel: () => MODEL, size: () => 0, sessionAuthority: () => ok(0), ...options }).catch((cause: unknown) => { cleanup.mockRestore(); throw cause; });
    return { ...stand, finish: async () => { try { await stand.pool.close(); } finally { cleanup.mockRestore(); } } };
  };
  const acquireNative = (pool: Pool) => pool.acquire({ adapter: 'codex-native', taskId: '1', mode: 'implement', model: MODEL, branch: 'feat/native-owner' });

  it.each(['missing', 'refused'] as const)('refuses %s ownership before native adapter spawn or lease', async (reader) => {
    const claim = vi.fn(() => err('another owner holds this task'));
    const stand = await onNative(reader === 'missing' ? {} : { nativeOwner: claim });
    try {
      expect((await acquireNative(stand.pool)).ok).toBe(false);
      expect(stand.spawned).toHaveLength(0);
      expect(claim).toHaveBeenCalledTimes(reader === 'missing' ? 0 : 1);
    } finally { await stand.finish(); }
  });

  it('returns the native lease only after its owner was accepted', async () => {
    const proof = ownerProof();
    const claim = vi.fn(() => ok(proof));
    const stand = await onNative({ nativeOwner: claim });
    try {
      const got = await acquireNative(stand.pool);
      expect(got.ok).toBe(true);
      expect(claim.mock.calls).toHaveLength(1);
      expect(claim.mock.calls[0]).toMatchObject([{ taskId: '1', workerId: stand.spawned[0]?.id, mode: 'implement' }, { workerId: stand.spawned[0]?.id, runtime: { version: '0.163.0' } }]);
      expect(stand.spawned).toHaveLength(1);
      if (!got.ok) throw new Error(got.error);
      expect(stand.spawned[0]?.home).toBe(join(paths.home, 'vendor', `${got.value.worker.id}-${got.value.leg ?? ''}`));
      await stand.pool.park(got.value);
      expect(proof.retired).toHaveBeenCalledTimes(1);
    } finally { await stand.finish(); }
  });

  it('binds a warm native spare before handing its first task a lease', async () => {
    let wanted = 1;
    const claim = vi.fn(() => ok(ownerProof()));
    const stand = await onNative({ nativeOwner: claim, size: () => wanted });
    try {
      await stand.pool.warm();
      expect(stand.spawned).toHaveLength(1);
      expect(claim).not.toHaveBeenCalled();
      const spare = stand.spawned[0]?.id;
      wanted = 0;
      const got = await acquireNative(stand.pool);
      expect(got.ok && got.value.worker.id).toBe(spare);
      expect(claim.mock.calls).toHaveLength(1);
      expect(claim.mock.calls[0]).toMatchObject([{ taskId: '1', workerId: spare, mode: 'implement' }, { workerId: spare, runtime: { version: '0.163.0' } }]);
      expect(stand.spawned).toHaveLength(1);
    } finally { await stand.finish(); }
  });

  const holdAcquiredClose = (stand: Pick<Awaited<ReturnType<typeof poolOn>>, 'holdClose'>, got: Awaited<ReturnType<typeof acquireNative>>) => {
    if (!got.ok) throw new Error(got.error);
    return { lease: got.value, release: stand.holdClose(got.value.worker.id) };
  };

  it.each(['confirmed', 'stop', 'owner', 'closed', 'failed'] as const)('waits for exact native retirement before rotation (%s)', async (outcome) => {
    let revision = 0, owns = true;
    const proof = { ...ownerProof(), owns: () => owns ? ok(undefined) : err('owner replaced') };
    const stand = await onNative({ nativeOwner: () => ok(proof), sessionAuthority: () => ok(revision) });
    const { lease, release } = holdAcquiredClose(stand, await acquireNative(stand.pool));
    const rotating = stand.pool.rotate(lease, null);
    const closing = outcome === 'closed' ? stand.pool.close() : Promise.resolve();
    try {
      expect(stand.spawned).toHaveLength(1);
      expect(proof.retired).not.toHaveBeenCalled();
      if (outcome === 'stop') revision += 1;
      if (outcome === 'owner') owns = false;
      release(outcome === 'failed' ? 'retirement unconfirmed' : undefined);
      expect((await rotating).ok).toBe(outcome === 'confirmed');
      expect(stand.spawned).toHaveLength(outcome === 'confirmed' ? 2 : 1);
      expect(proof.retired).toHaveBeenCalledTimes(outcome === 'failed' ? 0 : 1);
      await closing;
    } finally { release(); if (outcome === 'failed') await expect(stand.finish()).rejects.toThrow('retirement unconfirmed'); else await stand.finish(); }
  });

  it('waits for non-native retirement before starting the replacement', async () => {
    const stand = await poolOn({ spareModel: () => MODEL, size: () => 0 });
    const { lease, release } = holdAcquiredClose(stand, await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/immediate' }));
    try {
      const rotating = stand.pool.rotate(lease, null);
      expect(stand.spawned).toHaveLength(1);
      release();
      expect((await rotating).ok).toBe(true);
      expect(stand.spawned).toHaveLength(2);
    } finally { release(); await stand.pool.close(); }
  });

  it('holds unsupported cross-route native replacement before retiring or replacing the old lease', async () => {
    const claim = vi.fn(() => ok(ownerProof()));
    const stand = await poolOn({ spareModel: () => MODEL, alsoNative: true, size: () => 0, nativeOwner: claim, sessionAuthority: () => ok(0) });
    const got = await stand.pool.acquire({ adapter: 'codex', taskId: '1', mode: 'implement', branch: 'feat/cross-native' });
    if (!got.ok) throw new Error(got.error);
    try {
      const replacement = await stand.pool.rotate(got.value, 'codex-native', MODEL);
      expect(replacement.ok).toBe(false);
      if (replacement.ok) throw new Error('cross-route native replacement was admitted');
      expect(replacement.error).toContain('lacks durable predecessor retirement evidence');
      expect(stand.spawned).toHaveLength(1);
      expect(stand.closed).toEqual([]);
      expect(claim).not.toHaveBeenCalled();
    } finally { await stand.pool.close(); }
  });

  it('tells the permission gate that a session is open only once its holder has answered so', async () => {
    const stand = await onNative(), runs = { open: false }, capability = capabilityNamed('codex-native', 'plan', [MODEL]);
    const scripted = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); }, capability);
    const asks: SpawnOptions['onPermission'][] = [];
    const door = { ...standInDoor(await tempDir(), capability), open: (s: SpawnOptions) => { asks.push(s.onPermission); return { ...scripted.spawn(s), open: () => runs.open }; } };
    try {
      const got = await stand.pool.acquire({ adapter: 'codex-native', taskId: 'room', mode: 'implement', branch: 'feat/open-room', room: { door, spawn: { session: 'room-session', resume: false, cli: { file: '/stand-in', version: '1', note: '' }, told: () => undefined, token: null } } });
      expect(got.ok).toBe(true);
      const request = { tool: 'Bash', input: {}, what: 'ls', blastRadius: '', reversible: true };
      await asks[0]?.(request);
      runs.open = true;
      await asks[0]?.(request);
      expect(stand.askedBy.map((ref) => ref.open)).toEqual([undefined, true]);
    } finally { await stand.finish(); }
  });

  it('leaves an injected CLI room outside supervised native ownership', async () => {
    const claim = vi.fn(() => err('rooms have no supervised task owner'));
    const stand = await onNative({ nativeOwner: claim });
    const capability = capabilityNamed('codex-native', 'plan', [MODEL]);
    const scripted = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { await Promise.resolve(); }, capability);
    const open = vi.fn((options: Parameters<typeof scripted.spawn>[0]) => scripted.spawn(options));
    const door = { ...standInDoor(await tempDir(), capability), open };
    const cli = await door.ready();
    if (!cli.ok) throw new Error(cli.error);
    try {
      const got = await stand.pool.acquire({ adapter: 'codex-native', taskId: 'room', mode: 'implement', branch: 'feat/native-room', room: { door, spawn: { session: 'room-session', resume: false, cli: cli.value, told: () => undefined, token: null } } });
      expect(got.ok).toBe(true);
      expect(open).toHaveBeenCalledTimes(1);
      expect(claim).not.toHaveBeenCalled();
      expect(stand.spawned).toHaveLength(0);
    } finally { await stand.finish(); }
  });
});

// What you name for workers to read is in force for the next task, though its worker was booted before.
describe('the folders you name for workers', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([['no spare ready', 0], ['a spare ready', 1]] as const)('open and close for the very next task, with %s', async (_name, size) => {
    const kit = real(await tempDir()), saved = vi.spyOn(config, 'heldConfig'), { pool, spawned } = await poolOn({ spareModel: () => null, size: () => size });
    const name = (...workerReads: readonly string[]): void => { saved.mockResolvedValue({ ...config.DEFAULT_CONFIG, workerReads: [...workerReads] }); };
    /** The next task's worker, whether a spare was there for it, and whether its sandbox opens the folder. */
    const next = async (taskId: string): Promise<{ readonly kept: boolean; readonly opens: boolean; readonly rules: string }> => {
      const ready = spawned.at(-1)?.id, got = await pool.acquire({ adapter: 'codex', taskId, mode: 'implement', branch: `feat/${taskId}` });
      if (!got.ok) throw new Error(got.error);
      return { kept: got.value.worker.id === ready, opens: jailSpecOf(got.value.jail)?.named?.includes(kit) === true, rules: readFileSync(join(got.value.worktree.path, 'AGENTS.md'), 'utf8') };
    };
    name();
    try {
      await pool.warm();
      name(kit);
      expect(await next('opened')).toMatchObject({ kept: false, opens: true });
      await pool.warm();
      expect(await next('same')).toMatchObject({ kept: size > 0, opens: true });
      await pool.warm();
      name();
      expect(await next('closed')).toMatchObject({ kept: false, opens: false });
      await pool.warm();
      // A refused folder opens nothing, so the spare is kept, and its rules say so.
      name('/');
      const refused = await next('refused');
      expect([refused.kept, refused.opens, refused.rules.includes('- workerReads names / — it stays closed')]).toEqual([size > 0, false, true]);
    } finally { await pool.close(); name(); await seeNamed(); }
  });
});

// A checkout's rules are written before the looks its worker's sandbox is drawn from.
describe('a folder of yours that stops answering as a worker starts', () => {
  const NOTE = 'a folder did not answer';
  afterEach(() => { vi.restoreAllMocks(); });
  it.each([['cut for it', 0], ['kept warm', 1]] as const)('is told to that very worker, in a checkout %s', async (_name, size) => {
    let late = false;
    vi.spyOn(homes, 'seePrograms').mockImplementation(() => { late = true; return Promise.resolve(); });
    vi.spyOn(unreached, 'unreachedRules').mockImplementation(() => (late ? [NOTE] : []));
    const { pool } = await poolOn({ spareModel: () => null, size: () => size });
    try {
      if (size > 0) { await pool.warm(); late = false; }
      const got = await pool.acquire({ adapter: 'codex', taskId: 'told', mode: size > 0 ? 'review' : 'implement', branch: 'feat/told' });
      if (!got.ok) throw new Error(got.error);
      expect(readFileSync(join(got.value.worktree.path, 'AGENTS.md'), 'utf8')).toContain(`- ${NOTE}`);
    } finally { await pool.close(); }
  });
});

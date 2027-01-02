import { cleanupHold, WorkerCleanupError } from './cleanup.js'; import { log } from '../core/log.js';
import { NATIVE_REFUSED } from '../core/words.js';
// Warm pool (R1 §2): a spare worker per adapter already booted in its own worktree, so a task starts at 0 ms.
import { CACHE } from '../core/budgets.js';
import { oneAtATime } from '../core/serialize.js';
import { attempt, err, mapErr, ok, tryCatch, type Result } from '../core/result.js';
import type { Semaphore } from '../core/semaphore.js'; import type { TerminalEnvironment } from './terminal-env.js';
import type { Ground } from '../core/vt-talk.js';
import { dialOf, type Profile } from '../core/profile.js';
import type { Compiled } from '../memory/compile.js';
import type { Mode } from '../core/intent.js';
import { listOf, type AskSaid, type HowAsked, type AdapterId, type AdapterList, type Decision, type KeptSession, type PermissionRequest, type SessionInfo, type SpawnOptions, type Worker, type WorkerAdapter, type WorkerRef } from './adapter.js';
import { assignmentHome, lastWaits, binsOf, briefedAt, briefedThen, hostPolicyOf, bornOn, sessionAuthorityOf, refNow, nativeOwner, endNativeLeg, type NativeOwner, type Leg, closeLeg, keptOf, rotationModel, egressFor, endAtClose, executorRef, forbidOf, taskReaderOf, heldOf, legMark, memoryOf, namedOf, proxyOf, rulesKey, shellsOf, spareServes, spawnedAs, netOf, roomWorkerId, workerIdOf, type RoomClaim } from './pool-room.js'; import { endOpen } from './keeper-move.js';
import type { Egress } from './egress.js';
import { createHolds, type Parked } from './holds.js'; import { keptCheckouts } from './kept-checkouts.js';
import { createSubagents } from './subagents.js';
import { keepingHead } from './head-guard.js'; import { taskConstraints } from './task-constraints.js';
import type { Browsers } from './browsers.js'; import { calledIn, outsideIn } from './outside.js';
import { homedir } from 'node:os';
import { freePort } from './env.js';
import { forwardsOn } from './forward.js';
import { guardedForReview, jailFor, type Jail, type JailBackend } from './jail.js';
import type { OwnWork } from '../memory/work-origin.js'; import { opensOn, readsOnly, type SessionLaunch } from './sandbox-for.js'; import { workerGit } from './worker-git.js'; import { moverOf, sessionsOn, startOf, type Mover } from './sandbox-move.js'; import { leftOf, leftPushes, type Left, type LeftRunning } from './session-left.js'; import { sharedChecksBy } from './shared-checks.js'; import { hearLeft } from './keeper-callbacks.js'; import { liveAs } from './keeper-move.js';
import { answersFor, factsHeld, vendorHomeFor } from './vendor-home.js';
import { existsSync } from 'node:fs';
import { bornWithConsent } from './born.js';
import { headOf } from '../core/repo.js';
import { createWorktree, gitIn, movedHead, rebaseWorktree, removeWorktree, renameBranch, worktreeRoot, type Worktree } from './worktree.js'; import { gitWritableOf } from './checkout-common.js';
import { join } from 'node:path';
import { pruneSlots, slotFrom, slotNames, type Prune } from './slots.js'; import { toTask, type Said } from './ignored-aside.js'; import { followedOr, takenOver } from './head.js';
import type { Warmth } from './warmth.js';
import { weighAfter } from './weigh.js'; import { seeWayOut } from './way-out.js';
import { commitRules, type CommitRules } from './rules-files.js';
import { createScratches, goalFilesIn, picturesOf, takeInstalls, type GoalFiles } from './scratch.js'; import { setupNow } from './setup-stamp.js'; import { seeNamed } from './named-folders.js'; import { asWorkers } from './daemon-git.js'; import { answerSession, packsAt, preparedFor, preparedIn, preparedOn, reachFor, sharedWith, yoursOf, type AnswerSession, type Prepared } from './pool-shared.js';
import { createWorkerTools, type ToolBridge } from '../providers/mcp-rpc.js';

export type Leased = AnswerSession & { readonly admit?: (ref: WorkerRef) => void; readonly ownerCheck?: () => Result<void, string>; readonly retirementAuthority?: () => Result<void, string>; readonly worker: Worker; readonly worktree: Worktree; readonly adapter: AdapterId; /** The model the role named at spawn, or null for the adapter's own tier. */ readonly model: string | null; readonly taskId: string | null; readonly mode: Mode; /** The context servers it was spawned with (`/context`), as one key: a spare whose key is not today's is respawned on its claim. */ readonly context?: string; /** What a spare's rules file said as it started (`pool-room.ts rulesKey`). */ readonly rules?: string; /** The stamp of your setup a spare was started with (`setup-stamp.ts`). */ readonly setup?: string; /** The binary it was spawned on (`Capability.bin`), '' for an adapter that spawns no CLI: a spare on another than today's is respawned on its claim (task row 63). */ readonly bin?: string; /** The one attended work would have run, where nobody is asked and it was another (`pool-room.ts binsOf`). */ readonly passedOver?: string; /** The boundary this worker runs inside; the verifier runs the repo's checks inside the same one. */ readonly jail: Jail; /** This worker runs open (`sandbox-for.ts`): absent for every other, under `BRIEFY_JAIL=off` too. */ readonly open?: true; /** `WorkerRef.hooksFolder`. */ readonly hooksFolder?: true | undefined; /** An open one's: aborted once its task is no longer the user's own alone (`sandbox-move.ts`). */ readonly leaves?: AbortController; /** Whether its holder kept it in the sandbox though it was asked for open. */ readonly stays?: () => boolean; /** Starts a session again, which ends the program it has. */ readonly again?: () => void; /** The loopback port this worker's server listens on (`env.ts freePort`): found free once, and kept by every worker the task is handed to after. */ readonly port: number; /** The mark every process of this leg carries (`owned.ts legMark`), ended with it (`pool-room.ts closeLeg`). */ readonly leg?: string; /** The machine that end reads (`PoolOptions.sweeper`). */ readonly sweeper?: Leg['sweeper']; /** Whether this repo sent a brief recently enough that the bytes in front of the ask are still in the provider's prompt cache (M17 E6). A pool serves one repo, so "this pool handed out a worker inside `CACHE.windowMs`" is the closest thing it knows to "this repo's prefix is warm" — the lease is a moment or two before the request, never after it, so the reading is conservative. */ readonly warm: boolean };

export type PoolOptions = Pick<SpawnOptions, 'forbid'> & {
  readonly repo: string;
  /** Whether anyone can be asked about this repo's work: the runner's own (`never.ts nobodyAskedFor`). */ readonly nobodyAsked?: (by?: { readonly open?: boolean | undefined }) => boolean; /** Whether the user last set the dial at this machine: a worker with no sandbox reads it by that (`core/profile.ts ownDial`). */ readonly dialledHere?: () => boolean;
  /** Read again at every use on the daemon (task row 109): a key given while it runs is a worker for the next task. */
  readonly adapters: AdapterList;
  /** What the rules file of a task says; of a spare, which has none yet, for null. */
  readonly rules: (taskId: string | null) => Compiled;
  /** Warm spares per adapter, asked at every refill: the user's number, live. */
  readonly size: () => number;
  /** Sub-agents one worker may start, asked at the call the worker makes (P14). */
  readonly fanOut: () => number;
  readonly bus: SpawnOptions['bus'];
  /** Resolves a warm worker's task binding when its executor ends, independently of its turn stream. */
  readonly onExecutorExit?: (ref: WorkerRef, exit: import('./native-executor.js').ExecutorExit) => void;
  readonly onPermission: (ref: WorkerRef, req: PermissionRequest, signal?: AbortSignal) => Promise<Decision>;
  /** A question a worker raised, with the options it offered (P1): answered from memory, by a card, or parked.
   *  Every adapter gets the same channel, because a question is the developer's whichever vendor asked it. */
  readonly onAsk: (ref: WorkerRef & HowAsked, question: string, options: readonly string[], signal?: AbortSignal) => Promise<AskSaid>;
  /** A worker id the pool has let go of: whoever kept something by it lets go too. */
  readonly onGone?: (workerId: string) => void;
  /** Re-read explicit standing restrictions for the worker’s current task before a native turn. */
  readonly sessionAuthority?: (ref: WorkerRef) => Result<number, string>; readonly nativeOwner?: NativeOwner;
  /** Evals and tests: parked worktrees go at close; the daemon keeps them for /diff and /merge. */
  readonly usageSeen?: SpawnOptions['usageSeen']; readonly ephemeral: boolean;
  /** A graceful stop lets the rooms the holder keeps go on running (`Worker.release`, `scale.releaseRooms`): read at the
   *  close. Absent, or an ephemeral pool's, every worker is closed. */
  readonly keepRooms?: () => boolean;
  /** The confinement this machine has (M11-A), detected once at boot: every spawn's, but for the user's own work where
   *  their setting opens it (`sandbox-for.ts`). */
  readonly jail: JailBackend;
  /** Whether a task is the user's own work, asked at each spawn. Absent: none is known to be. */
  readonly traced?: (taskId: string) => boolean; /** Hears how each worker that may change a task is started, and says what the checks of whole pieces of work run with (`memory/work-origin.ts`). */ readonly started?: OwnWork['started']; readonly sharedRun?: OwnWork['sharedRun']; /** Whether a sandboxed worker may have changed its work. */ readonly ranSandboxed?: (taskId: string, but?: ReadonlySet<string>) => boolean; /** Whether that is read off this other work. */ readonly restsOn?: (taskId: string, on: string) => boolean; /** Whether another sender's words are recorded for it. */ readonly shared?: (taskId: string) => boolean; /** The tasks a session with no sandbox was asked for. */ readonly sessions?: LeftRunning['sessions']; /** Puts on a task's row what its start waits for. */ readonly held?: LeftRunning['say']; /** The environment of the terminal it was asked for in, where that is held. */ readonly terminalOf?: (taskIds: readonly string[]) => TerminalEnvironment | undefined; /** Every pool's move of the workers it has open, for work another repo's front heard words for. */ readonly movers?: Set<Mover>; /** What an open worker starts with. Absent: none opens. */ readonly open?: SessionLaunch;
  /** The goal's files folder a task's worker hands on in (`scratch.ts GOAL_FILES`): null for no goal. */
  readonly goalFiles?: GoalFiles;
  /** The model a worker would run on this adapter now, so a spare is warmed on it. A spare booted without one
   *  matches no task that names a model, so it is closed and respawned — which would be *every* task once the
   *  role table names one, turning the pool from a latency device into a churn device and deleting R1's "0 ms
   *  perceived". Null leaves the vendor's own tier, as before. */
  readonly spareModel: (adapter: AdapterId) => string | null;
  /** The dial as it stands (§4): read at every spawn, so a worker starts in the permission mode the developer
   *  is on, and read again by `dial()` when it moves. */
  // …and fast mode (effort `low` and the user's yes), read at every spawn the same way.
  // …and the colours the panes are painted in, the same way: what a program on a worker's real terminal is told
  // when it asks (`vt-talk.ts`). Absent is a dark room.
  readonly profile: () => Profile; readonly fast?: () => boolean; readonly ground?: () => Ground; /** The context servers of a task, or for null of a spare. */ readonly context?: (taskId: string | null) => NonNullable<SpawnOptions['context']>; /** The repo's declared packs, as folders, at this spawn (`workers/packs.ts`). */ readonly packs?: () => readonly string[]; /** The store folders this task's worker may read: a reviewer's, of what the reviewed task's checks kept. */ readonly shown?: (taskId: string | null) => readonly string[];
  /** The daemon's warmth (P15): whether this repo may hold spares right now, and the hand that takes them back.
   *  One for every pool on the daemon, so `size` spares per adapter is the whole daemon's idle cost, not a repo's. */
  readonly warmth: Warmth;
  /** A spare is weighed `afterMs` after it spawns and the weight goes `into` the fleet's ceiling (P15, P14). */
  readonly weigh: { readonly afterMs: number; readonly into: (adapter: AdapterId, bytes: number) => void };
  /** The daemon's browsers, one per task that holds one (row 2): opened on a worker's first act, closed with the lease. */
  readonly browsers: Browsers;
  /** The daemon's ceiling, which a sub-agent takes a unit of while it runs (P15): the WIP semaphore every repo shares. */
  readonly fleet: Pick<Semaphore, 'borrow' | 'state' | 'reviews'>;
  /** How long a worker waits on a person before it checkpoints and exits (P15): `WORKER.parkAfterMs` on a daemon. */
  readonly parkAfterMs: number;
  /** The jail's one way out, by name (`egress.ts`): absent, a worker's https goes out directly, as it did. */
  readonly egress?: Egress;
  /** Every checkout a task or goal row names, null where the rows cannot be read: the first prune never removes a
   *  dead daemon's slot one of them names (`slots.ts pruneSlots`). */
  readonly named: Prune['named'];
  /** Null where nothing of an earlier life still runs in this checkout, else the outcome a claim on it answers with
   *  (`owned.ts fenceIn`, front-door E4): absent, every inherited checkout is taken as it is. */
  readonly fence?: (checkout: string) => Promise<string | null>; /** Test seam: the machine a worker's leg end reads and signals (`pool-room.ts closeLeg`). Absent, this host's. */ readonly sweeper?: Leg['sweeper'];
};


/** What a start says when the provider's prompt cache should still hold this repo's prefix (M17 E6). One
 *  spelling, because E79 counts it off the `task.started` reason and a second copy of the words is a gate that
 *  stops firing the day somebody rewords the line (R7). */
export const WARM_PREFIX = 'warm prefix';

/** What a task's row says while it pays for a boot the warm pool could not hide (P14). One spelling, because
 *  the runner writes it and the test reads it (R7). */
export const WARMING = 'starting · warming a worker';

/** What a claim on a pool that has closed is told: the repo was left or the daemon is stopping. */
const CLOSED = 'the pool for this repo has closed';

const BYTES_PER_MB = 1_048_576;

/** A worker id names paths that belong to the machine, not to one pool: its private vendor home, the hook
 *  directory inside it that *is* the facts channel, and its terminal's fifo. There is a pool per repo and they
 *  are all alive at once, so a counter inside `createPool` had two repos both minting `claude-code-1`: the two
 *  live workers watched one facts directory, the older one's watcher swept up the younger one's `SessionStart`,
 *  and a hook that never comes twice was gone. The new worker sat booted at an idle prompt until the boot budget
 *  gave up — "worker did not start within 30000 ms" on a CLI that had started perfectly (2026-09-04, task #44). */
let workers = 0;

/** `kept`: the session an earlier worker of the task left, taken up again only in the checkout it ran in (5a) · `from`: the ref the task's branch starts at (its goal's branch, A2). */
type Acquire = AnswerSession & { /** Why this start is in the sandbox, where the one before it ended on that (`sandbox-for.ts startedIn`). */ readonly sandboxedFor?: string | undefined; /** The literal task text, distinct from commit.brief's signed identifier. Absent for a checkout with no task brief. */ readonly brief?: string; /** The file this worker is asked to change and must be refused: Briefy's own check of a new CLI version (`task-constraints.ts`). */ readonly guarded?: string; /** The developer's own CLI in a room instead of a worker (rooms P1b, `pool-room.ts`). */ readonly room?: RoomClaim; readonly adapter: AdapterId; readonly taskId: string; readonly mode: Mode; readonly kept?: KeptSession; readonly from?: string; /** The model the task's role named (16.5); absent means the adapter's tier for the mode. */ readonly model?: string; /** The task's branch, in full and already unique in this repo (§5, `core/branch.ts`). */ readonly branch: string; /** False where the branch is this task's own from an earlier run and must be taken up, not cut again (§5). */ readonly fresh?: boolean; /** The checkout's folder when it is not the branch's name: a room's number (task row 92, `worktree.ts Cut`). */ readonly dir?: string; /** What the worker is told to put in its commits: the brief it answers, whether the repo asked for a model trailer, and whether Briefy's co-author line goes in, and as which identity (`harness/credit.ts`). */ readonly commit?: { readonly brief: string; readonly attribution: string; readonly coauthor?: boolean; readonly line?: string } };

export type Pool = {
  readonly toolDoor?: ToolBridge;
  readonly warm: () => Promise<void>;
  /** Warm spares this adapter is holding right now. A task that finds none pays for a boot, and its row says so
   *  rather than showing nothing for the five to twelve seconds that takes (P14, R1). */
  readonly spares: (adapter: AdapterId) => number;
  readonly acquire: (o: Acquire) => Promise<Result<Leased, string>>;
  /** Vendor sessions left behind for this repo, per adapter that can list them. */
  readonly sessions: () => Promise<readonly (SessionInfo & { readonly adapter: AdapterId })[]>;
  /** Same worktree, fresh session — on the same adapter or the one named: the rotation and switch primitive (R15, R26).
   *  `model`: the one the next session runs, when it is not simply this one's; `null` is the adapter's own. */
  readonly rotate: (lease: Leased, to: AdapterId | null, model?: string | null, how?: { /** The next worker, on the same CLI, takes up this one's session where its adapter can (`Worker.kept`, then its `resumed`). */ readonly keep?: true }) => Promise<Result<Leased, string>>;
  /** The dial moved: every worker this pool holds — spare or leased — is told, so its own status line says the
   *  developer's word on its next redraw and no respawn is needed (§4). */
  readonly dial: (profile: Profile) => void;
  /** Close the worker, remove the worktree (the branch survives) — **never over work nobody committed**: a leased
   *  checkout is a worker's, and one holding its uncommitted work stays, as every reclaim's does (R20 pass 7, B3). */
  readonly release: (lease: Leased) => Promise<void>;
  /** Close the worker, keep the worktree. Rejects if worker retirement is unconfirmed; callers must not
   *  interpret that rejection as proof that execution ended or release durable ownership on that basis. */
  readonly park: (lease: Leased) => Promise<void>;
  /** The same worker and checkout on its branch's new name (task row 92: a room's branch named once your prompt says the
   *  work), held wherever the old lease was — at work or parked — so a release, a park or a close still finds it. */
  readonly renamed: (lease: Leased, branch: string) => Leased;
  /** The worker on this lease gave its process back while it waited on a person (P15), or null. */
  readonly parked: (lease: Leased) => Parked | null;
  /** The answers a checkpoint's open questions wait on between legs, as a wait of this worker's: long enough, and it
   *  parks the same way a card mid-turn does (P15). The promise handed back is the one given. */
  readonly waitOn: <T>(lease: Leased, answers: Promise<T>) => Promise<T>;
  /** Take on the checkout a task was left in by a daemon that is gone: the directory outlives the process, the
   *  lease that held it does not. The boot hands over every one this repo's board still names (`harness/boot.ts`).
   *  Not the session sense of the word (`tasks.adopt`): this is a directory on disk, not a vendor transcript. */
  readonly inherit: (taskId: string, worktree: Worktree) => void;
  /** A finished task's clean checkout, offered as the next warm slot: true where a spare was wanted and it became one
   *  (`slots.ts slotFrom`), false where it is the caller's to remove. `said` hears what git ignores that the task made
   *  was set aside. */
  readonly recycle?: (worktree: Worktree, said?: Said) => Promise<boolean>;
  /** What sessions with no sandbox left running: stopped for each task no longer the user's own, waited for before a start, and a start that waits given up. */ readonly left: Pick<Left, 'all' | 'before' | 'start' | 'letBe'>; readonly close: () => Promise<void>;
};

export const createPool = (o: PoolOptions): Pool => {
  const scratch = createScratches(), spares = new Map<AdapterId, Leased[]>(), constraints = taskConstraints();
  /** `parked`: a worker that is closing, or whose close failed and is tried again (`reconciled`). */
  const active = new Set<Leased>(), parked = new Set<Leased>(), checkouts = keptCheckouts(), refills = new Set<Promise<unknown>>();
  const tasks = new Map<string, { taskId: string; mode: Mode }>(), tools = createWorkerTools(o.repo, (id) => tasks.get(id)?.taskId ?? null);
  const byId = { get: (id: AdapterId): WorkerAdapter | undefined => listOf(o.adapters).find((a) => a.capability.id === id) };
  const timers = new Set<NodeJS.Timeout>(), booting = new Map<AdapterId, number>(), closes = new AbortController();
  let closed = false;
  /** Read after an await: a claim takes seconds, and `close` can land in any of them. */
  const isClosed = (): boolean => closed;
  /** Tasks between asking for a worker and holding one: a claim is not in `active` until it is leased. */
  let claiming = 0;

  /** Work the pool started and nobody waits on — a refill, a release — kept so `close` can wait on it. */
  const track = (work: Promise<unknown>): void => { const held = tryCatch(() => work).then((result) => { refills.delete(held); if (!result.ok) log(cleanupHold(result.error)); }); refills.add(held); };
  /** A checkout gone with whatever it holds; one that could not go is said, as nobody else hears of it. */
  const removedOrSaid = async (w: Worktree): Promise<void> => { const gone = await removeWorktree(w); if (!gone.ok) log(`${w.path} could not be removed: ${gone.error.message}`); };
  /** A spare nobody will claim: its worker and its checkout go — and a branch, where one was cut before slots had none. */
  const discard = async (l: Leased): Promise<void> => {
    forget(l.worker.id); parked.add(l); await closeLeg(l); parked.delete(l); scratch.drop(l.worktree.path);
    await removedOrSaid(l.worktree);
    if (l.worktree.branch !== '') await gitIn(o.repo, ['branch', '-D', l.worktree.branch]);
  };
  /** The daemon took the warmth elsewhere, or this repo's idle clock ran out (P15). **Spares only**: a worker on
   *  a task is in `active`, never in `spares`, so nothing a task is running on can be reached from here. */
  const letGo = (): void => {
    const gone = [...spares.entries()].filter(([, list]) => list.length > 0).map(([adapter, list]) => ({ adapter, taken: list.splice(0) }));
    for (const { adapter } of gone) o.bus.emit({ type: 'pool.state', adapter, state: 'released', spares: 0 });
    track(Promise.all(gone.flatMap((g) => g.taken).map(discard)).then(() => undefined));
  };
  const seat = o.warmth.join(o.repo, letGo);
  /** No worker of this repo is on a task any more, and none is on its way to one: its idle clock starts. A claim
   *  still cutting its checkout counts, or a task parking in those seconds starts the clock under it (R20 review). */
  const settle = (): void => {
    // A worker parked on a person runs nothing, and its resume opens its own session rather than a spare, so it
    // does not keep the repo warm: holding a ~200 MB spare for it would be the cost parking exists to take away.
    if ([...active].every((l) => holds.held(l.worker.id)) && claiming === 0) seat.rest();
  };
  /** What a spare weighs, read once it has booted and only while it is still a spare — a claimed one is a worker
   *  on a task, which weighs what its task makes it weigh (P15). Into the ceiling, and onto the `ready` event. */
  const weighLater = (l: Leased): void => {
    weighAfter({ timers, afterMs: o.weigh.afterMs, dir: l.worktree.path }, (bytes) => {
      if (closed || spares.get(l.adapter)?.includes(l) !== true) return;
      o.weigh.into(l.adapter, bytes);
      o.bus.emit({ type: 'pool.state', adapter: l.adapter, state: 'ready', spares: spares.get(l.adapter)?.length ?? 0, residentMb: Math.round(bytes / BYTES_PER_MB) });
    });
  };

  const refOf = (workerId: string): WorkerRef => ({ workerId, taskId: tasks.get(workerId)?.taskId ?? null, mode: tasks.get(workerId)?.mode ?? 'implement' }), { opens, runsOf, readGit, shared, answering, settled } = opensOn({ ...o, liveAs: (taskId) => liveAs(roomWorkerId(taskId)) }), unshared = sharedChecksBy(o.repo, shared), gitFor = (s: Parameters<typeof readGit>[0]) => readGit(s, (asks) => workerGit(o.repo, asks));
  const subagents = createSubagents({ repo: o.repo, bus: o.bus, fleet: o.fleet, fanOut: o.fanOut, ref: refOf });

  // **Parking** (P15): the worker id outlives a park, so a resume reopens the same session in the same private home.
  const holds = createHolds({ afterMs: o.parkAfterMs, bus: o.bus, active: () => active, parkedOut: (id) => { tools.revoke(id); subagents.gone(id); }, settle: () => { settle(); }, busy: subagents.running, ready: (l) => settled(l.taskId), reopen: (l, session, decided) => reopen(l, session, decided) });
  /** The host's end of every port forwarded into a worker's namespace (T12): opened at spawn, dropped with it. */
  const forwards = forwardsOn();
  /** Everything the pool keeps about one worker id, dropped when that worker is gone for good. */
  const forget = (workerId: string, why?: string): void => { tools.revoke(workerId); holds.forget(workerId, why); subagents.gone(workerId); forwards.drop(workerId); o.egress?.release?.(workerId); o.onGone?.(workerId); };

  /** The dial, fast mode, the colours and the context servers, as they stand at this spawn (§4). */
  const dialFor = ({ open }: Pick<WorkerRef, 'open'>, dial: Profile): Profile => dialOf(dial, { open, here: o.dialledHere?.() === true }), tuned = (taskId: string | null, run: Pick<WorkerRef, 'open'>): Pick<SpawnOptions, 'profile' | 'fast' | 'ground' | 'context'> => ({ profile: dialFor(run, o.profile()), ...(o.fast?.() === true ? { fast: true } : {}), ...(o.ground === undefined ? {} : { ground: o.ground() }), ...(o.context === undefined ? {} : { context: o.context(taskId) }) });
  type Spawn = AnswerSession & { readonly prepared: Prepared; readonly room?: RoomClaim; readonly adapter: WorkerAdapter; readonly worktree: Worktree; readonly taskId: string | null; readonly mode: Mode; readonly resume?: string; /** A session another worker of the task left, carried into this one's home by its adapter where it can be (5a). */ readonly kept?: KeptSession; readonly model?: string; /** A resume keeps the parked worker's id, and with it its private home and its session (P15). */ readonly id?: string; /** Each answered call's decision, spent the one time the resumed worker makes that call again. */ readonly decided?: ReadonlyMap<string, Decision>; /** The port the task already has — a rotation, a resume, a spare respawned — or one found free now (`freePort`). */ readonly port: number };
  // `carried`: the rest of the spawn — a kept session a claim hands on (5a), handed to the adapter as it came.
  // Prepare launchers before a new lease; rotation and reopen reuse its guarded directory without yielding.
  const spawn = ({ adapter, worktree, taskId, mode, answer, resume, model, id, decided, port, room, prepared, ...carried }: Spawn): Leased => {
    // A refused scratch path must leave no worker, task mapping or permission channels behind.
    const tmp = scratch.for(worktree.path), packs = packsAt(o.packs, carried); workers += 1; let allocated: Worker | null = null;
    const workerId = workerIdOf({ room, taskId, id }, () => `${adapter.capability.id}-${String(workers)}`);
    if (taskId !== null) tasks.set(workerId, { taskId, mode }); const leg = legMark(), policy = sessionAuthorityOf(o.sessionAuthority, () => refOf(workerId)), ownership = nativeOwner({ adapter: adapter.capability.id, read: o.nativeOwner, ref: () => refOf(workerId), policy, cleanup: (close) => endNativeLeg(leg, workerId, close, o.sweeper), denied: () => { tasks.delete(workerId); forget(workerId); if (allocated !== null) track(allocated.close().catch(() => undefined)); }, room, start: { workerId, leg } });
    // Kept with the spawn, not read from the task: a call made while this worker closes is still judged by how it runs.
    const { run, egress, launch, checks: checking, joins = false } = runsOf({ adapter, taskId, mode, answer, room }), start = startOf({ open: run.open === true, opened: taskId !== null && left.may(taskId), backend: o.jail, session: sessionFor(room, taskId, { branch: worktree.branch, joins }) }), ref = (): WorkerRef => ({ ...refOf(workerId), ...(room === undefined ? run : start.run), ...refNow(allocated) }), { calling, ...asked } = holds.channels(workerId, { decided, ask: start.ask({ onPermission: (req, signal) => o.onPermission(ref(), req, signal), onAsk: (question, options, signal, how) => o.onAsk({ ...ref(), ...how }, question, options, signal) }) }), channels = start.gate(asked);
    // A linked worktree writes its own gitdir, its objects to its own store, and none of the main repo's .git
    // (`checkout-common.ts gitWritableOf`). **Not even its own branch** (1.40): the
    // worker's HEAD is detached, so its commits land in this worktree's gitdir and the daemon moves the branch from
    // out here (`head.ts`). The vendor CLI gets a private home with only its login in it; the shared one is a secret
    // to every worker (R20 review, B2 and B3) — but the one folder of it a room shares: your own CLI's memory for the
    // repo, opened to read alone (task rows 52 and 53, `pool-room.ts memoryOf`), and the folders of yours its adapter's
    // CLI reads, found before the spawn: your hooks' scripts and your skills (`WorkerAdapter.shares`).
    const git = gitWritableOf(worktree.path), vendor = vendorHomeFor(workerId, adapter.capability.id, assignmentHome(room, leg), { open: !start.boxed() }), memory = memoryOf(room, worktree.path), held = heldOf(room, vendor, worktree, adapter);
    // A check's push is asked about as an open call, so its worker is not parked while the check waits for the answer.
    const launchAt = (at: string): ReturnType<typeof launch> => launch(at, channels.onPermission), own = launchAt(worktree.path), checks = checking(worktree.path, (req, signal) => calling(() => channels.onPermission(req, signal)));
    // `denied` is empty: before naming a path inside the checkout there, make `jailRules.searches` refuse a search above it.
    const jail = start.jail((backend) => { const through = backend === 'off' ? egress : o.egress, net = netOf(through, adapter.capability.network, mode, backend === 'off' ? run.open : undefined); return jailFor({ backend, worktree: worktree.path, ...held, ...git, writable: [...git.writable, tmp], scratch: tmp, reads: [picturesOf(worktree.path)], ...shellsOf(prepared), ...goalFilesIn(o.goalFiles, taskId), pinned: [...held.pinned, tmp, ...factsHeld(vendor)], guarded: [...git.guarded, ...guardedForReview({ review: readsOnly({ mode, answer }), worktree: worktree.path }), ...held.guarded], vendor: vendor === null ? [] : [vendor], ...answersFor(vendor), net, home: homedir(), denied: [], port, ...proxyOf(through, net, workerId), ...sharedWith(memory, packs, o.shown?.(taskId), prepared.yours) }); }, checks); forwards.open(workerId, jail.bridge);
    o.egress?.starts?.(workerId, start.run);
    // The browser is the task's, read at the call: a spare spawned warm is leased to its task later, and a rotation
    // keeps the page the last session opened (row 2).
    const settings = tuned(taskId, start.run), spawnedOn = binsOf(adapter, { nobodyAsked: o.nobodyAsked, ...start.run }), taskOf = taskReaderOf(tasks, workerId), worker = bornOn(adapter, { packs, workerId, leg, bin: spawnedOn.bin, usageSeen: o.usageSeen, cwd: worktree.path, repo: o.repo, mode, bus: ownership.bus(o.bus), onExecutorExit: (exit) => { if (ownership.owns().ok) o.onExecutorExit?.(executorRef(refOf(workerId), parked), exit); }, ...hostPolicyOf(egress), ...channels, ...own, ...ownership.settings, forbid: start.forbid(keepingHead(worktree.path, forbidOf(room, o.forbid, () => constraints.holding(worktree.path, taskOf, subagents.forbidFor(workerId, o.forbid))))), ended: (id) => { subagents.ended(workerId, id); }, typedHere: () => { const on = taskOf(); return on !== null && o.traced?.(on) === true; }, jail, vendorHome: vendor, port, ...egressFor(egress, jail.net, workerId), ...settings, ...reachFor({ ...carried, boxed: start.boxed }, { toolBridge: tools.forWorker(workerId), browser: { ...o.browsers.accessFor(() => tasks.get(workerId)?.taskId ?? null, { ...channels, ...start.run }, picturesOf(worktree.path)), calling }, outside: calledIn(calling, outsideIn(worktree.path, { ...channels, launch: launchAt }, jail)) }), ...(resume === undefined ? {} : { resume }), ...carried, ...(model === undefined ? {} : { model }) }, room, { memory, session: start.session, open: o.open, fullAuto: () => dialFor({ open: true }, o.profile()) === 'full-auto' });
    allocated = ownership.wrap(worker); return { admit: ownership.admit, ownerCheck: ownership.valid, retirementAuthority: ownership.owns, worker: allocated, worktree, adapter: adapter.capability.id, model: model ?? null, taskId, mode, ...answerSession({ answer, ...carried }), jail, ...start.run, hooksFolder: run.hooksFolder, ...start.leaves, port, leg, sweeper: o.sweeper, warm: false, context: JSON.stringify(settings.context ?? []), ...spawnedOn };
  };

  const nextSlot = slotNames(), moves = moverOf({ repo: o.repo, active, ending: parked, traced: o.traced, shared: o.shared, sessions: o.sessions, ends: (taskId) => endOpen(roomWorkerId(taskId)), restsOn: o.restsOn, parked: holds.held, close: (l) => { track(closeLeg(l)); }, closed: (l) => tryCatch(() => closeLeg(l)), bus: o.bus }), left = leftOf(moves, undefined, o.held), sessionFor = sessionsOn({ terminalOf: o.terminalOf, asks: left.asks, mover: () => moves, started: o.started, answering }), unheard = hearLeft(leftPushes(moves, (taskId) => o.open?.left((req, signal) => o.onPermission({ workerId: roomWorkerId(taskId), taskId, mode: 'implement', open: true }, req, signal)))); o.movers?.add(moves);

  // When this pool last put a worker on a task of its repo (M17 E6). Back-to-back tasks of one repo share the
  // brief's stable head, so the second one's prefix is still cached; the semaphore is what puts them back to
  // back (`core/semaphore.ts`) and this is what says whether it worked.
  let handedAt = 0;
  const lease = (l: Leased, taskId: string, mode: Mode): Leased => {
    l.admit?.({ workerId: l.worker.id, taskId, mode }); tools.bind(l.worker.id, taskId); tasks.set(l.worker.id, { taskId, mode }); takeInstalls(taskId, l.worktree.path);
    const at = Date.now();
    const leased = { ...l, taskId, mode, warm: handedAt !== 0 && at - handedAt <= CACHE.windowMs };
    handedAt = at;
    active.add(leased); void seeWayOut({ jail: l.jail, cwd: l.worktree.path, taskId, signal: closes.signal, say: (detail) => { o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }); } });
    return leased;
  };

  // Slots a dead process left behind are noise in every repo, not only the one the daemon warms in — but the
  // prune force-removes every slot checkout there is, so it runs once and always before this pool makes its
  // first one; firing it alongside a live acquire deletes the checkout that task is working in (R20 review).
  let pruned: Promise<void> | null = null;
  const prune = (): Promise<void> => (pruned ??= pruneSlots(o.repo, { named: o.named }));

  const fresh = async (adapter: WorkerAdapter, name: string, given?: Worktree, said?: Said): Promise<Result<Leased, string>> => {
    await prune();
    // Detached from the moment it exists (1.40): a spare is a worker's checkout, and it is claimed by renaming
    // its branch under it — so if it were ever *on* that branch, the first commit after the claim would be the
    // one the jail refuses.
    // A spare is made off any task's path, so its installed folders are cloned: the checkout's own (`deps.ts`).
    // On no branch at all (task row 107): its name is its folder's, and the claim cuts the task's branch at its HEAD.
    // A finished task's checkout `given` is made the slot instead, with no new checkout (`slots.ts slotFrom`).
    const rules = o.rules(null), wt = given === undefined ? await createWorktree(o.repo, name, rules, { detach: true, clone: true, slot: true, dir: name }) : await slotFrom(given, join(worktreeRoot(o.repo), name), rules, said);
    if (!wt.ok) return err(`worktree: ${wt.error.message}`);
    const model = o.spareModel(adapter.capability.id), port = await freePort(), setup = await setupNow(adapter, wt.value.path);
    return mapErr(await tryCatch(async () => ({ ...spawn({ adapter, worktree: wt.value, prepared: await preparedIn(wt.value, adapter, { scratch: scratch.for(wt.value.path), rules }), taskId: null, mode: 'implement', port, ...(model === null ? {} : { model }) }), setup, rules: rulesKey(rules) })), (e) => e.message);
  };

  // Spares only where the daemon's warmth is (P15). A pool that has closed has left its seat, and a seat that
  // has left is never warm — so a refill a claim started as the pool closed keeps nothing, which is the same
  // guard that makes the second of two refills discard what it booted (R20 review). A CLI that only ever opens
  // rooms has no headless worker to keep warm, so it is never short (rooms P3). A boot in flight counts, or two
  // refills each see room for the one spare `size` allows (R20 review, P15).
  const isShort = (a: WorkerAdapter): boolean => a.capability.roomOnly !== true && (spares.get(a.capability.id)?.length ?? 0) + (booting.get(a.capability.id) ?? 0) < (seat.warm() ? o.size() : 0);

  /** One spare booted — off a finished task's checkout `given`, where there is one — and kept while the warmth is here.
   *  Ok(false) where it was not kept. One list per adapter, in the map before the first boot: two refills that each
   *  made their own array had the second overwrite the first, and that spare was out of reach of `close` for good. */
  const boot = async (adapter: WorkerAdapter, given?: Worktree, said?: Said): Promise<Result<boolean, string>> => {
    const id = adapter.capability.id;
    const list = spares.get(id) ?? []; spares.set(id, list);
    booting.set(id, (booting.get(id) ?? 0) + 1);
    const lease = await fresh(adapter, nextSlot(), given, said).finally(() => booting.set(id, (booting.get(id) ?? 1) - 1));
    if (!lease.ok) return lease;
    // The warmth moved, or the pool closed, while this one booted: it is not kept, so it never counts as idle cost.
    if (!seat.warm()) {
      o.bus.emit({ type: 'pool.state', adapter: id, state: 'released', spares: list.length });
      await discard(lease.value);
      return ok(false);
    }
    list.push(lease.value); weighLater(lease.value); return ok(true);
  };

  const refill = (adapter: WorkerAdapter): Promise<void> => oneAtATime(`pool-warm:${o.repo}:${adapter.capability.id}`, async () => {
    const id = adapter.capability.id; const count = (): number => spares.get(id)?.length ?? 0;
    // Nothing said where nothing is short: a refill with nothing to do said `ready` again for every CLI at every line
    // begun in the composer, 618 kept events in 50 minutes at rest (developer drive, 2026-12-10).
    // Nor in a repo with no commits: a spare would make its first one, and that is the first task's to ask about or say.
    if (!isShort(adapter) || !headOf(o.repo).born) return;
    o.bus.emit({ type: 'pool.state', adapter: id, state: 'warming', spares: count() });
    while (isShort(adapter)) {
      const booted = await boot(adapter);
      if (!booted.ok) o.bus.emit({ type: 'pool.state', adapter: id, state: 'empty', spares: count() });
      if (!booted.ok || !booted.value) return;
    }
    if (seat.warm()) o.bus.emit({ type: 'pool.state', adapter: id, state: 'ready', spares: count() });
  });

  /** By its worker, not its lease: a room's lease may be named anew while it closes (`renamed`). */
  const retire = async (l: Leased): Promise<void> => { parked.add(l); checkouts.add(l); await closeLeg(l); for (const held of parked) if (held.worker === l.worker) parked.delete(held); };
  const park = async (l: Leased): Promise<void> => {
    active.delete(l);
    settle();
    // Before the first await: the runner has just written the task's outcome, and a park of this worker finishing
    // in between would announce itself over it (`tasks.ts finish`).
    forget(l.worker.id);
    tasks.delete(l.worker.id);
    await retire(l);
    await checkouts.prune();
  };

  /** A parked lease's session, reopened on its own worker id once its answers are in (P15, `holds.ts`). */
  const reopen = (l: Leased, session: string, decided: ReadonlyMap<string, Decision>): Leased | null => {
    const adapter = byId.get(l.adapter);
    if (adapter === undefined || closed || l.taskId === null) return null;
    active.delete(l);
    seat.touch();
    // An answer given to a worker in the sandbox is no answer to one with none.
    const answers = l.open !== true && opens({ adapter, taskId: l.taskId, mode: l.mode, answer: l.answer }) ? new Map<string, Decision>() : decided, next = spawn({ adapter, worktree: l.worktree, prepared: preparedOn(l.jail), taskId: l.taskId, mode: l.mode, ...answerSession(l), resume: session, id: l.worker.id, decided: answers, port: l.port, ...(l.model === null ? {} : { model: l.model }) });
    return lease(next, l.taskId, l.mode);
  };
  /** A spare is a checkout of HEAD: it is renamed onto the task, or moved onto the branch the task starts from.
   *  A spare booted for another mode cannot serve this one — a review's sandbox is decided at spawn — and neither
   *  can an editing spare answer read-only, or one booted on another model than the role named (16.5). These
   *  respawn on the same checkout, which is still most of the boot saved (R20 review). */
  type Claim = AnswerSession & { adapter: WorkerAdapter; taskId: string; mode: Mode; from?: string; model?: string; branch: string; brief: string | undefined; commit: CommitRules | null; /** Whether the branch must be a name nobody has (§5): false for a task taking up its own branch from an earlier run. */ fresh: boolean };
  const fromSpare = async (spare: Leased, { adapter, taskId, mode, from, model, branch, brief, commit, fresh, ...asked }: Claim): Promise<Result<Leased, string>> => {
    // `detach`, on the claim as on the cut (1.40, R20 review §25.73 row 2). A spare is already detached, and the one
    // path that can put it back on a branch is the adopt inside `renameBranch` — the path a **re-run** task takes,
    // which is precisely the one with work to lose. Said here rather than assumed there: the flag is what the
    // goal's integration checkout leaves off, so a claim that wants a detached HEAD has to say so.
    const cut = { commit, fresh, detach: true };
    // **A spare is HEAD as it was when it booted.** A merge since moved HEAD, and a spare renamed as it stands
    // hands the task the old tree under the new base: it builds without what just landed, and its diff reads as
    // reverting it (the 2026-09-24 drive: #3 claimed a spare cut before #1 merged). So a stale spare moves.
    // Your folders are seen before the rules are written, which name each one refused.
    const onto = from ?? (await movedHead(spare.worktree)); await seeNamed(); const rules = o.rules(taskId);
    const moved = await briefedAt(onto === undefined ? await renameBranch(spare.worktree, branch, rules, cut) : await rebaseWorktree(spare.worktree, branch, rules, { ...cut, from: onto }), brief); if (!moved.ok) return moved;
    // Kept as it is only where it was spawned as this claim wants it (`pool-room.ts spawnedAs`).
    const setup = await setupNow(adapter, moved.value.path);
    if (await clearIf({ taskId, fits: () => spare.answer === asked.answer && spare.textOnly === asked.textOnly && spawnedAs(spare, { adapter, mode, model, context: JSON.stringify(o.context?.(taskId) ?? []), rules: rulesKey(rules), setup, open: opens({ adapter, taskId, mode, answer: asked.answer }), nobodyAsked: o.nobodyAsked, ...goalFilesIn(o.goalFiles, taskId) }) })) return ok(lease({ ...spare, worktree: moved.value }, taskId, mode));
    const prepared = await preparedIn(moved.value, adapter, { scratch: scratch.for(moved.value.path), rules, commit }), prior = { ...spare, taskId, worktree: moved.value }; await park(prior); checkouts.drop(prior); await portFor(taskId, moved.value, { port: spare.port });
    return ok(lease(spawn({ adapter, worktree: moved.value, prepared, taskId, mode, ...answerSession(asked), port: spare.port, ...(model === undefined ? {} : { model }) }), taskId, mode));
  };

  /** Everything a claim needs before any checkout exists: an adapter, and a repo with a HEAD to fork from.
   *  A repo with no commits has none, and the birth that gives it one takes the whole folder — the developer's
   *  own checkout, not a worker's copy — so it is asked on every path a task can start from, not only the tty
   *  offer (R11, R27: a `.env` and a private key went into "first commit" in silence, 2026-09-04). */
  const readyFor = async (id: AdapterId, { taskId, mode, answer, room }: Omit<Parameters<typeof opens>[0], 'adapter'> & { readonly taskId: string }): Promise<Result<WorkerAdapter, string>> => {
    const adapter = byId.get(id);
    if (!adapter) return err(`no adapter ${id}`);
    const unborn = !headOf(o.repo).born;
    const born = await bornWithConsent(o.repo, (req) => o.onPermission({ workerId: 'briefy', taskId, mode, ...(opens({ adapter, taskId, mode, answer, room }) ? { open: true } : {}) }, req));
    if (born.ok && unborn) o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail: `Briefy made the first commit in ${o.repo}: work branches from the last one` });
    return born.ok ? ok(adapter) : err(born.error.message);
  };

  /** The checkout a paused or killed task left behind, if it is still there. `/merge` and `/drop` reclaim it and
   *  the parked lease outlived the directory, so a resume spawned into a path that no longer existed and the
   *  ENOENT came straight out of the spawn — killing the daemon, every repo on it and every other task with it
   *  (R27, 2026-09-04). A branch survives a reclaim, so a task whose checkout is gone gets a fresh one of its
   *  own branch instead, which is the recovery the row was promising all along.
   *
   *  A restart is that same checkout with the memory of it gone. The directory is still there and git still has
   *  `briefy/task-N` checked out in it, so `/resume` asked a warm slot for a branch git already had somewhere
   *  else and the row was answered with git's own `fatal: 'briefy/task-1' is already used by worktree at …` —
   *  every time, on the daemon's own warm setting, with the work stranded in a directory nothing pointed at.
   *  Reproduced 2026-09-05 across two processes (bugs ledger, R17). `inherit` puts those back in reach,
   *  behind what this pool's own workers left (`kept-checkouts.ts`). */
  const checkoutFor = (taskId: string): Worktree | undefined => {
    for (const l of parked) if (l.taskId === taskId) parked.delete(l);
    return checkouts.take(taskId).find((w) => existsSync(w.path));
  };

  const cleared = async (taskId: string): ReturnType<typeof left.before> => { await settled(taskId); return left.before(taskId); }, { portFor, clearIf } = lastWaits({ before: cleared, may: left.may }, checkouts.inherited);

  /** No spare to claim: the checkout is cut now, on the task's own branch, and the worker boots in it. */
  const cold = async ({ adapter, taskId, mode, branch, brief, commit, model, from, fresh, room, dir, ...asked }: Claim & { room?: RoomClaim; dir?: string | undefined }): Promise<Result<Leased, string>> => {
    await Promise.all([prune(), checkouts.prune()]);
    const wt = await createWorktree(o.repo, branch, o.rules(taskId), { ...(from === undefined ? {} : { from }), commit, fresh, detach: true, dir });
    if (!wt.ok) return err(`worktree: ${wt.error.message}`);
    // A checkout whose brief could not be written is never left behind: it was cut for this claim alone.
    return briefedThen(wt.value.path, brief, async () => ok(lease(spawn({ adapter, worktree: wt.value, prepared: await preparedIn(wt.value, adapter, { scratch: scratch.for(wt.value.path), rules: o.rules(taskId), commit }), taskId, mode, ...answerSession(asked), port: await portFor(taskId, wt.value, { room }), ...namedOf(model, room) }), taskId, mode)), () => removeWorktree(wt.value));
  };

  const claim = async ({ adapter: id, taskId, mode, kept: left, from, model, branch, brief, commit, fresh, room, dir, ...asked }: Acquire): Promise<Result<Leased, string>> => {
    const ready = await readyFor(id, { taskId, mode, answer: asked.answer, room });
    if (!ready.ok) return ready;
    const adapter = ready.value, named = { ...namedOf(model, room), ...answerSession(asked) };
    const rules = commitRules({ taskId, branch, model: model ?? adapter.capability.id, commit, ...(room === undefined ? {} : { driven: true }) });
    const kept = checkoutFor(taskId);
    // A worker of its own there — on the session the task left, where that ran in this very checkout (5a).
    if (kept) return briefedThen(kept.path, brief, async () => (room === undefined ? takenOver(kept, toTask(o.bus, taskId)) : adapter.room?.resident === true ? Promise.resolve() : asWorkers(kept.path)).then(async () => ok(lease(spawn({ adapter, worktree: kept, prepared: await preparedFor(scratch.for(kept.path), adapter), taskId, mode, port: await portFor(taskId, kept, { room }), ...named, ...(left?.cwd === kept.path ? { kept: left } : {}) }), taskId, mode))));
    // A session taken up again is never a spare's: it reopens in the checkout it ran in or not at all — nor is a room.
    const spare = spareServes({ resume: left?.session, room }) ? spares.get(id)?.shift() : undefined;
    // A task that already has a branch is taking its own up again; anything else must get a name nobody has.
    const start = { adapter, taskId, mode, branch, brief, commit: rules, fresh: fresh !== false, ...named, ...(from === undefined ? {} : { from }) };
    // The claim's worker goes first: a refill must not overtake a respawn while its old worker closes.
    try { return await (spare ? fromSpare(spare, start) : cold({ ...start, dir })); } finally { track(refill(adapter)); }
  };

  /** An earlier life's checkout is claimed only once nothing of that life writes in it (`o.fence`): refused, it stays
   *  inherited for the claim after, and no worker starts beside the one still there. A room comes back to its own CLI. */
  const reconciled = async ({ taskId }: Pick<Acquire, 'taskId'>): Promise<string | null> => { for (const l of parked) if (l.taskId === taskId) { const ended = await tryCatch(() => retire(l)); if (!ended.ok) return cleanupHold(ended.error); } const stopped = await cleared(taskId); return stopped.ok ? null : stopped.error; };
  const fenced = async (a: Acquire): Promise<Result<Leased, string>> => { const held = await reconciled(a); if (held !== null) return err(held); const git = await gitFor({ ...a, adapter: byId.get(a.adapter) }); if (!git.ok && git.missing !== 'git') return err(git.error); const from = a.room !== undefined ? undefined : checkouts.earlier(a.taskId); const refused = from === undefined || o.fence === undefined ? null : await o.fence(from.path); return refused === null ? claim(a) : err(refused); };

  const spent = async (w: Worktree): Promise<void> => { scratch.drop(w.path); await removedOrSaid(w); };
  const close = async (): Promise<void> => {
    closed = true; closes.abort(); for (const timer of timers) clearTimeout(timer); seat.leave(); left.letBe();
    await o.browsers.closeAll(); await Promise.all([...refills]);
    const keep = !o.ephemeral && o.keepRooms?.() === true ? 'rooms' : 'nothing';
    const ended = await Promise.all([...[...parked].map((l) => tryCatch(async () => { await closeLeg(l); if (o.ephemeral) await spent(l.worktree); })), ...(o.ephemeral ? checkouts.without(parked) : []).map((w) => tryCatch(() => spent(w))), ...[...active].map((l) => tryCatch(async () => { forget(l.worker.id, CLOSED); await endAtClose(l, keep); })), ...[...spares.values()].flatMap((list) => list.splice(0)).map((l) => tryCatch(() => discard(l)))]); const failed = ended.find((result) => !result.ok); if (failed?.ok === false) throw failed.error;
  };

  return {
    toolDoor: tools.door,
    // The repo a daemon warms at boot is the one it started in: the most recent activity it has (P15).
    warm: async () => {
      seat.touch();
      settle();
      await prune();
      await Promise.all(listOf(o.adapters).map((a) => refill(a)));
    },
    // Only where a spare is wanted now: a finished checkout is never kept on the chance one is wanted later.
    // A refused one (another lockfile) is the caller's to remove, and the spare still wanted is cut the usual way.
    recycle: (w, said) => { scratch.drop(w.path, { installs: 'kept' }); const a = closed ? undefined : listOf(o.adapters).find(isShort); if (a === undefined) return Promise.resolve(false); const done = boot(a, w, said).then((b) => { if (!b.ok) track(refill(a)); return b.ok; }); track(done); return done; },
    spares: (id) => spares.get(id)?.length ?? 0,
    // Every worker this pool holds, spare or leased: a spare that starts before you move the dial and is claimed
    // after it would otherwise carry the old word for its whole life.
    dial: (profile) => { for (const held of [...[...spares.values()].flat(), ...active]) held.worker.dial?.(dialFor(held, profile)); },
    // A task is the activity the daemon's warmth follows (P15): this repo is the warm one from here, and the idle
    // clock starts only once no worker of its is on a task — a failed start included.
    acquire: async (a) => {
      if (closed) return err(CLOSED);
      seat.touch();
      claiming += 1;
      const claimed = await tryCatch(async () => { constraints.guard(a.taskId, a.guarded); return await left.start(a.taskId, () => fenced(a)); }).finally(() => (claiming -= 1)), got = claimed.ok ? claimed.value : err(claimed.error instanceof WorkerCleanupError ? cleanupHold(claimed.error) : claimed.error.message);
      if (!got.ok) settle();
      // The pool closed while this claim cut its checkout: the worker is nobody's, so it goes, and the checkout
      // stays for the task the way a finished one's does.
      if (got.ok && isClosed()) {
        await park(got.value);
        return err(CLOSED);
      }
      return got;
    },
    sessions: async () => (await Promise.all(listOf(o.adapters).map(async (a) => (a.sessions ? (await a.sessions(o.repo)).map((s) => ({ ...s, adapter: a.capability.id })) : [])))).flat().sort((a, b) => b.at - a.at),
    rotate: (l, to, named, how) => {
      // A closed pool has already walked its workers: one spawned now is one nothing closes, and the answer that reached
      // a stopped daemon ran its task a whole leg on it (filed by the rotate lane's first round).
      if (closed) return Promise.resolve(err(CLOSED));
      const id = to ?? l.adapter;
      const adapter = byId.get(id);
      if (!adapter) return Promise.resolve(err(`no adapter ${id}`)); if (id === 'codex-native' && l.adapter !== id) return Promise.resolve(err(`${NATIVE_REFUSED.authority} Cross-route native replacement lacks durable predecessor retirement evidence; close and reconcile the prior assignment before choosing a fresh native run.`));
      // Every predecessor must finish cleanup before another worker gets the same checkout.
      // Native predecessors also retain their exact durable ownership checks.
      // Capture stop authority before forgetting the old worker's task mapping; recheck it after retirement.
      const before = keptOf(l, id, how), native = l.adapter === 'codex-native', permission = native ? sessionAuthorityOf(o.sessionAuthority, () => ({ workerId: l.worker.id, taskId: l.taskId, mode: l.mode })).sessionAuthority : undefined; forget(l.worker.id); active.delete(l);
      const retired = tryCatch(() => retire(l)); track(retired);
      // A model belongs to its adapter: a rotation on the same one keeps it, a switch to another does not — unless
      // the caller named the one it wants.
      const model = rotationModel(l, to, named);
      const replacement = (prepared: Prepared): Result<Leased, string> => { checkouts.drop(l); if (closed) return err(CLOSED); const owned = l.adapter === 'codex-native' ? l.retirementAuthority?.() : undefined; const allowed = owned?.ok === false ? owned : permission?.(); if (allowed?.ok === false) return err(`${NATIVE_REFUSED.authority} ${allowed.error}`); return mapErr(attempt(() => {
        const next = spawn({ adapter, worktree: l.worktree, prepared, taskId: l.taskId, mode: l.mode, ...answerSession(l), port: l.port, ...before, ...(model === null ? {} : { model }) }); return l.taskId === null ? next : lease(next, l.taskId, l.mode);
      }), (e) => e.message); };
      // A switch to another adapter is handed the folders of yours that one's CLI reads, and git is read for the shell it
      // names, both while the predecessor retires; a rotation on the same one keeps its own.
      const replaced = (): Promise<Result<Leased, string>> => Promise.all([retired, id === l.adapter ? preparedOn(l.jail) : yoursOf(adapter).then((yours): Prepared => ({ ...shellsOf(l.jail), ...yours })), l.open === true && id !== l.adapter ? gitFor({ ...l, adapter }) : undefined]).then(async ([shut, ready]) => { const stopped = l.taskId === null || !shut.ok ? ok(undefined) : await cleared(l.taskId); return !stopped.ok ? stopped : shut.ok ? replacement(ready) : err(native ? `${NATIVE_REFUSED.authority} Native predecessor retirement failed: ${shut.error.message}` : cleanupHold(shut.error)); }); return l.taskId === null ? replaced() : left.start(l.taskId, replaced);
    },
    release: async (l) => {
      await park(l);
      scratch.drop(l.worktree.path); constraints.drop(l.taskId);
      checkouts.drop(l);
      const said = toTask(o.bus, l.taskId), gone = await removeWorktree(l.worktree, { uncommitted: 'keep', said });
      // Said here, once as the task ends, and not by the sweeps that try again at every attach and merge.
      if (!gone.ok) await followedOr(l.worktree, '').then((f) => { if (!f.ok) said(`its checkout stays: ${f.error}`); });
    },
    park,
    renamed: (l, branch) => { const named = { ...l, worktree: { ...l.worktree, branch } }; for (const held of [active, parked]) if (held.delete(l)) held.add(named); checkouts.renamed(named); return named; },
    parked: holds.parked,
    waitOn: holds.waitOn,
    inherit: (taskId, worktree) => void checkouts.inherited.set(taskId, worktree), left,
    // Closed pools kept their proxy and four spare listeners until process exit (2026-11-17/18).
    close: () => close().finally(() => { o.movers?.delete(moves); unshared(); unheard(); return o.egress?.close?.(); }),
  };
};

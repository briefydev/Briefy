// What an attachment is, and what it exposes — the shapes `boot.ts` fills in and every other layer reads.
// They live here because `boot.ts` is at its line cap and the work that has to grow it is behaviour, not types
// (R6, §27.1 row 1.27 and 1.33): a declaration costs the same in either file, and the one that boots a repo is
// the one that cannot afford it.
import type { OfferDeps } from './offer-init.js';
import type { OnceFor } from './worker-parent-call.js';
import type { ChatTurn } from './chat-browse-owner.js';
import type { ContextServer } from '../workers/context-servers.js';
import type { Machine } from '../core/limits.js';
import type { Load } from '../core/pressure.js';
import type { Theme } from '../core/theme.js';
import type { SizeKeeper } from './choices.js';
import type { Net } from './offline.js';
import type { EventBus } from '../core/events.js';
import type { AuthStatus } from '../providers/auth.js';
import type { Registry } from '../tools/registry.js';
import type { TaskControls } from '../tools/types.js';
import type { AdapterId, WorkerAdapter } from '../workers/adapter.js';
import { jailForCheckout, type JailBackend } from '../workers/jail.js';
import type { Pool } from '../workers/pool.js';
import type { Fence, Sweeper } from '../workers/owned.js';
import { gitWritableOf, removeWorktree } from '../workers/worktree.js';
import { adaptersFor } from '../workers/index.js';
import type { Curator } from '../memory/curator.js';
import type { Store } from '../memory/store.js';
import type { Config, OwnCallsWord } from '../core/config.js';
import type { Result } from '../core/result.js';
import { compileMemory } from '../memory/compile.js';
import { createGoals, type Goals } from './goals.js';
import type { Asker } from './ask.js';
import type { Front } from './front.js';
import type { Handler } from './taking.js';
import type { Elsewhere } from './repo-rows.js';
import { createPlanner, type Planner } from './planner.js';
import { answerInWorker } from './worker-answer.js';
import type { Bill, Rung } from './ladder.js';
import type { TestsMode } from './tests-mode.js';
import type { Once, Zoom } from './answerer.js';
import type { Quota } from './quota.js';
import { NO_WORKER, type Assign, type Policy, type RoleReads } from './assign.js';
import type { Rooms } from './rooms.js';
import type { TaskRunner } from './tasks.js';
import type { Arbiter } from './arbiter.js';
import type { Semaphore } from '../core/semaphore.js';
import type { Fleet } from './limits.js';
import type { Warmth } from '../workers/warmth.js';
import type { Effort } from './effort.js';
import type { Profile } from './modes.js';
import type { ShadowState } from './shadow.js';
import type { PrRoad } from './pr-auto.js';
import type { Ground } from '../core/vt-talk.js';
import type { RoomCliOffer } from './rooms-api.js';
import type { SuggestMode } from './suggest-mode.js';
import type { EgressRules } from '../workers/egress.js';
import type { ToolBridge } from '../providers/mcp-rpc.js';
import type { DriveRoute } from '../drive/worker.js';
import type { DoorLook } from './gate.js';

export type BootOptions = {
  readonly cwd: string;
  /** ':memory:' for evals and tests; the daemon passes its file. */
  readonly db: string;
  /** Override detection (tests); the daemon lets R22 detection decide. */
  readonly auth?: AuthStatus;
  /** The disk a folder is on, where a test says it (`local-disk.ts diskKind`): what a birth with no card reads. */
  readonly disk?: OfferDeps['disk'];
  /** The initial `/tests` word, not written to config until the control changes it (task row 60): evals and the first
   *  run's dry run start with the pipeline whole, tester included, whatever the developer's own word is. */
  readonly tests?: TestsMode;
  /** The `/suggest` word fixed for this boot (task row 96). Omitted: the developer's own, or `off` on a store in memory
   *  — an eval or a test pays for no guess it did not ask for. */
  readonly suggest?: SuggestMode;
  /** The dial a folder nobody dialled starts on, where a test of another position or the dry run (`dry-run.ts bootFor`)
   *  says it. Omitted: `DEFAULT_PROFILE` (full-auto, switched on). A given position is a dial moved, so full-auto given here waits for its card. */
  readonly dial?: Profile;
  /** warm: spare workers boot now (daemon) · cold: workers spawn on demand · none: no worker pool (evals, tests). */
  readonly workers?: 'warm' | 'cold' | 'none';
  /** Test seam: replace the vendor adapters. */
  readonly adapters?: readonly WorkerAdapter[];
  /** Test seam: state the machine instead of reading the host (P14). The suite ran on a 2-core runner and the
   *  ceiling — correctly — held every second task; an eval asserting scheduling must say what machine it means. */
  readonly machine?: Machine;
  /** The machine's load that slows new starts (`harness/pressure.ts`): the daemon passes this host's own. Omitted, the
   *  machine is calm — a test or an eval decides on what it states, never on the load of the box it runs on. */
  readonly load?: () => Load;
  /** The share of memory the OS calls free, 0..1, that slows new starts too (S196): the daemon passes this host's own.
   *  Omitted, nothing is read and memory never presses — for the same reason as `load`. */
  readonly memory?: () => number | null;
  /** Test seam: the gate's door block; omitted, starts inspect the machine's own doors. */
  readonly doors?: DoorLook;
  /** Test seam: the PR service, like the scripted worker adapters, stays offline. */
  readonly gh?: import('./gh.js').Gh;
  /** The front the user chose; omitted → read from the config file (R22). */
  readonly preferred?: string | null;
  /** Fix the native login choice for this boot before auth detection. Evals still start from DEFAULT_CONFIG
   *  when they pass `preferred`, without reading or writing the developer's choices. */
  readonly nativeCodex?: boolean;
  /** This boot's own-calls word for its folder, kept before anything reads the switch (`own-calls-auto.ts`): a test or
   *  an eval that measures the old way says `off`, as own calls are on by default since the owner's decision 1
   *  (2026-11-16). The front is chosen at boot by the switch, so a word said after boot comes too late for it. */
  readonly ownCalls?: OwnCallsWord;
  /** Test seam: a deterministic planner (evals); the daemon plans on the front's model. */
  readonly planner?: Planner;
  /** The ladder the spec compiler expands a task line on (M17 E1, E6) — the supervisor's, cheapest rung first.
   *  An **empty** ladder is the seam every test and eval takes (`evals/scripted.ts mustBoot`): the deterministic
   *  floor still writes a spec and the verifier still runs it, and no unit test spends a real call on one.
   *  Omitted, the daemon uses every model it can field. */
  readonly supervisor?: readonly Rung[];
  /** Test seam: the supervisor's one call, for a case whose subject **is** what the supervisor answers — shadow
   *  mode's agreement rate (E83), which measures nothing if the model half cannot speak. Omitted, it is the
   *  front's own aside, which is what the daemon always uses (part E item 3). */
  readonly once?: Once;
  /** Test seam: the machine the no-second-writer fence reads before an earlier life's checkout is taken (front-door
   *  E4). Omitted, this host's (`owned.ts THIS_FENCE`), whose `ps` a seatbelt jail refuses: a restart test that is not
   *  about the fence states a machine with nothing on it, as it states `machine` and `load`. */
  readonly fence?: Fence;
  /** Test seam: the machine a worker's leg end reads (`pool.ts PoolOptions.sweeper`). Omitted, this host's: a daemon that
   *  cannot read its process table holds the leg. A boot of scripted workers states it (`evals/scripted.ts`). */
  readonly sweeper?: Sweeper;
  /** Test seam: how long a worker waits on a person before it parks (P15). Omitted, `WORKER.parkAfterMs`. */
  readonly parkAfterMs?: number;
  /** Test seam: how long one worker turn may run before its work is checkpointed. Omitted, `WORKER.turnTimeoutMs`. */
  readonly turnMs?: number;
  /** How the network is asked after a leg ended offline (`offline.ts`); a test seam. */
  readonly net?: Net;
  /** Test seam: the front's tools, for an eval whose subject is **which** tool the front reaches for and not what
   *  the tool then does (E108: a browser goal is judged by the call, on a stand with no browser). Omitted, the
   *  daemon's own registry (`tools/index.ts`). */
  readonly registry?: Registry;
};

export type Booted = {
  readonly front: Front;
  /** The same pooled browser continuation the chat uses, including its caller's stop signal. */
  readonly chatDrive?: ((turn: ChatTurn) => DriveRoute) | undefined;
  /** The auth this attachment booted with, shared by setup that loads its model catalog. */
  readonly auth: AuthStatus;
  readonly workerTools?: ToolBridge | undefined;
  /** The repo this attachment serves, as git resolves it; '' when the cwd is not a repo at all. */
  readonly repo: string;
  /** **The folder this attachment stands for**, resolved — equal to `repo` for a git folder, and the folder
   *  itself for one git has never seen (§4b). It is the key: every bare folder used to attach under `''`, one
   *  per daemon, which is why a connection already attached could not be moved onto a second one. Calls route
   *  by this and the event bus is scoped by it, so two bare folders open from one client are two attachments. */
  readonly folder: string;
  /** The `briefy.id` this attachment booted under; `''` for a folder with no repo, or one that could not be
   *  marked — what `repos.attach` compares before handing a cached attachment back (`renew.ts`). */
  readonly mark: string;
  readonly bus: EventBus;
  readonly asker: Asker;
  readonly store: Store;
  readonly curator: Curator;
  readonly runner: TaskRunner | null;
  readonly quota: Quota | null;
  readonly assign: Assign | null;
  readonly tasks: TaskControls;
  readonly goals?: Goals;
  /** The PR road (row 1): the disposition's merge on full-auto, and the watch — `tick` reads every open PR now. */
  readonly prs: PrRoad;
  /** Worker adapter ids this boot can run, for the switch menus. */
  readonly adapters: readonly AdapterId[];
  /** The adapters whose workers run on a real terminal (M17 17.2): a client attaches to those with raw keys. */
  readonly terminals: readonly AdapterId[];
  /** The theme every client paints in, off the live config (M17 17.0). */
  readonly theme: () => Theme;
  /** The cockpit's dragged edges for this folder (T20): `status` answers `read`, `cockpit.sizes` runs `keep`. */
  readonly sizes: SizeKeeper;
  /** Every repo this daemon knows besides this one, and the two writes that make one leave or come back (E7).
   *  On the attachment rather than only on the front because `^Z` is an RPC, not a line. */
  readonly elsewhere: Elsewhere;
  /** **The chat's way to `^Z`** (the owner, 2026-11-30): the table's own `undo` handler, put here when the table is built
   *  (`handlers.ts`), so "undo that" in the chat runs the very path the key does (`front-options.ts undo`). */
  readonly undoTo?: { current: Handler | null };
  /** **Read the folder again and grow where it became a repo** (item 17): a bare folder git now calls a repo at its own key
   *  boots the repo's body and swaps it in under this same attachment — same front, same handlers, same turn. One growth
   *  at a time; a failed one leaves the bare body serving, and is tried again at once only where `again` asks (an attach,
   *  a line), else after a short wait. */
  readonly grow: (o?: { readonly again?: boolean }) => Promise<Result<Growth, string>>;
  /** The growth in flight, or null: what a call that only reads the folder does not wait on (`serve.ts`). */
  readonly growing: () => Promise<Result<Growth, string>> | null;
  readonly stop: () => Promise<void>;
};

/** What `grow` found: the folder grown into a repo here, the same as it was, or a repo this attachment is not keyed by
 *  (`git init` in a folder above it, another repo at its path), which its owner drops (`repos.ts`). */
export type Growth = 'grown' | 'same' | 'elsewhere';

export type Workers = ({ readonly pool: Pool; readonly runner: TaskRunner; /** The rooms this repo has open (rooms P1b, `rooms.ts`). */ readonly rooms: Rooms; readonly quota: Quota; readonly assign: Assign; /** The one judge at the pipeline's gates (fix 3): built with the workers, because it rides their aside; the review loop is built after and takes it from here. */ readonly judge: Arbiter; /** Read when asked (task row 109): a key given while the daemon runs adds its worker. */ readonly ids: () => readonly AdapterId[]; /** What a task's `s` can move it to (row 50): each adapter, its models and their efforts. */ readonly offers: () => readonly RoomCliOffer[]; readonly terminals: readonly AdapterId[]; readonly jail: JailBackend; /** Whether a task here can hold a page (tasks 2026-09-17 row 2): the daemon's browser is installed, and an adapter can host the tool. What filing reads before it promises one. */ readonly browser: () => Promise<boolean> }) | null;

/** What the role table reads live (16.5): the developer's per-role choices, the candidate answering chat and
 *  every candidate the machine has — through a box the front fills in once it exists. */
export type RoleDeps = Required<RoleReads>;

/** What `boot.ts bootWorkers` is handed: the repo's own store, bus and asker, the daemon's shared limits, and the boxes
 *  through which it reaches a front that is built after it. Here rather than beside it for the reason this file gives. */
export type WorkerDeps = { store: Store; config: () => Config; bus: EventBus; asker: Asker; curator: Curator; profile: () => Profile; /** The colours the panes are painted in, told to a program on a worker's real terminal (`vt-talk.ts`). */ ground: () => Ground; /** The effort dial (2026-09-25): every leg reads it as it starts, and the pool reads fast mode off it at a spawn. */ effort: () => Effort; /** The `/tests` word (task row 60), read as each task compiles. */ tests: () => TestsMode; /** Whether a spawn goes in fast mode now: the dial at `low` and the owner's yes (`effort.ts wantsFast`). */ fast: () => boolean; /** The developer's code-context servers (`/context`), read at each spawn. */ context: () => readonly ContextServer[]; repo: string; slots: Semaphore; limits: Fleet; warmth: Warmth; saved: { policy: Policy; pin: string }; save: (patch: { policy?: Policy; pin?: string }) => Promise<void>; /** The live config's own save, for the owner's one model-fallback answer (`capacity.ts`). */ keep: (patch: Pick<Config, 'modelFallback'>) => Promise<void>; roles: RoleDeps; /** The supervisor's ladder for the spec compiler (M17 E1, E6) — read when a task starts, not at boot: the front does not exist yet. */ rungs: (bill?: Bill) => readonly Rung[]; /** One call on the supervisor's model, outside the conversation — the front's own aside, reached through the same box `rungs` is and for the same reason: the front is built after this. What the judge's model half, the supervisor's answerer and the arbiter at the gates all run on (part E item 3, fix 3). */ once: Once; onceFor?: OnceFor; /** The same door with a picture (T6): the eye's cloud look, on the front's supervisor; absent on a boot with no front. */ zoom?: Zoom; /** The proxy's rules for this repo's workers, from the config (scale step 2): read when the pool is made. */ egress?: EgressRules; /** A graceful stop lets the holder's rooms run on (`scale.releaseRooms`), read at the stop. */ keepRooms?: () => boolean; /** Where this repo stands with full-auto (part E item 3, split 3). The gate and the pool read `inForce` off it — full-auto asked for is not full-auto in force. Whether anyone is asked is not read off it: that is the dial as asked for (`never.ts nobodyAskedFor`). */ shadow: () => ShadowState };

/** What a folder that is not a repo is told, by the pool and by every repo call (`handlers.ts`): one sentence. It names
 *  `/init`, as the README, the doctor and the git card do, and not a bare `git init`: `/init` also writes the
 *  .gitignore and the first commit a task needs, and refuses a home folder, a whole disk or a synced folder. A fault
 *  card offers the command it names (`fault.ts fixOf`), so the old backticked `git init` was offered as a shell line. */
export const NOT_A_REPO = 'this folder is not a git repo — /init offers to make it one, or start briefy inside one';

/** Why no worker pool can boot here, in the words that fix it. One cause, not a list of three: the owner read
 *  "not a git repo, no login, or workers disabled" over a folder that was simply not a repo (R27). */
export const absentReason = (o: BootOptions, auth: AuthStatus, repo: string): string | null => {
  if ((o.workers ?? 'none') === 'none') return 'workers are off on this daemon (workers: none)';
  // The daemon's own logins boot a pool with none yet (task row 109): a key given while it runs is a worker for the next task.
  if (auth.live !== true && (o.adapters ?? adaptersFor(auth)).length === 0) return NO_WORKER;
  // The repo `attachRepo` already settled on git's word — not a second `rev-parse`, whose own failure read here
  // as "not a git repo" and turned a pool off over a project that was there (R20 review, row 4).
  if (repo === '') return NOT_A_REPO;
  return null;
};

export type WorkerSide = Pick<Booted, 'runner' | 'quota' | 'assign' | 'adapters' | 'terminals' | 'workerTools'>;
const NO_WORKERS: WorkerSide = { runner: null, quota: null, assign: null, adapters: [], terminals: [] };
/** Every shutdown stage settles before storage closes, with all failures reported after cleanup. */
export const closeInOrder = async (stages: readonly (() => void | Promise<void>)[], message: string): Promise<void> => {
  const failures: unknown[] = [];
  for (const close of stages) {
    try { await close(); } catch (cause: unknown) { failures.push(cause); }
  }
  if (failures.length > 0) throw new AggregateError(failures, message);
};
/** The worker side let go at a stop: the rooms told first, so a room's program ending with the pool is not a death
 *  to resume — it comes back at the next boot. */
export const closeWorkers = async (w: Workers): Promise<void> => {
  if (w === null) return;
  // Running work ends when the pool closes; it drains before storage closes.
  await closeInOrder([
    () => { w.rooms.shut(); },
    () => w.pool.close(),
    () => w.runner.whenIdle(),
  ], 'worker shutdown failed');
};

/** A goal's checkout belongs to the goal, not to the pool: a throwaway boot (evals, tests) takes it with it. */
export const dropGoalCheckouts = async (store: Store): Promise<void> => {
  const goals = store.goals();
  for (const g of (goals.ok ? goals.value : []).filter((row) => row.worktree !== null && row.worktree !== '')) await removeWorktree({ path: g.worktree ?? '', branch: g.branch ?? '', repo: '', base: '' });
};

/** What a boot exposes of its worker side; all null when there is no pool (not a git repo, no login, evals). */
export const fromWorkers = (w: Workers): WorkerSide => (w === null ? NO_WORKERS : { runner: w.runner, quota: w.quota, assign: w.assign, adapters: w.ids(), terminals: w.terminals, ...(w.pool.toolDoor === undefined ? {} : { workerTools: w.pool.toolDoor }) });

/** The goal runner needs the front (to plan on its model) and the controls (to start what the plan approves). */
type GoalWorkers = Pick<NonNullable<Workers>, 'assign' | 'offers'> & { readonly runner: Pick<TaskRunner, 'run' | 'running' | 'whenIdle' | 'tell' | 'resume'> };
export const goalsOf = (o: BootOptions, front: Pick<Front, 'sealed' | 'ladder'> & Partial<Pick<Front, 'sealedFor'>>, deps: { readonly store: Store; readonly bus: EventBus; readonly asker: Asker; readonly tasks: TaskControls; readonly dial: { readonly profile: Profile; readonly effort: Effort }; readonly repo: string; readonly jail: JailBackend; readonly setProfile: (p: Profile) => void; readonly legs: () => number; readonly ownCalls: () => boolean; readonly workers: GoalWorkers | null }): Goals => {
  const w = deps.workers;
  const worker = answerInWorker({ store: deps.store, bus: deps.bus, runner: w?.runner ?? null, ...(w === null ? {} : { reviewer: { assign: w.assign, offers: w.offers } }) });
  return createGoals({
    // The goal branch is verified inside the same boundary its tasks ran in; without a pool there is no branch.
    jail: (w) => jailForCheckout(deps.jail, w.path, gitWritableOf(w.path)),
    tasks: deps.tasks, reviewing: deps.tasks.reviewing, running: (taskId) => w?.runner.running(taskId) ?? false, whenIdle: (taskId) => w?.runner.whenIdle(taskId) ?? Promise.resolve(),
    store: deps.store,
    bus: deps.bus,
    asker: deps.asker,
    planner: o.planner ?? createPlanner({ once: front.sealed, ...(front.sealedFor === undefined ? {} : { onceFor: front.sealedFor }), store: deps.store, repo: deps.repo, effort: () => deps.dial.effort, legs: deps.legs, ownCalls: deps.ownCalls, worker }),
    ownCalls: deps.ownCalls, worker,
    reviewerFor: (against) => w?.assign.roles(against).find((r) => r.role === 'reviewer')?.model ?? '',
    rungs: (bill) => deps.ownCalls() ? [] : o.supervisor ?? front.ladder(bill),
    start: deps.tasks.start,
    profile: () => deps.dial.profile,
    setProfile: deps.setProfile,
    // The repo this attachment is on, as its tasks have it — not the folder the client stands in. On a bare
    // folder that is '', which is the one word `openBranch` reads to run the goal's tasks with no branch; the raw
    // folder read as a repo there, and every goal on one opened with `no goal branch: … not a git project yet`.
    repo: deps.repo,
    rules: () => compileMemory(deps.store, deps.repo),
    pin: deps.tasks.pin,
  });
};

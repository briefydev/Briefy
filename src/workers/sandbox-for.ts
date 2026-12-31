// Whether a worker starts open, with no sandbox: decided here alone, at each start (`pool.ts spawn`).
import type { EventBus } from '../core/events.js';
import { causeIn } from '../core/fault.js';
import type { Mode } from '../core/intent.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { ownWorkOpens } from '../core/setting.js';
import type { RoomCli, RoomDoor, RoomPermit, RoomSpawn, SpawnOptions, WorkerAdapter, WorkerRef } from './adapter.js';
import type { CommandShell } from './open-launch.js';
import type { RoomPush, SessionReads } from './session-calls.js';
import type { Egress } from './egress.js';
import { answered, CONFIG_HOOKS_FROM, pastSandbox, terminalWay, type ReadWay, type Way, type WorkerGitResult } from './worker-git.js';
import type { detectJailBackend, JailBackend } from './jail.js';
import type { TerminalEnvironment } from './terminal-env.js';
import { secretsHidden } from '../providers/keys.js';
import type { RanAs, SharedRun } from '../memory/work-origin.js';

/** A review, or an answer read off the checkout: the sandbox is what keeps the checkout read-only for it. */
type Asked = { readonly mode: Mode; readonly answer?: true | undefined };
export const readsOnly = ({ mode, answer }: Asked): boolean => mode === 'review' || answer === true;

/** What an open worker is started with in the sandbox's place (`tools/worker-launch.ts`). */
export type OpenLaunch = {
  /** How this git, run in these shells of a worker's or a terminal's, asks at a push, or why it could not. */
  readonly way: ReadWay;
  /** What the user is told of the other gits such a command could start, where the first asks in this `way`. */
  readonly others: (folder: string, way: Way, terminal?: TerminalEnvironment) => Promise<readonly string[]>;
  readonly launch: (cwd: string, onPermission: SpawnOptions['onPermission'], run?: Pick<WorkerRef, 'cliDecides' | 'hooksFolder'>) => Pick<SpawnOptions, 'asYou' | 'onPermission'>;
};
/** The same for a session, whose holder starts it and puts its calls and its pushes to the daemon. */
export type SessionLaunch = OpenLaunch & { readonly session: (given: { readonly cwd: string; readonly reads: SessionReads; readonly permit: RoomSpawn['permit']; readonly told: RoomSpawn['told']; /** Aborted once its task goes on in the sandbox. */ readonly leaves?: AbortSignal | undefined; /** Whether full-auto is in force for it now. */ readonly fullAuto?: (() => boolean) | undefined }) => Pick<RoomSpawn, 'asks' | 'card' | 'push' | 'permit' | 'told'>; /** Asks about a push of what a closed session left running. */ readonly left: (onPermission: SpawnOptions['onPermission']) => RoomPush };

type Machine = { readonly jail: JailBackend; readonly repo: string };
const isOpen = (repo: string): boolean => ownWorkOpens(repo);
const mayOpen = ({ capability }: Pick<WorkerAdapter, 'capability'>): boolean => capability.mayOpen !== undefined;
/** Whether that repo's own work may open, by its setting and its adapters now and what this machine was found to confine with
 *  at boot: what work keeps as it is filed (`memory/work-origin.ts`). Where no adapter may, it is told what all other work is. */
export const couldOpen = ({ jail, repo, adapters }: { readonly jail: ReturnType<typeof detectJailBackend>; readonly repo: string; readonly adapters: () => readonly Pick<WorkerAdapter, 'capability'>[] }): boolean =>
  jail.ok && jail.value !== 'off' && isOpen(repo) && adapters().some(mayOpen);

type Start = Asked & { /** Why the start before this one ended, which this one is in the sandbox for. */ readonly sandboxedFor?: string | undefined; /** Undefined for a name no adapter has. */ readonly adapter: Pick<WorkerAdapter, 'capability' | 'ownSandbox' | 'unasked'> | undefined; /** Null for a warm spare, which has no task yet. */ readonly taskId: string | null; readonly room?: { readonly door: Pick<RoomDoor, 'resident' | 'own' | 'boxes'>; readonly spawn?: { readonly cli: Pick<RoomCli, 'boxed'>; readonly permit?: RoomPermit; readonly token?: string | null } } | undefined };
/** A pool's starts. `jail`: what this machine confines a worker with. One that confines nothing (`BRIEFY_JAIL=off`) opens
 *  no worker: it runs work from every sender alike. `traced`: whether a task leads back to a line the user typed at this
 *  machine, and was able to open as it was filed (`memory/work-origin.ts`). `terminalOf`: the environment of the terminal it was typed in, while that is held.
 *  `started`: hears how each worker that may change a task's work is started, a session's CLI too. `ranSandboxed`: whether one
 *  of them was sandboxed, those of the tasks `but` left out. `liveAs`: how the task's session runs now, asked of the program that holds it, or null where none does.
 *  `sharedRun`: what the checks of whole pieces of work run with. `onPermission`: the gate a push of theirs is put to. `open`: absent, no worker opens. */
type Pool = Machine & { readonly bus: EventBus; readonly egress?: Egress; readonly traced?: (taskId: string) => boolean; readonly terminalOf?: (taskIds: readonly string[]) => TerminalEnvironment | undefined; readonly started?: (taskId: string, as: RanAs) => void; readonly ranSandboxed?: (taskId: string, but?: ReadonlySet<string>) => boolean; readonly liveAs?: (taskId: string) => Promise<Result<RanAs | null, string>>; readonly sharedRun?: (works: readonly string[]) => SharedRun; readonly onPermission?: (ref: WorkerRef, ...asked: Parameters<SpawnOptions['onPermission']>) => ReturnType<SpawnOptions['onPermission']>; readonly open?: OpenLaunch };

/** A start, and once more where it ended because its worker could not open: that one is in the sandbox, on the same CLI,
 *  and is given why. */
export const startedIn = async <T extends { readonly outcome: Result<unknown, string>; readonly touched: boolean }>(start: (sandboxedFor?: string) => Promise<T>): Promise<T> => {
  const first = await start();
  if (first.touched || first.outcome.ok) return first;
  const cause = causeIn(first.outcome);
  return cause?.kind === 'sandbox' ? start(cause.why ?? first.outcome.error) : first;
};

/** What one launch of a worker is started with; empty for one in the sandbox. */
export type Launched = Partial<ReturnType<OpenLaunch['launch']>> & Pick<SpawnOptions, 'terminal'>;
/** Of it, what the project's checks of its work run with, in the sandbox's place (`check-door.ts`). */
export type Checking = Pick<Launched, 'terminal' | 'asYou'>;
/** What makes such a check run open: one with nothing to ask at a push stays in the sandbox. */
export type Opened = Checking & { readonly asYou: NonNullable<Launched['asYou']> };
/** What a check that stands for whole pieces of work runs with (`shared-checks.ts`): what an open worker's does, until some of
 *  that work `left` for the sandbox, or why it runs in the sandbox though its workers did not. Null: as every such check. */
export type SharedWith = { readonly opened: Opened; readonly left: () => boolean } | { readonly boxed: string } | null;
type Launching = (cwd: string, onPermission: SpawnOptions['onPermission']) => Launched;
/** How a worker runs: `run` goes on its lease and to the gate, `launch` into its spawn, `checks` to what its checks run with.
 *  An open one is given no proxy. `joins`: a session is taken up open only as it runs now, and a new program is sandboxed. */
type Runs = { readonly run: Pick<WorkerRef, 'open' | 'cliDecides' | 'hooksFolder'>; readonly egress: Egress | undefined; readonly launch: Launching; readonly checks: Launching; readonly joins?: boolean };
const NOTHING: Launching = () => ({});

/** A session's holder starts it, and reads its git itself in its CLI's shell. */
const sessionOpens = ({ door }: NonNullable<Start['room']>): boolean => door.resident === true && door.own !== undefined;

/** The shell a repository's checks run in. */
const CHECK_SHELL: CommandShell = '/bin/sh';
/** The shell git is read in for a start, beside the checks': a worker's commands' own; undefined for what cannot open. */
const shellOf = ({ adapter, room }: Start): CommandShell | undefined => {
  if (room === undefined) return adapter?.capability.mayOpen;
  return sessionOpens(room) ? CHECK_SHELL : undefined;
};

/** Said where a start meets no reading: the user opened their work, or the task became known as theirs, after it began. */
const UNREAD = 'whether git asks at a push is read as a task starts, and this one had started';

/** …and of its CLI's own sandbox, as the row says it. */
const UNREAD_BOX = 'whose settings are read as a task starts, and this one had started';

/** …and of the other settings of its CLI. */
const UNREAD_SETTINGS = 'the settings of its CLI are read as a task starts, and this one had started';

/** Said where nothing else keeps a start in the sandbox: what an earlier one left in the checkout is read as configuration. */
const STAYS = 'work on this task, or work it builds on, ran in the sandbox, so it stays there; a new task starts with no sandbox';

/** Said where the shells there are do not hold the one a worker's commands run in. */
const NO_SHELL = 'there is no bash or zsh to read git in, and its commands run in one';

/** How git asks, read in the shells that commands run in: the one way it has in all of them. */
const askedIn = (open: OpenLaunch, shells: readonly CommandShell[]): ReadWay => (file, { env, each }) => {
  const own = each.filter((one) => shells.includes(one.shell)), missing = shells.some((shell) => !own.some((one) => one.shell === shell));
  return missing && each.length > 0 ? Promise.resolve(err(NO_SHELL)) : answered(() => open.way(file, { env, each: own }));
};
/** The workers' git as `read` has it, once more where that failed: a git that is not there has been read, and a slow
 *  login shell has been asked twice already. */
const readAgain = async (read: () => Promise<WorkerGitResult>): Promise<WorkerGitResult> => {
  const git = await read();
  return git.ok || git.missing === 'git' || git.slow === true ? git : read();
};
const readIn = (git: WorkerGitResult): Result<Way, string> => (git.ok ? git.value.way ?? err(UNREAD) : git);
/** What a run whose git asks this way carries. */
const pointed = (way: Way): Pick<WorkerRef, 'hooksFolder'> => (way === 'folder' ? { hooksFolder: true } : {});

/** Said where an open worker's terminal is not to be had: Briefy was restarted, or lines of terminals that differ asked for the work. */
const NO_TERMINAL = 'The environment of the terminal this task was typed in is not available, so its workers start with the few variables every worker is given';

/** Said where an open worker's git asks from Briefy's hooks folder, which a program that installs hooks finds as git's own. */
const FOLDER = `On this git, a command or a check of this task that installs git hooks may fail: run it yourself, in your own terminal. Hooks already installed run as usual. Where git runs hooks set in its config, as from ${CONFIG_HOOKS_FROM} on, there is no such limit.`;

/** What a push of a check is told once some of the work it stands for left for the sandbox. */
const LEFT = { refused: 'the work these checks are run for is no longer yours alone, so it goes on in the sandbox' };

/** One pool's starts. What its git was last read to do is kept here, so each start that it alone keeps in the sandbox says
 *  why on its task's row, whichever way it came: a claim, a spare taken as it is, a rotation or a reopening. */
export const opensOn = (pool: Pool): {
  /** Whether a claim opens, asked before a spare is taken as it is. */
  readonly opens: (s: Start) => boolean;
  readonly runsOf: (s: Start) => Runs;
  /** The workers' git as `read` has it, asked, before a claim that nothing else keeps in the sandbox, whether it asks at a
   *  push. A rotation onto another CLI asks for its own; any other, and a reopening, go by the last reading. */
  readonly readGit: (s: Start, read: (asks?: ReadWay) => Promise<WorkerGitResult>) => Promise<WorkerGitResult>;
  /** Told of a session asked for with no sandbox, and what ends once its holder has said how it runs. */
  readonly answering: (taskId: string, until: Promise<unknown>) => void;
  /** Waits for the sessions of related work that are still to say how they run, where nothing else keeps this task in the sandbox. */
  readonly settled: (taskId: string | null) => Promise<void>;
  /** What the checks of all these pieces of work run with, asked before each checkout of theirs is cut. */
  readonly shared: (works: readonly string[]) => Promise<SharedWith>;
} => {
  /** By the shell commands run in: how a git asks at a push, or why no worker opens on it. The git of a terminal, or, under
   *  the pool, the workers' own. */
  const readings = new WeakMap<object, Map<CommandShell, Result<Way, string>>>();
  /** By CLI: how its own sandbox may be on, as last read. */
  const boxes = new Map<string, string | undefined>();
  const boxOf = ({ capability: { id }, ownSandbox }: NonNullable<Start['adapter']>): string | undefined => (ownSandbox === undefined || boxes.has(id) ? boxes.get(id) : UNREAD_BOX);
  /** By task, for the start it last claimed alone: what the one before ended on, or what its CLI's settings, read for it,
   *  keep it in the sandbox for; null where that is nothing. */
  const claimed = new Map<string, string | null>();
  /** Why the settings of its CLI, read now, keep a start in the sandbox, or null. */
  const keptBySettings = async ({ capability: { id }, ownSandbox, unasked }: NonNullable<Start['adapter']>, way: Way): Promise<string | null> => {
    if (way === 'folder' && ownSandbox !== undefined) boxes.set(id, await ownSandbox(pool.repo));
    return await unasked?.read?.(pool.repo) ?? null;
  };
  /** Those settings are read where nothing else keeps the start in the sandbox. A session's holder reads them itself. */
  const claim = async ({ adapter, room, taskId, sandboxedFor }: Start, way: Result<Way, string>): Promise<void> => {
    if (room !== undefined || adapter === undefined || taskId === null) return;
    const why = sandboxedFor ?? (way.ok ? await keptBySettings(adapter, way.value) : undefined);
    if (why === undefined) claimed.delete(taskId); else claimed.set(taskId, why);
  };
  /** What the settings of its CLI keep an open worker in the sandbox for, by what was read for this start, or null. */
  const settingsKeep = (read: string | null | undefined, { unasked }: NonNullable<Start['adapter']>): string | null =>
    unasked?.why(pool.repo) ?? (read === undefined && unasked?.read !== undefined ? UNREAD_SETTINGS : null);
  const terminalOf = ({ taskId }: Start): TerminalEnvironment | undefined => (taskId === null ? undefined : pool.terminalOf?.([taskId]));
  /** A reading kept, and what it says: git's own words can hold a variable of the terminal's. */
  const keep = (under: object, shell: CommandShell, said: Result<Way, string>): Result<Way, string> => {
    const way = said.ok ? said : err(secretsHidden(said.error));
    readings.set(under, (readings.get(under) ?? new Map<CommandShell, Result<Way, string>>()).set(shell, way));
    return way;
  };
  /** The reason each task's row last gave, so one start asked about twice, or a rotation, does not repeat it. */
  const said = new Map<string, string>();
  const set = (): boolean => pool.jail !== 'off' && isOpen(pool.repo);
  const theirs = ({ taskId }: Pick<Start, 'taskId'>): boolean => set() && taskId !== null && pool.traced?.(taskId) === true;
  // A note that cannot be kept must not stop the start it is about.
  const note = (taskId: string, detail: string): void => { pool.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }, { onPersistError: 'deliver' }); };
  const tell = (taskId: string, why: string): void => {
    if (said.get(taskId) === why) return;
    said.set(taskId, why);
    note(taskId, `This task runs in Briefy’s sandbox: ${why}`);
  };
  /** What each task's row has been told that changes nothing about where it runs. */
  const told = new Set<string>();
  const once = (taskId: string | null, text: string): void => {
    const key = `${String(taskId)} ${text}`;
    if (taskId === null || told.has(key)) return;
    told.add(key);
    note(taskId, text);
  };
  /** No start waits for this: it changes nothing about how the task runs. */
  const tellOthers = async (taskId: string, others: () => ReturnType<OpenLaunch['others']>): Promise<void> => {
    const found = await tryCatch(others);
    for (const text of found.ok ? found.value : [`The other gits on the PATH could not be read: ${found.error.message}`]) once(taskId, secretsHidden(text));
  };
  /** The tasks whose session runs open now, as its holder last said. */
  const live = new Set<string>();
  const joins = ({ taskId, room }: Start): boolean => room !== undefined && taskId !== null && live.has(taskId);
  /** The tasks with a session whose holder has not said how it runs, each with what ends once it has. */
  const answers = new Map<string, Promise<void>>();
  const answering = (taskId: string, until: Promise<unknown>): void => {
    const over = (): void => { if (answers.get(taskId) === kept) answers.delete(taskId); }, kept: Promise<void> = until.then(over, over);
    answers.set(taskId, kept);
  };
  /** Until it is answered its row counts as sandboxed, and a task started on that is kept in the sandbox for good. */
  const settled = async (taskId: string | null): Promise<void> => {
    if (taskId === null || !theirs({ taskId })) return;
    while (pool.ranSandboxed?.(taskId) === true && !pool.ranSandboxed(taskId, new Set(answers.keys()))) await Promise.race(answers.values());
  };
  /** By task, why its CLI's settings keep its session in the sandbox, as they were last read. */
  const setSo = new Map<string, string | null>();
  /** The user is asked for nothing that would not change this start. */
  const mayAsk = (s: Start, way: Result<Way, string>): boolean => way.ok && s.room?.spawn?.cli.boxed === undefined && !(s.taskId !== null && pool.ranSandboxed?.(s.taskId) === true) && !joins(s);
  const readSettings = async (s: Start, terminal: TerminalEnvironment | undefined, way: Result<Way, string>): Promise<void> => {
    const { taskId, room } = s, boxes = room?.door.boxes, spawn = room?.spawn;
    if (taskId === null) return;
    const env = terminal?.variables() ?? process.env, ask = mayAsk(s, way) ? spawn?.permit : undefined;
    setSo.set(taskId, boxes === undefined ? null : await boxes({ repo: pool.repo, env, ask, keyed: typeof spawn?.token === 'string' }));
  };
  /** What was last read of that git, or why its CLI, by its version or its settings, keeps the program in the sandbox. */
  const readFor = (s: Start, shell: CommandShell): Result<Way, string> => {
    const boxed = s.room?.spawn?.cli.boxed ?? setSo.get(s.taskId ?? '') ?? null;
    return boxed === null ? readings.get(terminalOf(s) ?? pool)?.get(shell) ?? err(UNREAD) : err(boxed);
  };
  /** How the git a new program starts in this shell asks at a push, or what keeps that program in the sandbox. */
  const wayIn = (s: Start, shell: CommandShell): Result<Way, string> => {
    const read = readFor(s, shell);
    return read.ok && s.taskId !== null && pool.ranSandboxed?.(s.taskId) === true ? err(STAYS) : read;
  };
  /** The same for a worker, where its CLI's own sandbox and settings allow it too. */
  const workerWay = (s: Start, shell: CommandShell, adapter: NonNullable<Start['adapter']>): Result<Way, string> => {
    const read = s.taskId === null ? undefined : claimed.get(s.taskId);
    // Before git's answer: a start kept here counts as sandboxed at once, and git's answer would then be that alone.
    if (typeof read === 'string') return err(read);
    const way = pastSandbox(wayIn(s, shell), boxOf(adapter)), why = way.ok ? settingsKeep(read, adapter) : null;
    return why === null ? way : err(why);
  };
  /** The same of an open start, or why it is none. */
  const wayFor = (s: Start, adapter: NonNullable<Start['adapter']>): Result<Way, string> => {
    const shell = shellOf(s);
    if (shell === undefined) return err(`Briefy cannot run ${adapter.capability.id} outside it yet`);
    // A session's holder reads that of its CLI itself, the project's settings included.
    const way = s.room === undefined ? workerWay(s, shell, adapter) : wayIn(s, shell);
    // A program that runs goes on as it is.
    return !way.ok && joins(s) ? ok('config') : way;
  };
  const launchFor = (s: Start): { readonly open: OpenLaunch; readonly way: Way } | undefined => {
    if (pool.open === undefined || s.adapter === undefined || s.taskId === null || readsOnly(s) || !theirs(s)) return undefined;
    const way = wayFor(s, s.adapter);
    if (!way.ok) { tell(s.taskId, way.error); return undefined; }
    said.delete(s.taskId);
    return { open: pool.open, way: way.value };
  };
  /** Kept with the task before the start: a start that then fails counts all the same. */
  const starting = (s: Start, as: RanAs): void => { if (s.taskId !== null && !readsOnly(s)) pool.started?.(s.taskId, as); };
  /** Has a session's holder say how it runs before anything is decided of it, and keeps that with the task. */
  const joinedAs = async ({ taskId, room }: Start): Promise<Result<void, string>> => {
    if (room === undefined || taskId === null || pool.liveAs === undefined) return ok(undefined);
    const runs = await pool.liveAs(taskId);
    live.delete(taskId);
    if (!runs.ok) return runs;
    if (runs.value !== null) pool.started?.(taskId, runs.value);
    if (runs.value === 'open') live.add(taskId);
    return ok(undefined);
  };
  const sharedNow = (works: readonly string[]): SharedRun => (set() ? pool.sharedRun?.(works) ?? null : null);
  /** An open session: its way out and its launch are its holder's, and its checks alone are launched here. */
  const sessionRuns = (s: Start, open: OpenLaunch): Runs => {
    const terminal = terminalOf(s), way = wayIn(s, CHECK_SHELL), run = way.ok ? pointed(way.value) : {};
    return { run: { open: true }, egress: pool.egress, launch: NOTHING, checks: (cwd, onPermission) => ({ ...open.launch(cwd, onPermission, run), terminal }), joins: joins(s) && !way.ok };
  };

  return {
    answering, settled,
    opens: (s) => {
      const open = launchFor(s) !== undefined;
      if (!open) starting(s, 'sandboxed');
      return open;
    },
    runsOf: (s) => {
      const opens = launchFor(s);
      // A session's is kept once its holder has said how it runs (`sandbox-move.ts sessionOf`).
      if (opens === undefined || s.room === undefined) starting(s, opens === undefined ? 'sandboxed' : 'open');
      if (opens === undefined) return { run: {}, egress: pool.egress, launch: NOTHING, checks: NOTHING };
      const { open, way } = opens, terminal = terminalOf(s);
      if (s.room !== undefined) return sessionRuns(s, open);
      if (terminal === undefined) once(s.taskId, NO_TERMINAL);
      if (way === 'folder') once(s.taskId, FOLDER);
      const run: Runs['run'] = { open: true, ...pointed(way), ...(s.adapter?.capability.cliDecides === true ? { cliDecides: true } : {}) };
      const launch: Launching = (cwd, onPermission) => ({ ...open.launch(cwd, onPermission, run), terminal });
      return { run, egress: undefined, launch, checks: launch };
    },
    readGit: async (s, read) => {
      const { open } = pool, shell = shellOf(s);
      if (open === undefined || shell === undefined || readsOnly(s) || !theirs(s)) return read();
      await settled(s.taskId);
      const known = await joinedAs(s);
      if (!known.ok) return { ok: false, error: `how this session runs could not be read: ${known.error}` };
      const terminal = terminalOf(s), under = terminal ?? pool;
      // Its checks run in `CHECK_SHELL`, whichever shell its commands run in: git must ask in both, in one way.
      const asks = askedIn(open, [shell, CHECK_SHELL]);
      const [git, found] = await (terminal === undefined ? readAgain(() => read(asks)).then((own) => [own, readIn(own)] as const) : Promise.all([read(), terminalWay(pool.repo, terminal, asks)]));
      await claim(s, found);
      const way = keep(under, shell, found);
      await readSettings(s, terminal, way);
      if (way.ok && s.taskId !== null) void tellOthers(s.taskId, () => open.others(pool.repo, way.value, terminal));
      return git;
    },
    shared: async (works) => {
      const { open, onPermission } = pool, now = sharedNow(works), taskId = works[0];
      if (now === null || open === undefined || onPermission === undefined || taskId === undefined) return null;
      if ('boxed' in now) return now;
      const { terminal } = now, way = keep(terminal, CHECK_SHELL, await terminalWay(pool.repo, terminal, askedIn(open, [CHECK_SHELL])));
      if (!way.ok) return { boxed: way.error };
      const left = (): boolean => { const then = sharedNow(works); return then === null || 'boxed' in then || !then.terminal.sameAs(terminal); };
      const ref: WorkerRef = { workerId: `checks-${taskId}`, taskId, mode: 'implement', open: true, ...pointed(way.value) };
      const { asYou } = open.launch(pool.repo, async (req, signal) => {
        const said = left() ? LEFT : await onPermission(ref, req, signal);
        return left() ? LEFT : said;
      }, ref);
      return asYou === undefined ? null : { opened: { terminal, asYou }, left };
    },
  };
};

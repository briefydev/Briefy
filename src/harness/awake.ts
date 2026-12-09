// The machine stays awake while work runs (part E item 4), and sleeps again when none does.
//
// Work is unattended by design: the owner walks away, the lid goes down, and on both platforms the system idles to
// sleep with workers mid-leg. A goal was the first case; the phone made every task one (the owner, 2026-10-01: a
// line sent from the phone while away is a task nobody watches). So the daemon takes **one** power assertion while
// any goal runs, any task has a worker, any room's CLI is at work, or a task's start is promised for a named hour, and
// gives it back at the last — one, however much runs, because it is a fact about the machine and not about the work.
//
// Two things matter about the child that holds it, and both are in the command rather than in bookkeeping of
// ours. It **dies with the daemon**: each platform's command watches this pid and exits when it goes, so a
// daemon killed with -9 leaves nothing behind holding the machine up — a loop of our own would have had to be
// killed by the process that just died. And it **never outlives the last goal**: `release` kills it, nothing
// else can take one, and stopping the keeper releases whatever it holds.
//
// Idle sleep only, deliberately: the work is the point, the screen is not, and an assertion that kept a
// display lit all night would be switched off inside a week.
import { spawn } from 'node:child_process';
import type { EventBus, Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { sameKey } from '../core/same-path.js';
import { startsAt } from '../core/wait.js';
import { goalIn, taskIn, type Store } from '../memory/store.js';
import type { RoomState } from '../workers/room-signals.js';
import { realAfter, type After } from './idle.js';

/** Taking the assertion, and giving it back. This is the seam: a test hands in a fake that records, and the
 *  lifecycle — one hold for two goals, released once at the last — is then the whole of what there is to check
 *  without asking an operating system to go to sleep. */
export type Hold = () => () => void;

/** How long a hold lasts: while the daemon's `pid` lives, or a bridge's `seconds` past its stop. */
export type Until = { readonly pid: number } | { readonly seconds: number };

/** The command that holds this machine awake, watching `pid` so it goes when the daemon does, or for `seconds` — or
 *  null where the platform has nothing of the kind and the honest answer is that the machine may sleep. */
export const awakeCommand = (platform: string, until: Until): readonly string[] | null => {
  // `-i` prevents idle *system* sleep and nothing else; `-w` makes the tool wait on our pid and exit with it.
  if (platform === 'darwin') return ['caffeinate', '-i', ...('pid' in until ? ['-w', String(until.pid)] : ['-t', String(until.seconds)])];
  // The inhibitor holds for as long as its child runs, so the child is a wait on our pid — `tail --pid` exits
  // the moment that process does, which is the same guarantee `caffeinate -w` gives for free.
  if (platform === 'linux') return ['systemd-inhibit', '--what=idle:sleep', '--who=briefy', '--why=planned work is running', '--mode=block', ...('pid' in until ? ['tail', '-f', `--pid=${String(until.pid)}`, '/dev/null'] : ['sleep', String(until.seconds)])];
  return null;
};

/** The real assertion. A platform with no command, or a machine with no such binary, simply may sleep: that is
 *  worth no error and no card, because nothing else about the run changes. A bridge is a session of its own, so it
 *  outlives the daemon and whatever stops the daemon's group. */
const spawnFor = (until: Until): (() => void) => {
  const command = awakeCommand(process.platform, until);
  if (command === null) return () => undefined;
  const [file, ...args] = command;
  const child = spawn(file ?? '', args, { stdio: 'ignore', detached: 'seconds' in until });
  child.on('error', () => undefined);
  // The assertion is the machine's, not this event loop's: an unref'd child never holds the daemon open, and
  // it still dies with it, because the command above is watching the pid rather than the pipe.
  child.unref();
  return () => {
    child.kill();
  };
};
const spawnHold: Hold = () => spawnFor({ pid: process.pid });

/** **No gap at a restart** (2026-10-29 03:30): the old daemon's hold died with it at 03:30:41, macOS chose idle sleep
 *  with nothing held, and the new daemon's hold at 03:30:44 came too late — the machine slept under its goal until
 *  04:53. So a daemon that stops while it holds hands the machine to a bridge first, before its own hold goes, long
 *  enough for the next daemon to take its own (that boot took 4 s), and gone by itself where none comes. */
const BRIDGE_SECONDS = 120;
const spawnBridge = (): void => {
  spawnFor({ seconds: BRIDGE_SECONDS });
};

export type Awake = {
  /** Whether an assertion is held right now — what the lifecycle test reads, and what `pmset` should agree with. What
   *  holds the machine holds the daemon too (`idle.ts Holds.working`). */
  readonly holding: () => boolean;
  /** Whether the same work holds one repo — by the folder its events are stamped with: what keeps that repo's
   *  attachment from stopping when nobody stands in it (`idle.ts idleRepos`). */
  readonly holdingIn: (folder: string) => boolean;
  readonly stop: () => void;
};

export type AwakeOptions = {
  readonly bus: EventBus;
  /** Goals already running when the daemon started: a restart picks them back up (`goals.resume`) without an
   *  approval to hear, and a machine that slept through the work it resumed would be the same defect. */
  readonly store: Pick<Store, 'goals' | 'goal' | 'task'>;
  /** Running goals whose folder is not on this machine (`gone-away.ts`): nothing of them can move, so they hold nothing
   *  until something does — the folder is back, and an event names them. */
  readonly away?: ReadonlySet<string>;
  readonly hold?: Hold;
  /** Lid-closed mode's heartbeat (`lid.ts lidHold`), taken and let go with the hold: the daemon passes it always, and
   *  it writes nothing while the owner has not turned lid mode on. */
  readonly lid?: Hold;
  /** The bridge a stop hands a held machine to (`BRIDGE_SECONDS`). */
  readonly bridge?: () => void;
  /** The quiet clock (`QUIET_MS`): a test's, or the real one. */
  readonly after?: After;
  readonly log?: (line: string) => void;
};

const MINUTE_MS = 60_000;
const QUIET_MINUTES = 60;

/** **A goal that reads `running` holds the machine only while something moves** (the owner, 2026-11-23). g292 read
 *  `running` for eight days with no worker on any task of it — two of them paused, nothing queued, so no `goal.done`
 *  or `goal.dropped` was ever coming — and each daemon since took the hold at its start and never gave it back. A
 *  goal's own hold is for the gaps between its workers: landing, its branch's checks, the next task's start. So it
 *  lasts this long past the last movement — work starting or ending, or an event that names a running goal — and a
 *  worker holds the machine for itself throughout, as it always did. Anything moving takes the hold back. */
const QUIET_MS = QUIET_MINUTES * MINUTE_MS;

const RUNNING = 'running';

/** Each running goal whose folder is here, with the repo it belongs to. */
const runningGoals = (store: Pick<Store, 'goals'>, away?: ReadonlySet<string>): readonly (readonly [string, string])[] => {
  const rows = store.goals();
  return rows.ok ? rows.value.filter((g) => g.state === RUNNING && away?.has(g.id) !== true).map((g) => [g.id, g.repo ?? ''] as const) : [];
};

/** A goal's whole life, as the bus tells it: approval or recovery starts it, done or dropped ends it, and so does a wait:
 *  nothing of it moves until a person answers. A goal parked at its
 *  ceiling or at its second parked task also emits `goal.dropped` with state awaiting: all interruption outcomes
 *  stop activity, so the machine is let go once the work stops rather than
 *  at whatever hour somebody comes back to it. */
const goalOf = (e: Stamped): { readonly goalId: string; readonly running: boolean } | null => {
  if (e.type === 'goal.approved' || e.type === 'goal.resumed') return { goalId: e.goalId, running: true };
  return e.type === 'goal.done' || e.type === 'goal.dropped' || e.type === 'goal.waiting' ? { goalId: e.goalId, running: false } : null;
};

/** A room's CLI at work: answering a prompt, or starting to. At `idle` it waits on you, and a machine held up for a
 *  room nobody comes back to would never sleep again. */
const AT_WORK: ReadonlySet<string> = new Set<string>(['starting', 'working'] satisfies readonly RoomState[]);

/** **Once the work stops — not when the goal says it has** (R20 pass 6, B6). A parked goal is `dropped` the moment
 *  it parks, and its workers are still mid-leg: a pause lands at each worker's next checkpoint. Letting go on the
 *  goal's word slept the machine under them, and a `/resume` never took the hold back. So a task that has a worker
 *  holds the machine, from its start to its end, whatever its goal says meanwhile — and a task on its own does too.
 *  A room holds it only while its CLI is at work (`room.state`), not for as long as it is open. */
/** **The chat answering is work too**: a long chat build held nothing, so lid-closed mode let the Mac sleep under it
 *  (owner's walk, 2026-12-04). Keyed by repo, since turn ids repeat across repos. Undefined: not a turn event. */
const chatOf = (e: Stamped): { readonly taskId: string; readonly working: boolean } | null | undefined => {
  if (e.type === 'turn.started') return e.kind === 'chat' || e.kind === 'event' ? { taskId: `chat:${e.repo ?? ''}:${e.turnId}`, working: true } : null;
  return e.type === 'turn.done' || e.type === 'turn.error' ? { taskId: `chat:${e.repo ?? ''}:${e.turnId}`, working: false } : undefined;
};

const workerOf = (e: Stamped): { readonly taskId: string; readonly working: boolean } | null => {
  // Every way a task's work ends: done, failed, paused, or dropped (a room spec that was not taken, R20 review).
  if (e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused' || e.type === 'task.dismissed') return { taskId: e.taskId, working: false };
  const chat = chatOf(e);
  if (chat !== undefined) return chat;
  if (e.type === 'task.started') return e.room === true ? null : { taskId: e.taskId, working: true };
  return e.type === 'room.state' ? { taskId: e.taskId, working: AT_WORK.has(e.state) } : null;
};

/** **A goal carried on with no word of it on the bus** — the task it waited on left the crew or freed another, its
 *  judgment asked again — holds again at the next thing that moves it: an event that names it, or a worker of it ending.
 *  Its row says whether it runs; read by its key, never off a listing. */
const carriedOn = (store: Pick<Store, 'goal' | 'task'>, e: Stamped): string | null => {
  const ended = workerOf(e);
  const goalId = 'goalId' in e ? e.goalId : ended?.working === false ? taskIn(store, ended.taskId)?.goalId : null;
  return goalId !== null && goalId !== undefined && goalIn(store, goalId)?.state === RUNNING ? goalId : null;
};

/** **A start Briefy promised for a named hour holds as work does.** A task waiting at its gate for its plan's window
 *  (`gate.ts waitOutQuota`) has no worker, and the one alert that says `resumes 02:30` names no goal: the quiet time ran
 *  out under it, the machine slept, the daemon and the folder's attachment went at their idle checks, and the start the
 *  row promised never came. So it holds — the machine, and through `holding` and `holdingIn` the daemon and the folder
 *  — from that alert until the task starts or ends, or the quiet time past its hour where neither is heard. Only a
 *  reset the vendor named is a promise (`wait.ts startsAt`): a backoff of ours, tried again every few minutes for as
 *  long as the vendor says no, holds nothing, or it would hold for good. A worker waiting mid-leg holds for itself,
 *  as it always did, and no start is coming to end a promise of its. */
const promisedOf = (e: Stamped): { readonly taskId: string; readonly until: number } | null => {
  const until = e.type === 'task.alert' ? startsAt(e.wait) : null;
  return e.type === 'task.alert' && until !== null ? { taskId: e.taskId, until } : null;
};

/** Whether the event starts or ends work that holds the machine: a goal, a task's worker, a room's CLI. */
export const workMoved = (e: Stamped): boolean => goalOf(e) !== null || workerOf(e) !== null;

/** Whether the event names a goal that holds the machine: its landing, its checks, its plan moving. */
const namesOneOf = (running: ReadonlyMap<string, string>, e: Stamped): boolean => 'goalId' in e && e.goalId !== undefined && running.has(e.goalId);

/** Each id kept with the folder its event was stamped with. */
const moved = (map: Map<string, string>, id: string, o: { readonly in: boolean; readonly repo: string }): void => {
  if (o.in) map.set(id, o.repo);
  else map.delete(id);
};

export const keepAwake = (o: AwakeOptions): Awake => {
  const held = o.hold ?? spawnHold;
  const lid = o.lid;
  const hold: Hold = lid === undefined ? held : () => {
    const [machine, beat] = [held(), lid()];
    return () => {
      beat();
      machine();
    };
  };
  const after = o.after ?? realAfter;
  const running = new Map<string, string>(runningGoals(o.store, o.away));
  /** Tasks with a worker on them right now, and rooms whose CLI is at work. */
  const working = new Map<string, string>();
  /** Tasks whose start is promised for a named hour (`promisedOf`): each one's folder, and the clock that lets it go. */
  const promised = new Map<string, { readonly repo: string; readonly cancel: () => void }>();
  let release: (() => void) | null = null;
  /** Nothing has moved for `QUIET_MS`: the goals still reading `running` hold nothing until something does. */
  let quiet = false;
  let cancel: (() => void) | null = null;
  const settle = (): void => {
    if ((running.size > 0 && !quiet) || working.size > 0 || promised.size > 0) release ??= hold();
    else if (release !== null) {
      release();
      release = null;
    }
  };
  const lapse = (): void => {
    cancel = null;
    quiet = true;
    const held = release !== null;
    settle();
    if (held && release === null) (o.log ?? log)(`nothing has moved for ${String(QUIET_MINUTES)} min on planned work that still reads running (${[...running.keys()].join(', ')}) — this machine may sleep again; work starting holds it awake again`);
  };
  /** Something moved: the running goals hold again, for the quiet time from now. */
  const stirred = (): void => {
    quiet = false;
    cancel?.();
    cancel = running.size > 0 ? after(QUIET_MS, lapse) : null;
  };
  /** A promise is over: its task started or ended, or a later wait of it names another hour. */
  const over = (taskId: string): void => {
    promised.get(taskId)?.cancel();
    promised.delete(taskId);
  };
  const promise = (taskId: string, repo: string, until: number): void => {
    over(taskId);
    if (working.has(taskId)) return;
    const lapses = after(Math.max(0, until - Date.now()) + QUIET_MS, () => {
      promised.delete(taskId);
      settle();
      (o.log ?? log)(`task #${taskId} has not started ${String(QUIET_MINUTES)} min past the hour its plan's window was to reopen — it holds this machine and its folder no longer`);
    });
    promised.set(taskId, { repo, cancel: lapses });
  };
  stirred();
  settle();
  const off = o.bus.subscribe((e) => {
    const repo = e.repo ?? '';
    const due = promisedOf(e);
    if (due !== null) {
      promise(due.taskId, repo, due.until);
      settle();
      return;
    }
    const goal = goalOf(e);
    const worker = goal === null ? workerOf(e) : null;
    const on = goal === null ? carriedOn(o.store, e) : null;
    if (on !== null) running.set(on, repo);
    if (goal !== null) moved(running, goal.goalId, { in: goal.running, repo });
    else if (worker !== null) {
      over(worker.taskId);
      moved(working, worker.taskId, { in: worker.working, repo });
    }
    else if (!namesOneOf(running, e)) return;
    stirred();
    settle();
  });
  return {
    holding: () => release !== null,
    holdingIn: (folder) => [...(quiet ? [] : running.values()), ...working.values(), ...[...promised.values()].map((p) => p.repo)].some((r) => sameKey(r, folder)),
    stop: () => {
      if (release !== null) (o.bridge ?? spawnBridge)();
      off();
      cancel?.();
      for (const taskId of [...promised.keys()]) over(taskId);
      running.clear();
      working.clear();
      settle();
    },
  };
};

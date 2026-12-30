// One browser per task that holds the capability (tasks 2026-09-17 row 2), kept by the pool: opened on the first
// act, never before — a task that reads code and never asks for a page costs no Chromium — and closed with the
// task's lease, whatever became of it. What a task may reach is decided here, once, from its brief alone; the
// session only asks.
import { randomUUID } from 'node:crypto';
import { backendFor } from '../browser/backend.js';
import { goalsFor as goalsOnBackend, type storeSeed, type GoalDeps, type Goals } from '../browser/goals.js';
import { deviceGoalsOn, type DeviceGoals } from '../device/goals.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { appLaunched } from './app-launched.js';
import { hostsIn, isLoopback } from '../core/hosts.js';
import { knownSaidHidden } from '../core/secrets.js';
import { pressedIn } from '../memory/pressed.js';
import { secretsKnown } from '../providers/keys.js';
import { denialOf, UNANSWERED_CALL, wordsOf, type SpawnOptions } from './adapter.js';
import type { CardSaid } from '../drive/cards.js';
import { browserInstalled, openBrowserSession, type BrowserSession } from './browser.js';
import { BROWSER_STOPPED, type BrowserAccess, type Gate } from './browser-tool.js';
import type { Outcome } from '../drive/drive.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import { taskGoals, type Holding, type OwnSessions, type Worked } from './task-goals.js';
import { workerEye } from '../device/eye.js';
import { forgetScreenshot, screenshotOf } from '../browser/read.js';

export type Browsers = {
  /** Whether this machine can grant a browser at all: what filing reads before it promises one. */
  readonly offered: () => Promise<boolean>;
  /** The task's session, opened on the first ask — or null for a task that holds no browser. */
  readonly forTask: (taskId: string) => Promise<Result<BrowserSession, string> | null>;
  /** A worker's reach, read at the call: the task it is on now, or none for a spare not yet leased. The goals
   *  (T5) raise their cards on the worker's own channels, and put the pictures they take in `pictures`, a folder its
   *  jail reads. */
  readonly accessFor: (taskOf: () => string | null, channels: Channels, pictures?: string) => BrowserAccess;
  /** Bind a chat's drive while it borrows a worker; close revokes the binding and its tools. */
  readonly bind?: (taskId: string, brief: string) => Result<void, string>;
  /** The app a task's worker put on a phone (T22), read off its output; null when none was. */
  readonly appOf: (taskId: string) => string | null;
  /** The task is over, or its worker is: its page goes with it. */
  readonly close: (taskId: string) => Promise<void>;
  readonly closeAll: () => Promise<void>;
};

export type BrowsersOptions = {
  /** Where a task's end is heard (`task.done`, `task.failed`, `task.paused`): its page closes with it. */
  readonly bus?: Pick<EventBus, 'subscribe'> & Partial<Pick<EventBus, 'emit'>>;
  /** The brief the task holds, and the mode it was filed in: what decides the hosts and whether a browser at all. */
  readonly taskOf: (taskId: string) => ({ readonly brief: string; readonly mode: string } & Worked) | null;
  /** Where a task's screenshots go. */
  readonly shotsFor: (taskId: string) => string;
  /** The disk, as a seam: a test says a browser is installed without one. */
  readonly installed?: () => Promise<boolean>;
  readonly open?: typeof openBrowserSession;
  /** What a task's goal on the paired Chrome runs with (T5); absent — a test's pool — and `goals()` is null. */
  readonly seed?: (taskId: string, by: Pick<Channels, 'open'>) => GoalSeed;
  /** Holds a task's goals in sessions of their own, where its worker's model has one. */
  readonly own?: OwnSessions;
};

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'> & { /** The worker runs with no sandbox, so its goals read the dial as it does. */ readonly open?: true | undefined };
const cardSaid = (refusal: string | null): CardSaid => (refusal === null ? 'allowed' : refusal === UNANSWERED_CALL ? 'unanswered' : 'refused');
/** The goal's stop, or the end of its wait for this answer. */
const eitherOf = (signal: AbortSignal | undefined, over: AbortSignal | undefined): AbortSignal | undefined => (signal === undefined || over === undefined ? signal ?? over : AbortSignal.any([signal, over]));
/** The one place the two answers a goal needs are made from a worker's channels: a card allowed is one the gate
 *  did not refuse; a question answered with nothing is no answer. */
const answersOn = (channels: Channels, signal?: AbortSignal): Pick<GoalDeps, 'card' | 'question'> & Required<Pick<GoalDeps, 'choose'>> => ({ card: async (req, over) => cardSaid(denialOf(await channels.onPermission(req, eitherOf(signal, over)))), question: async (what, over) => wordsOf(await channels.onAsk(what, [], eitherOf(signal, over), { whose: 'owner' })), choose: async (what, options) => wordsOf(await channels.onAsk(what, options, signal)) });
/** The goal's model doors, on the task's own worker: a cancelled goal cannot submit another decision into a newer drive
 *  while its old work unwinds. */
const driveSeed = (worker: WorkerDrive, signal?: AbortSignal): Pick<GoalDeps, 'signal' | 'once' | 'cheap' | 'zoom'> => {
  const lifetime = signal ?? worker.signal();
  const once: WorkerDrive['once'] = (...args) => lifetime.aborted ? Promise.resolve(err(BROWSER_STOPPED)) : worker.once(...args);
  const zoom: WorkerDrive['zoom'] = (...args) => lifetime.aborted ? Promise.resolve(err(BROWSER_STOPPED)) : worker.zoom(...args);
  return { signal: lifetime, once, cheap: once, zoom };
};
/** The driver's deps a daemon holds once for every task: the dial, the store's memory of a site and its kept flows, the
 *  site modules, what the calls cost. The link is read at the call, the mode is the task's, the model doors and the
 *  cards are the task's worker's. */
export type GoalSeed = Pick<GoalDeps, 'profile' | 'flows' | 'looks' | 'sites' | 'workflows' | 'spent' | 'log'> & Pick<ReturnType<typeof storeSeed>, 'memory' | 'actedOf'>;

/** Runs one goal, and holds its presses for news until its answer is there. */
type Told = <A extends readonly unknown[]>(run: (...asked: A) => Promise<Result<Outcome, string>>) => (...asked: A) => Promise<Result<Outcome, string>>;

/** The modes that hold a browser (the design's table): every one but review, which reads a diff and nothing else. */
const HOLDS: ReadonlySet<string> = new Set(['investigate', 'implement', 'browse', 'run']);

/** The hosts one task may reach from its page: loopback, and what its brief names. */
export const allowFor = (brief: string): ((host: string) => boolean) => {
  const named = new Set(hostsIn(brief).map((h) => h.toLowerCase()));
  return (host) => isLoopback(host) || named.has(host.toLowerCase());
};

export const createBrowsers = (o: BrowsersOptions): Browsers => {
  const installed = o.installed ?? (async (): Promise<boolean> => (await browserInstalled()).ok);
  const open = o.open ?? openBrowserSession;
  const sessions = new Map<string, Promise<Result<BrowserSession, string>>>();
  const drives = new Map<string, WorkerDrive>();
  const own = taskGoals(o.taskOf, o.own);
  const jobs = new Map<string, { readonly brief: string; readonly mode: string }>();
  const heldTask = (taskId: string): ReturnType<BrowsersOptions['taskOf']> => o.taskOf(taskId) ?? jobs.get(taskId) ?? null;
  const driveFor = (taskId: string): WorkerDrive => {
    const held = drives.get(taskId) ?? workerDrive();
    drives.set(taskId, held);
    return held;
  };
  const close = async (taskId: string): Promise<void> => {
    jobs.delete(taskId);
    drives.get(taskId)?.close('the task released its worker drive');
    drives.delete(taskId);
    own.close(taskId);
    forgetScreenshot(callerOf(taskId));
    // The task's tab in the browser goes with the task (T42), in whichever browser it is; one that is not up stays down.
    void backendFor({ choose: null, profile: null })?.ask({ type: 'close', caller: callerOf(taskId) }).catch(() => undefined);
    const kept = sessions.get(taskId);
    sessions.delete(taskId);
    if (kept === undefined) return;
    const session = await kept;
    if (session.ok) await session.value.close();
  };
  const apps = new Map<string, string>();
  o.bus?.subscribe((e) => {
    if (e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused') void close(e.taskId);
    if (e.type === 'worker.result') {
      const app = appLaunched(e.lines);
      if (app !== null) apps.set(e.taskId, app);
    }
  });
  const forTask = async (taskId: string): Promise<Result<BrowserSession, string> | null> => {
      const task = heldTask(taskId);
      if (task === null || !HOLDS.has(task.mode)) return null;
      if (!sessions.has(taskId) && !(await installed())) return null;
      // Read after the wait: two acts at once share the first one's opening, never a second browser.
      const kept = sessions.get(taskId);
      if (kept !== undefined) return kept;
      const opening = open({ allow: allowFor(task.brief), lift: (host) => `a task whose brief names ${host} lets its page reach it`, shots: o.shotsFor(taskId) }).catch((e: unknown) => err(e instanceof Error ? e.message : String(e)));
      sessions.set(taskId, opening);
      return opening;
  };
  /** What a task's goals run with, on its worker's channels — or null for a task that holds no goals. */
  const seedFor = (taskId: string, channels: Channels, signal?: AbortSignal): (GoalSeed & Pick<GoalDeps, 'card' | 'question' | 'mode' | 'caller' | 'signal' | 'once' | 'cheap' | 'zoom' | 'calledAt'> & Required<Pick<GoalDeps, 'choose'>>) | null => {
    const task = heldTask(taskId);
    // The task is the caller (T42): its own tab, its own lane, beside the other tasks' and the front's.
    if (task === null || o.seed === undefined || !HOLDS.has(task.mode)) return null;
    const seed = o.seed(taskId, channels);
    const drive = driveSeed(driveFor(taskId), signal);
    return { ...seed, ...drive, memory: (origin) => seed.memory(origin, taskId), ...answersOn(channels, drive.signal), mode: task.mode, caller: callerOf(taskId), calledAt: Date.now() };
  };
  /** What judges a press on the task's headless page: the gate's own answer on the worker's channels, and the user's
   *  line — the brief's first. */
  const gateFor = (taskId: string, channels: Channels, signal?: AbortSignal): Gate | null => {
    const task = heldTask(taskId);
    return task === null ? null : { card: async (req) => denialOf(await channels.onPermission(req, signal)), line: task.brief.split('\n')[0] ?? '' };
  };
  /** The goals whose answer is still to come, each with its stop: until that, what it pressed is no news. */
  const running = new Map<string, AbortSignal | undefined>();
  const awaited = (goal: string): boolean => running.has(goal) && running.get(goal)?.aborted !== true;
  const keep = (taskId: string, goal: string, said: string): void => { o.bus?.emit?.({ type: 'task.acted', taskId, goal, said: knownSaidHidden(said, secretsKnown()) }); };
  /** A goal's presses, kept on its task until an answer names them: a stopped call's answer reaches no worker. */
  const pressing = (taskId: string, signal: AbortSignal | undefined): Required<Pick<GoalDeps, 'pressed'>> & { readonly told: Told } => {
    const goal = randomUUID();
    let last = '';
    return {
      pressed: (said) => { last = said; keep(taskId, goal, said); },
      told: (run) => async (...asked) => {
        running.set(goal, signal);
        try {
          const answer = await run(...asked);
          if (last !== '' && signal?.aborted !== true) keep(taskId, goal, '');
          return answer;
        } finally { running.delete(goal); }
      },
    };
  };
  const cutOffIn = (taskId: string, by: Channels): string | null => {
    const left = o.seed?.(taskId, by).actedOf(taskId).filter((e) => !awaited(e.goal)) ?? [], said = pressedIn(left);
    if (said === '') return null;
    for (const goal of new Set(left.map((e) => e.goal))) keep(taskId, goal, '');
    return `Nothing ran for this call. An earlier goal of this task was cut off before its answer (the names in quotes are the screen's own words): ${said}. If the goal is still open then, call again: it runs.`;
  };
  /** The goals for a task on its worker's channels, on a page or on the phone (T22): the same seed and cards, the phone
   *  chosen through the worker's question. */
  const goalsFor = (taskId: string, channels: Channels, signal: AbortSignal | undefined, { pictures, held }: { readonly pictures: string | undefined; readonly held: Holding | undefined }): { readonly page: () => Goals; readonly phone: () => DeviceGoals } | null => {
    const seed = seedFor(taskId, channels, signal);
    if (seed === null) return null;
    const { pressed, told } = pressing(taskId, seed.signal), kept = { ...seed, pressed, ...(held === undefined ? {} : { converse: held.converse, checksAnswer: true as const, tooOld: held.tooOld, took: held.earlier.add }) };
    return {
      page: () => { const goals = goalsOnBackend(pictures === undefined ? kept : { ...kept, pictures }); return { ...goals, do: told((goal, url, how) => goals.do(goal, url, { ...how, ...(held === undefined ? {} : { earlier: held.earlier.all }) })), check: told(goals.check) }; },
      phone: () => { const goals = deviceGoalsOn({ ...kept, pictures, ...(held === undefined ? { eye: workerEye(seed.zoom) } : { earlier: held.earlier.all }) }); return { ...goals, do: told(goals.do), check: told(goals.check) }; },
    };
  };
  return {
    offered: installed,
    forTask,
    bind: (taskId, brief) => {
      if (o.seed === undefined) return err('cannot bind this drive: this daemon holds no browser seed');
      if (heldTask(taskId) !== null) return err('this card already holds browser work');
      jobs.set(taskId, { brief, mode: 'browse' });
      return ok(undefined);
    },
    accessFor: (taskOf, channels, pictures) => ({
      timing: () => {
        const taskId = taskOf();
        return taskId === null ? undefined : (sample) => { o.bus?.emit?.({ type: 'browser.actionTime', taskId, ...sample }); };
      },
      session: () => { const taskId = taskOf(); return taskId === null ? Promise.resolve(null) : forTask(taskId); },
      goals: (signal, held) => { const taskId = taskOf(); return taskId === null ? null : goalsFor(taskId, channels, signal, { pictures, held })?.page() ?? null; },
      device: (signal, held) => { const taskId = taskOf(); return taskId === null ? null : goalsFor(taskId, channels, signal, { pictures, held })?.phone() ?? null; },
      gate: (signal) => { const taskId = taskOf(); return taskId === null ? null : gateFor(taskId, channels, signal); },
      hold: (work, signal) => { const taskId = taskOf(); return taskId === null ? Promise.resolve(null) : own.hold(taskId, work, signal); },
      cutOff: () => { const taskId = taskOf(); return taskId === null ? null : cutOffIn(taskId, channels); },
      pairedScreenshot: () => {
        const taskId = taskOf();
        return taskId === null || seedFor(taskId, channels) === null ? Promise.resolve(err('this worker holds no task with a paired browser')) : screenshotOf(callerOf(taskId));
      },
      worker: () => {
        const taskId = taskOf();
        if (taskId === null || seedFor(taskId, channels) === null) return null;
        return drives.get(taskId) ?? driveFor(taskId);
      },
    }),
    appOf: (taskId) => apps.get(taskId) ?? null,
    close,
    closeAll: async () => {
      await Promise.all([...new Set([...sessions.keys(), ...drives.keys(), ...jobs.keys(), ...own.open()])].map(close));
    },
  };
};

/** A task as the browser's caller (T42): its tab and its lane. */
const callerOf = (taskId: string): string => `task ${taskId}`;

// One browser per task that holds the capability (tasks 2026-09-17 row 2), kept by the pool: opened on the first
// act, never before — a task that reads code and never asks for a page costs no Chromium — and closed with the
// task's lease, whatever became of it. What a task may reach is decided here, once, from its brief and the
// owner's permits; the session only asks.
import { backendFor } from '../browser/backend.js';
import { goalsFor as goalsOnBackend, type storeSeed, type GoalDeps, type Goals } from '../browser/goals.js';
import { deviceGoalsOn, type DeviceGoals } from '../device/goals.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { appLaunched } from './app-launched.js';
import { hostsIn, isLoopback } from '../core/hosts.js';
import { toRegex, type Lift } from '../memory/rules.js';
import { denialOf, type SpawnOptions } from './adapter.js';
import { browserInstalled, openBrowserSession, type BrowserSession } from './browser.js';
import { BROWSER_STOPPED, type BrowserAccess, type Gate } from './browser-tool.js';
import { workerDrive, type WorkerDrive } from '../drive/worker.js';
import { workerEye } from '../device/eye.js';
import { forgetScreenshot, screenshotOf } from '../browser/read.js';

export type Browsers = {
  /** Whether this machine can grant a browser at all: what filing reads before it promises one. */
  readonly offered: () => Promise<boolean>;
  /** The task's session, opened on the first ask — or null for a task that holds no browser. */
  readonly forTask: (taskId: string) => Promise<Result<BrowserSession, string> | null>;
  /** A worker's reach, read at the call: the task it is on now, or none for a spare not yet leased. The goals
   *  (T5) raise their cards on the worker's own channels. */
  readonly accessFor: (taskOf: () => string | null, channels: Channels) => BrowserAccess;
  /** Bind an existing PR card while its film borrows a worker; close revokes the binding and its tools. */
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
  readonly taskOf: (taskId: string) => { readonly brief: string; readonly mode: string } | null;
  /** The owner's permits in force here (`floors.ts liftsIn`): `example.com is fine` reaches from a page too. */
  readonly lifts: () => readonly Lift[];
  /** Where a task's screenshots go. */
  readonly shotsFor: (taskId: string) => string;
  /** The disk, as a seam: a test says a browser is installed without one. */
  readonly installed?: () => Promise<boolean>;
  readonly open?: typeof openBrowserSession;
  /** What a goal on the paired Chrome runs with (T5); absent — a test's pool — and `goals()` is null. */
  readonly seed?: GoalSeed;
  /** Whether this task holds a page at all, past its mode; absent, every mode that holds one does. */
  readonly holds?: (task: { readonly brief: string; readonly mode: string }) => boolean;
};

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;
/** The one place the two answers a goal needs are made from a worker's channels: a card allowed is one the gate
 *  did not refuse; a question answered with nothing is no answer. */
const answersOn = (channels: Channels, signal?: AbortSignal): Pick<GoalDeps, 'card' | 'question'> & Required<Pick<GoalDeps, 'choose'>> => ({ card: async (req) => denialOf(await channels.onPermission(req, signal)) === null, question: (what) => channels.onAsk(what, [], signal), choose: (what, options) => channels.onAsk(what, options, signal) });
/** A cancelled goal cannot submit another decision into a newer drive while its old work unwinds. */
const driveSeed = (worker: WorkerDrive | null, signal?: AbortSignal): Pick<GoalDeps, 'signal'> & Partial<Pick<GoalDeps, 'once' | 'cheap' | 'zoom'>> => {
  const lifetime = signal ?? worker?.signal();
  const scope = lifetime === undefined ? {} : { signal: lifetime };
  if (worker === null) return scope;
  const once: WorkerDrive['once'] = (...args) => lifetime?.aborted === true ? Promise.resolve(err(BROWSER_STOPPED)) : worker.once(...args);
  const zoom: WorkerDrive['zoom'] = (...args) => lifetime?.aborted === true ? Promise.resolve(err(BROWSER_STOPPED)) : worker.zoom(...args);
  return { ...scope, once, cheap: once, zoom };
};
/** The driver's deps a daemon holds once for every task: the two model doors, the dial, the store's memory of a
 *  site and its kept flows, the site modules, what the calls cost. The link is read at the call, the mode is the
 *  task's, the cards are the worker's. */
export type GoalSeed = Pick<GoalDeps, 'once' | 'zoom' | 'cheap' | 'ownCalls' | 'profile' | 'flows' | 'looks' | 'sites' | 'workflows' | 'spent' | 'log'> & Pick<ReturnType<typeof storeSeed>, 'memory'>;

/** The modes that hold a browser (the design's table): every one but review, which reads a diff and nothing else. */
const HOLDS: ReadonlySet<string> = new Set(['investigate', 'implement', 'browse', 'run']);

const permitted = (lifts: readonly Lift[], host: string): boolean =>
  lifts.some((l) => l.kind === 'permit' && l.names.some((n) => new RegExp(String.raw`^(?:\S*[./])?(?:${toRegex(n).source})$`, 'iu').test(host)));

/** The hosts one task may reach from its page: loopback, what its brief names, and what a permit names. */
export const allowFor = (brief: string, lifts: () => readonly Lift[]): ((host: string) => boolean) => {
  const named = new Set(hostsIn(brief).map((h) => h.toLowerCase()));
  return (host) => isLoopback(host) || named.has(host.toLowerCase()) || permitted(lifts(), host);
};

export const createBrowsers = (o: BrowsersOptions): Browsers => {
  const installed = o.installed ?? (async (): Promise<boolean> => (await browserInstalled()).ok);
  const open = o.open ?? openBrowserSession;
  const sessions = new Map<string, Promise<Result<BrowserSession, string>>>();
  const drives = new Map<string, WorkerDrive>();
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
    forgetScreenshot(callerOf(taskId));
    // The task's tab in the browser goes with the task (T42): on whichever backend the picker has now.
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
      if (task === null || !HOLDS.has(task.mode) || o.holds?.(task) === false) return null;
      if (!sessions.has(taskId) && !(await installed())) return null;
      // Read after the wait: two acts at once share the first one's opening, never a second browser.
      const kept = sessions.get(taskId);
      if (kept !== undefined) return kept;
      const opening = open({ allow: allowFor(task.brief, o.lifts), lift: (host) => `“${host} is fine” as a rule of yours lets a page reach it`, shots: o.shotsFor(taskId) }).catch((e: unknown) => err(e instanceof Error ? e.message : String(e)));
      sessions.set(taskId, opening);
      return opening;
  };
  /** What a task's goals run with, on its worker's channels — or null for a task that holds no goals. */
  const seedFor = (taskId: string, channels: Channels, signal?: AbortSignal): (GoalSeed & Pick<GoalDeps, 'card' | 'question' | 'mode' | 'caller' | 'signal'> & Required<Pick<GoalDeps, 'choose'>>) | null => {
    const task = heldTask(taskId);
    // The task is the caller (T42): its own tab, its own lane, beside the other tasks' and the front's.
    if (task === null || o.seed === undefined || !HOLDS.has(task.mode) || o.holds?.(task) === false) return null;
    const seed = o.seed;
    const worker = seed.ownCalls?.() === true ? driveFor(taskId) : null;
    const drive = driveSeed(worker, signal);
    return { ...seed, ...drive, memory: (origin) => seed.memory(origin, taskId), ...answersOn(channels, drive.signal), mode: task.mode, caller: callerOf(taskId) };
  };
  /** What judges a press on the task's headless page (task #81): the gate's own answer on the worker's channels, the
   *  seed's sealed door for the look ahead where a front holds one, and the owner's line — the brief's first. */
  const gateFor = (taskId: string, channels: Channels, signal?: AbortSignal): Gate | null => {
    const task = heldTask(taskId);
    return task === null ? null : { card: async (req) => denialOf(await channels.onPermission(req, signal)), once: o.seed?.once ?? null, line: task.brief.split('\n')[0] ?? '', ...(o.seed?.ownCalls === undefined ? {} : { ownCalls: o.seed.ownCalls }) };
  };
  /** The goals for a task, on its worker's channels. */
  const goalsFor = (taskId: string, channels: Channels, signal?: AbortSignal): Goals | null => {
    const seed = seedFor(taskId, channels, signal);
    return seed === null ? null : goalsOnBackend(seed);
  };
  /** The phone's goals for a task (T22): the same seed and cards, the target chosen through the worker's question. */
  const deviceFor = (taskId: string, channels: Channels, signal?: AbortSignal): DeviceGoals | null => {
    const seed = seedFor(taskId, channels, signal);
    return seed === null ? null : deviceGoalsOn({ ...seed, ...(seed.ownCalls?.() === true ? { eye: workerEye(seed.zoom) } : {}) });
  };
  return {
    offered: installed,
    forTask,
    bind: (taskId, brief) => {
      if (o.seed?.ownCalls?.() !== true) return err('cannot bind a PR film without own calls in workers on');
      if (heldTask(taskId) !== null) return err('this card already holds browser work; no second film ran');
      jobs.set(taskId, { brief, mode: 'browse' });
      return ok(undefined);
    },
    accessFor: (taskOf, channels) => ({
      timing: () => {
        const taskId = taskOf();
        return taskId === null ? undefined : (sample) => { o.bus?.emit?.({ type: 'browser.actionTime', taskId, ...sample }); };
      },
      session: () => { const taskId = taskOf(); return taskId === null ? Promise.resolve(null) : forTask(taskId); },
      goals: (signal) => { const taskId = taskOf(); return taskId === null ? null : goalsFor(taskId, channels, signal); },
      device: (signal) => { const taskId = taskOf(); return taskId === null ? null : deviceFor(taskId, channels, signal); },
      gate: (signal) => { const taskId = taskOf(); return taskId === null ? null : gateFor(taskId, channels, signal); },
      pairedScreenshot: () => {
        const taskId = taskOf();
        return taskId === null || seedFor(taskId, channels) === null ? Promise.resolve(err('this worker holds no task with a paired browser')) : screenshotOf(callerOf(taskId));
      },
      worker: () => {
        const taskId = taskOf();
        if (taskId === null || seedFor(taskId, channels) === null) return null;
        return drives.get(taskId) ?? (o.seed?.ownCalls?.() === true ? driveFor(taskId) : null);
      },
    }),
    appOf: (taskId) => apps.get(taskId) ?? null,
    close,
    closeAll: async () => {
      await Promise.all([...new Set([...sessions.keys(), ...drives.keys(), ...jobs.keys()])].map(close));
    },
  };
};

/** A task as the browser's caller (T42): its tab and its lane. */
const callerOf = (taskId: string): string => `task ${taskId}`;

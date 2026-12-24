// **What an open session left running is stopped once its task is no longer the user's own.** It has no sandbox of its own,
// and would run what the sandboxed program writes next. A close, a reopening or a restart stops none of it.
import { onAbort } from '../core/abort.js';
import { KILL } from '../core/budgets.js';
import { log } from '../core/log.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { MOVED_CALL } from '../core/words.js';
import type { OriginStore } from '../memory/work-origin.js';
import type { LeftPush } from './keeper-callbacks.js';
import { takeUpHolder } from './keeper-move.js';
import { processes, sessionMark, sessionTable, THIS_MACHINE, type Sweeper } from './owned.js';
import { roomWorkerId } from './pool-room.js';
import type { RoomPush } from './session-calls.js';
import { endSession } from './session-end.js';

/** One pool's word on its tasks: whether one rests on this other work, whether another sender's words are recorded for it, its row,
 *  and the end of what still runs open of it. `sessions`: the tasks a session with no sandbox was asked for, the only ones looked at. */
export type LeftRunning = {
  readonly restsOn: (taskId: string, on: string) => boolean;
  readonly shared: (taskId: string) => boolean;
  readonly sessions: Pick<OriginStore, 'sessionOpens' | 'sessionEnded' | 'sessionsOpened'> | undefined;
  readonly say: (taskId: string, detail: string) => void;
  readonly closed: (taskId: string) => Promise<void>;
};

/** The part of a mover that runs no session of a task. */
export const NONE_LEFT: LeftRunning = { restsOn: () => false, shared: () => false, sessions: undefined, say: () => undefined, closed: () => Promise.resolve() };

/** Long enough for a program to save what it has open and exit. */
const SAVE_MS = 5_000;
const lives = (pid: number): boolean => { const asked = attempt(() => process.kill(pid, 0)); return asked.ok || ('code' in asked.error && asked.error.code === 'EPERM'); };
const SESSIONS: Sweeper = { ...THIS_MACHINE, table: () => sessionTable(), graceMs: SAVE_MS, lives };

const COULD_NOT = 'what a session with no sandbox left running could not be stopped';
const UNRECORDED = 'this session is in the sandbox: that it was asked for without one could not be recorded';
const NEXT = 'the work starts once it is gone', TRYING = 'and Briefy keeps trying', GIVEN_UP = 'stopped while it waited to start';
const NAMED = 5;
const endedLine = (names: readonly string[]): string => {
  const programs = [...new Set(names)], more = programs.length - NAMED;
  const listed = `${programs.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
  return `stopped ${processes(names.length)} its session had left running with no sandbox: ${listed}`;
};

/** Whether another sender's words are recorded for a task that rests on the work `on`: one with no row here is not known. */
const reached = (pool: LeftRunning, taskId: string, on: string): boolean => pool.restsOn(taskId, on) && pool.shared(taskId);
/** The tasks a session may have left something running for. */
const openedIn = (pool: Pick<LeftRunning, 'sessions'>): Result<ReadonlySet<string>, Error> => pool.sessions?.sessionsOpened() ?? ok(new Set());

/** Whether a session may have left something running for the task. Where that cannot be read, the processes themselves say it. */
export const mayHaveLeft = (pool: Pick<LeftRunning, 'sessions'>, taskId: string): boolean => { const tasks = openedIn(pool); return !tasks.ok || tasks.value.has(taskId); };

/** The stops under way, by task: a start and a move that want the same one wait for it together. */
const stopping = new Map<string, Promise<Result<void, string>>>();
type Opened = { readonly pool: LeftRunning; readonly taskId: string };
const stopOne = async ({ pool, taskId }: Opened, m: Sweeper): Promise<Result<void, string>> => {
  const tried = await tryCatch(async () => {
    // Before anything is read: a program still open takes no further turn, whatever the look then finds.
    await pool.closed(taskId);
    return endSession(sessionMark(roomWorkerId(taskId)), m);
  }), ended = tried.ok ? tried.value : err(tried.error.message);
  if (!ended.ok) return err(`${COULD_NOT}: ${ended.error}`);
  if (ended.value.length > 0) pool.say(taskId, endedLine(ended.value));
  pool.sessions?.sessionEnded(taskId);
  return ok(undefined);
};
const stopped = (of: Opened, m: Sweeper): Promise<Result<void, string>> => {
  const { taskId } = of, now = stopping.get(taskId) ?? stopOne(of, m).finally(() => { stopping.delete(taskId); });
  stopping.set(taskId, now);
  return now;
};

/** The starts under way, by task. What holds one is said by that start, and by nothing else that stops the same. */
const starts = new Map<string, { readonly pool: LeftRunning; readonly given: AbortController }>();
/** What is so of each task whose start was given up, until its next one: '' where there is nothing to say. */
const resting = new WeakMap<LeftRunning, Map<string, string>>();
/** A stop that failed, as said where no start waits for it. */
const failedLine = ({ pool, taskId }: Opened, error: string): string => [error, resting.get(pool)?.get(taskId) ?? NEXT].filter((part) => part !== '').join('; ');
/** Tries until nothing is left, or the start is given up. Each try is a whole stop: no exit is heard of a process that is not this
 *  one's child, and its pid alone says neither what it started nor whether another program has that pid now. */
const waited = async (of: Opened, m: Sweeper, { given, held }: { readonly given: AbortSignal; readonly held: LeftRunning['say'] }): Promise<Result<void, string>> => {
  const over = Promise.withResolvers<null>(), off = onAbort(given, () => { over.resolve(null); });
  let said = '', timer: ReturnType<typeof setTimeout> | undefined;
  try {
    while (!given.aborted) {
      const ended = await Promise.race([over.promise, stopped(of, m)]);
      if (ended === null) break;
      if (ended.ok) return ended;
      if (ended.error !== said) held(of.taskId, `${ended.error}; ${NEXT}, ${TRYING}`);
      said = ended.error;
      await Promise.race([over.promise, new Promise((resolve) => { timer = setTimeout(resolve, KILL.leftoverRetryMs); })]);
    }
    return err(GIVEN_UP);
  } finally { off(); clearTimeout(timer); }
};

/** Stops it for each task that rests on `on`, or on itself where no work is named. False where any may still run. */
const stopEach = async (pools: Iterable<LeftRunning>, m: Sweeper, on?: string): Promise<Result<boolean, string>> => {
  const read = [...pools].map((pool) => ({ pool, tasks: openedIn(pool) }));
  const found = read.flatMap(({ pool, tasks }) => (tasks.ok ? [...tasks.value].filter((taskId) => reached(pool, taskId, on ?? taskId)).map((taskId) => ({ pool, taskId })) : []));
  const ended = await Promise.all(found.map(async (each) => {
    const now = await stopped(each, m);
    const waits = starts.get(each.taskId)?.given.signal.aborted === false;
    if (!now.ok && !waits) each.pool.say(each.taskId, failedLine(each, now.error));
    return now.ok;
  }));
  const failed = read.find(({ tasks }) => !tasks.ok)?.tasks;
  return failed?.ok === false ? err(failed.error.message) : ok(ended.every(Boolean));
};
/** `stopEach`, with what threw in it an error too. */
const stopAll = async (...of: Parameters<typeof stopEach>): Promise<Result<boolean, string>> => {
  const all = await tryCatch(() => stopEach(...of)), said = all.ok ? all.value : err(all.error.message);
  if (!said.ok) log(`${COULD_NOT}: ${said.error}`);
  return said;
};

/** For each task resting on this work, once: work that is not the user's own never is again. One that did not succeed is
 *  tried again the next time it is asked for. */
export const leftBy = (pools: ReadonlySet<LeftRunning>, m: Sweeper = SESSIONS): ((on: string) => void) => {
  const done = new Set<string>();
  return (on) => {
    if (done.has(on) || ![...pools].some((pool) => pool.shared(on))) return;
    done.add(on);
    void stopAll(pools, m, on).then((all) => {
      if (all.ok && all.value) return;
      done.delete(on);
      if (!all.ok) for (const pool of pools) if (reached(pool, on, on)) pool.say(on, `${COULD_NOT}: ${all.error}`);
    });
  };
};

/** A push of what a closed session of one of the pool's tasks left running, put to `asks` under that task. */
export const leftPushes = (pool: LeftRunning, asks: (taskId: string) => RoomPush | undefined): LeftPush => (workerId, push, signal) => {
  const tasks = openedIn(pool), taskId = tasks.ok ? [...tasks.value].find((id) => roomWorkerId(id) === workerId && pool.restsOn(id, id)) : undefined;
  const ask = taskId === undefined ? undefined : asks(taskId);
  if (taskId === undefined || ask === undefined) return undefined;
  const asked = async (): Promise<string | null> => { const said = await ask(push, signal); return pool.shared(taskId) ? MOVED_CALL : said; };
  return pool.shared(taskId) ? Promise.resolve(MOVED_CALL) : asked();
};

export type Left = {
  /** Whether a session of the task may be asked for with no sandbox: not where that could not be recorded first. */
  readonly asks: (taskId: string | null) => boolean;
  /** Whether a session may have left something running for the task. */
  readonly may: (taskId: string) => boolean;
  /** Before a program of the task starts in the sandbox: it waits until nothing is left, and is an error only once given up. */
  readonly before: (taskId: string) => Promise<Result<void, string>>;
  /** A start of the task, from the moment it is asked for: given up at any point of it, no `before` in it waits. */
  readonly start: <T>(taskId: string, work: () => Promise<T>) => Promise<T>;
  /** Gives up the start of a task that waits; of every task, and of any after, where none is named. `after`: what is so of the
   *  task until it is started again, for a stop that fails then. */
  readonly letBe: (taskId?: string, after?: string) => void;
  /** As the daemon starts. */
  readonly all: () => void;
};
/** `held`: puts on a task's row what its start waits for. */
export const leftOf = (pool: LeftRunning, m: Sweeper = SESSIONS, held: LeftRunning['say'] = pool.say): Left => {
  const rests = new Map<string, string>();
  resting.set(pool, rests);
  let closed = false;
  const start: Left['start'] = async (taskId, work) => {
    const mine = { pool, given: new AbortController() };
    if (closed) mine.given.abort();
    starts.set(taskId, mine);
    rests.delete(taskId);
    try { return await work(); } finally { if (starts.get(taskId) === mine) starts.delete(taskId); }
  };
  const before: Left['before'] = async (taskId) => {
    if (!reached(pool, taskId, taskId) || !mayHaveLeft(pool, taskId)) return ok(undefined);
    const now = starts.get(taskId);
    return now === undefined ? start(taskId, () => before(taskId)) : waited({ pool, taskId }, m, { given: now.given.signal, held });
  };
  return {
    asks: (taskId) => {
      if (taskId === null || pool.sessions === undefined) return false;
      const { ok: recorded } = pool.sessions.sessionOpens(taskId);
      if (!recorded) pool.say(taskId, UNRECORDED);
      return recorded;
    },
    may: (taskId) => mayHaveLeft(pool, taskId), start, before,
    letBe: (taskId, after = '') => {
      if (taskId !== undefined) rests.set(taskId, after);
      closed ||= taskId === undefined;
      for (const [id, each] of starts) if (each.pool === pool && (taskId === undefined || id === taskId)) each.given.abort();
    },
    all: () => {
    const tasks = openedIn(pool);
    if (tasks.ok && tasks.value.size > 0) void tryCatch(takeUpHolder);
    void stopAll([pool], m);
  },
  };
};

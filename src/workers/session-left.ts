// **What an open session left running is stopped once its task is no longer the user's own.** It has no sandbox of its own,
// and would run what the sandboxed program writes next. A close, a reopening or a restart stops none of it.
import { log } from '../core/log.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import type { OriginStore } from '../memory/work-origin.js';
import { processes, sessionMark, sessionTable, THIS_MACHINE, type Sweeper } from './owned.js';
import { roomWorkerId } from './pool-room.js';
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
const NEXT = 'the work starts once it is gone';
const NAMED = 5;
const endedLine = (names: readonly string[]): string => {
  const programs = [...new Set(names)], more = programs.length - NAMED;
  const listed = `${programs.slice(0, NAMED).join(', ')}${more > 0 ? ` and ${String(more)} more` : ''}`;
  return `stopped ${processes(names.length)} its session had left running with no sandbox: ${listed}`;
};

/** Whether another sender's words are recorded for a task that rests on the work `on`: one with no row here is not known. */
const reached = (pool: LeftRunning, taskId: string, on: string): boolean => pool.restsOn(taskId, on) && pool.shared(taskId);
/** The tasks a session may have left something running for. */
const openedIn = (pool: LeftRunning): Result<ReadonlySet<string>, Error> => pool.sessions?.sessionsOpened() ?? ok(new Set());

/** The stops under way, by task: a start and a move that want the same one wait for it together. */
const stopping = new Map<string, Promise<Result<void, string>>>();
type Opened = { readonly pool: LeftRunning; readonly taskId: string };
const stopOne = async ({ pool, taskId }: Opened, m: Sweeper): Promise<Result<void, string>> => {
  const tried = await tryCatch(async () => {
    // Before anything is read: a program still open takes no further turn, whatever the look then finds.
    await pool.closed(taskId);
    return endSession(sessionMark(roomWorkerId(taskId)), m);
  }), ended = tried.ok ? tried.value : err(tried.error.message);
  if (!ended.ok) { const why = `${COULD_NOT}: ${ended.error}; ${NEXT}`; pool.say(taskId, why); return err(why); }
  if (ended.value.length > 0) pool.say(taskId, endedLine(ended.value));
  pool.sessions?.sessionEnded(taskId);
  return ok(undefined);
};
const stopped = (of: Opened, m: Sweeper): Promise<Result<void, string>> => {
  const { taskId } = of, now = stopping.get(taskId) ?? stopOne(of, m).finally(() => { stopping.delete(taskId); });
  stopping.set(taskId, now);
  return now;
};

/** Stops it for each task that rests on `on`, or on itself where no work is named. False where any may still run. */
const stopEach = async (pools: Iterable<LeftRunning>, m: Sweeper, on?: string): Promise<Result<boolean, string>> => {
  const read = [...pools].map((pool) => ({ pool, tasks: openedIn(pool) }));
  const found = read.flatMap(({ pool, tasks }) => (tasks.ok ? [...tasks.value].filter((taskId) => reached(pool, taskId, on ?? taskId)).map((taskId) => ({ pool, taskId })) : []));
  const ended = await Promise.all(found.map((each) => stopped(each, m)));
  const failed = read.find(({ tasks }) => !tasks.ok)?.tasks;
  return failed?.ok === false ? err(failed.error.message) : ok(ended.every((each) => each.ok));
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

type Left = {
  /** Whether a session of the task may be asked for with no sandbox: not where that could not be recorded first. */
  readonly asks: (taskId: string | null) => boolean;
  /** Before a program of the task starts in the sandbox, which waits for it. */
  readonly before: (taskId: string) => Promise<Result<void, string>>;
  /** As the daemon starts. */
  readonly all: () => void;
};
export const leftOf = (pool: LeftRunning, m: Sweeper = SESSIONS): Left => ({
  asks: (taskId) => {
    if (taskId === null || pool.sessions === undefined) return false;
    const { ok: recorded } = pool.sessions.sessionOpens(taskId);
    if (!recorded) pool.say(taskId, UNRECORDED);
    return recorded;
  },
  before: async (taskId) => {
    if (!reached(pool, taskId, taskId)) return ok(undefined);
    const tasks = openedIn(pool);
    // Where that cannot be read, the processes themselves say it.
    return tasks.ok && !tasks.value.has(taskId) ? ok(undefined) : stopped({ pool, taskId }, m);
  },
  all: () => { void stopAll([pool], m); },
});

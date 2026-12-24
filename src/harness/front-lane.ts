// The front's one lane (§3): one turn at a time, in the order things happened, but a turn Briefy starts by itself lets
// every waiting line go first. Whichever is in flight finishes first, and nothing interleaves two turns on one session.
// A second line waits here rather than being refused at the door.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus, WaitingLine } from '../core/events.js';
import { FRONT, LATENCY } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';

/** The tasks a line's turn set going, by id, in order: each it filed, and each it resumed, for a wait to wait on. */
export type Filing = { readonly filed: readonly string[]; /** Those a wait is on, where they are several (`turn-filed.ts`). */ readonly tasks?: readonly string[] };
export type Filed = (filed: readonly string[]) => Filing;

/** Whoever sent a line, gone (`aborted`) or still there to read its answer — and, for a named line, told each task its turn
 *  sets going as it does (`filed`), so a Briefy that stops before the answer has left word of them (`turn-join.ts`). */
export type Caller = Pick<AbortSignal, 'aborted'> & { readonly request?: RequestIdentity; readonly filed?: (ids: readonly string[]) => void };

/** One of a turn's own acts — a filing, a resume — run under the line it answers (`Lane.own`). */
export type Own = <T>(act: () => T) => T;

/** **An act's own filings, on the list given** (row 41): every `task.created` and `task.resumed` said while it runs. An
 *  act runs to its event without a pause, so nothing else files in between — on this lane or any other. */
export const ownInto = (bus: EventBus, into: string[], told?: Caller['filed']): Own => <T>(act: () => T): T => {
  const off = bus.subscribe((e) => {
    if (e.type !== 'task.created' && e.type !== 'task.resumed') return;
    into.push(e.taskId);
    told?.(into);
  });
  try {
    return act();
  } finally {
    off();
  }
};

type Lane = {
  /** A job, started once every job before it has ended. */
  readonly run: <T>(job: () => Promise<T>) => Promise<T>;
  /** A turn Briefy starts by itself, run and named as a line's is, once no line waits for the lane. */
  readonly byItself: <T>(turn: () => Promise<Result<T, string>>) => Promise<Result<T & Filing, string>>;
  /** A line's turn, run once its turn comes even if its caller has gone meanwhile: the answer lands in the chat.
   *  **It says what it set going**: what its own acts filed and resumed (`own`), which no other line's turn can
   *  reach — the lines before it have ended, the ones after it have not begun. */
  readonly line: <T>(caller: Caller | undefined, turn: () => Promise<Result<T, string>>, said?: Said) => Promise<Result<T & Filing, string>>;
  /** **The lines waiting for their turn, oldest first** (front-door E2): each line taken while another holds the lane,
   *  until its turn comes or it is dropped — said on the bus each time the list changes (`front.waiting`). */
  readonly waiting: () => readonly WaitingLine[];
  /** **A turn's own hands, bound to the line answering now**: every `task.created` and `task.resumed` said while an act
   *  runs under them is that line's, and nothing the daemon files meanwhile is (`ownInto`). Bound when the act is taken:
   *  one a turn left running past its end names nothing under the next line, and the daemon's news is no line at all. */
  readonly own: () => Own;
  /** The lane drained, or one model round gone by — whichever comes first (`endedOr`). */
  readonly drained: () => Promise<void>;
};

/** A line as the waiting list names it: its words, and who sent it when not the person's own composer. */
type Said = { readonly input: string; readonly from?: string | undefined };

/** **What a line past `FRONT.linesWaiting` waiting is refused with**, in the words a client says itself (`ui/client.ts
 *  saidOnTheBus`). It counts lines waiting for the conversation, never an action, which answers beside the chat. */
const BUSY = 'a turn is already running';
const FULL = `${BUSY} and ${String(FRONT.linesWaiting)} lines wait behind it — say it again once some are answered`;
/** Whether a line was refused before any of it ran. */
export const neverBegan = (said: string): boolean => said.startsWith(BUSY);

/** What an action whose caller left before it began answers, on a socket already closed. */
export const GONE = 'not run — whoever sent the line had gone before its turn came';

/** `ended` settled, or one model round gone by: a turn open past its round's own ceiling was never going to end. The timer
 *  holds nothing up. */
export const endedOr = (ended: Promise<unknown>): Promise<void> =>
  new Promise((done) => {
    const late = setTimeout(done, LATENCY.turnTimeoutMs);
    late.unref();
    void ended.then(() => {
      clearTimeout(late);
      done();
    });
  });

export const createLane = (bus: EventBus, filing: Filed = (filed) => ({ filed })): Lane => {
  /** The jobs whose turn has not come, in the order they were taken. */
  const queue: { readonly byItself: boolean; readonly go: () => void }[] = [];
  /** Every job not yet ended, the one running and those in the queue. */
  const jobs = new Set<Promise<unknown>>();
  /** What the line answering now has set going; null between lines, and while the daemon's news has the lane. */
  let open: string[] | null = null;
  /** …and who is told of each, where its caller asked to be. */
  let heard: Caller['filed'];
  /** Whether a job has the lane: a line taken while one does, waits. */
  let busy = false;
  let waiting: readonly { readonly id: number; readonly line: WaitingLine }[] = [];
  let ids = 0;
  const lines = (): WaitingLine[] => waiting.map((w) => w.line);
  const told = (next: typeof waiting): void => {
    waiting = next;
    bus.emit({ type: 'front.waiting', lines: lines() });
  };
  /** The lane to the oldest job, or while a line waits, to the oldest that is not a turn of Briefy's own. */
  const next = (): void => {
    const [job] = queue.splice(waiting.length === 0 ? 0 : queue.findIndex((j) => !j.byItself), 1);
    busy = job !== undefined;
    job?.go();
  };
  const take = <T>(job: () => Promise<T>, { byItself }: { readonly byItself: boolean }): Promise<T> => {
    const ended = new Promise<void>((go) => { queue.push({ byItself, go }); }).then(job).finally(() => { jobs.delete(ended); next(); });
    jobs.add(ended);
    // A failure is its caller's to hear, and one nobody listens for never stops the daemon.
    void ended.catch(() => undefined);
    if (!busy) next();
    return ended;
  };
  const run: Lane['run'] = (job) => take(job, { byItself: false });
  /** The line on the waiting list while a job is ahead of it, off it when its turn comes. */
  const waitFor = <T>(said: Said | undefined, job: () => Promise<T>): (() => Promise<T>) => {
    if (said === undefined || !busy) return job;
    const id = (ids += 1);
    told([...waiting, { id, line: { input: said.input, ...(said.from === undefined ? {} : { from: said.from }), since: Date.now() } }]);
    return () => {
      told(waiting.filter((l) => l.id !== id));
      return job();
    };
  };
  const own = (): Own => {
    const into = open;
    const told = heard;
    return <T>(act: () => T): T => (into === null || into !== open ? act() : ownInto(bus, into, told)(act));
  };
  const named = <T>(caller: Caller | undefined, turn: () => Promise<Result<T, string>>) => async (): Promise<Result<T & Filing, string>> => {
    const filed: string[] = [];
    open = filed;
    heard = caller?.filed;
    try {
      const r = await turn();
      return r.ok ? ok({ ...r.value, ...filing(filed) }) : r;
    } finally {
      open = null;
      heard = undefined;
    }
  };
  const line = <T>(caller: Caller | undefined, turn: () => Promise<Result<T, string>>, said?: Said): Promise<Result<T & Filing, string>> =>
    waiting.length >= FRONT.linesWaiting ? Promise.resolve(err(FULL)) : run(waitFor(said, named(caller, turn)));
  return { run, byItself: (turn) => take(named(undefined, turn), { byItself: true }), line, own, waiting: lines, drained: () => endedOr(Promise.allSettled(jobs)) };
};

// The front's one lane (§3): one turn at a time, in the order things happened. A typed line and the daemon's news
// both take it; whichever is in flight finishes first, and nothing interleaves two turns on one session. Out of
// `front.ts` since a second line waits here instead of being refused at the door — ten `briefy say` at once came
// back nine "a turn is already running" (row 41, 2026-10-01) — and two things came with the waiting.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { EventBus, WaitingLine } from '../core/events.js';
import { FRONT, LATENCY } from '../core/budgets.js';
import { err, ok, type Result } from '../core/result.js';

/** The tasks a line's turn set going, by id, in the order it did: each it filed, and each it resumed — a resume files
 *  nothing, and `briefy say --wait "/resume N"`, the follow-up a paused wait names, had no task to wait on (row 41). */
export type Filing = { readonly filed: readonly string[]; /** Those a wait is on, where they are several (`turn-filed.ts`). */ readonly tasks?: readonly string[] };
export type Filed = (filed: readonly string[]) => Filing;

/** Whoever sent a line, gone (`aborted`) or still there to read its answer — and, for a named line, told each task
 *  its turn sets going as it does (`filed`), so a Briefy that stops before the answer has left word of them
 *  (`turn-join.ts`, front-door E1). */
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
  /** A line's turn. **Its caller may be gone by the time its turn comes** — a `say` stopped, a client closed —
   *  and then it is dropped there and never run: nobody is left to read the answer, and a turn is not free.
   *  **And it says what it set going**: what its own acts filed and resumed (`own`), which no other line's turn can
   *  reach — the lines before it have ended, the ones after it have not begun. Read off each client's own stream
   *  instead, a line that waited claimed the task of the line ahead of it. `caller` is read when its turn comes: a
   *  socket's lifetime, or a kept line's, whose client may have come back for it (`turn-join.ts`). */
  readonly line: <T>(caller: Caller | undefined, turn: () => Promise<Result<T, string>>, said?: Said) => Promise<Result<T & Filing, string>>;
  /** **The lines waiting for their turn, oldest first** (front-door E2): each line taken while another holds the lane,
   *  until its turn comes or it is dropped — said on the bus each time the list changes (`front.waiting`). */
  readonly waiting: () => readonly WaitingLine[];
  /** **A turn's own hands, bound to the line answering now** (row 41): every `task.created` and `task.resumed` said
   *  while an act runs under them is that line's. An act runs to its event without a pause — the front's filing door
   *  says `task.created` itself, and a resume or a goal's join says its event inside the call that takes it — so
   *  nothing else files in between. The line named every one said on the repo's bus while its turn ran, and so the
   *  daemon's own filings in that while were the line's: the review loop's, a goal's tasks, the PR and main watches',
   *  a room's `/done`, a board drag's resume — and `say --wait` waited on a review. Bound when the act is taken: one
   *  a turn left running past its end names nothing under the next line, and the daemon's news is no line at all. */
  readonly own: () => Own;
  /** The lane drained, or one model round gone by — whichever comes first. A turn still open past the round's
   *  own ceiling was never going to end, and the timer holds nothing up: it is unreferenced. */
  readonly drained: () => Promise<void>;
};

/** A line as the waiting list names it: its words, and who sent it when not the person's own composer. */
type Said = { readonly input: string; readonly from?: string | undefined };

/** **What a line past `FRONT.linesWaiting` waiting is refused with**, in the words a client says itself (`ui/client.ts
 *  saidOnTheBus`). Lines waiting for the conversation, never every line in flight: the daemon counted each `turn.run`
 *  in flight, and since an action answers at once beside the chat (front-door E1) a burst of them — 13 `say --task`
 *  and 13 `/status` while a chat turn ran, 2026-10-27 — was refused past sixteen as if each waited. */
const BUSY = 'a turn is already running';
const FULL = `${BUSY} and ${String(FRONT.linesWaiting)} lines wait behind it — say it again once some are answered`;
/** Whether a line was refused before any of it ran. */
export const neverBegan = (said: string): boolean => said.startsWith(BUSY);

/** What a dropped line answers, on a socket already closed: for the record, nobody reads it. */
export const GONE = 'not run — whoever sent the line had gone before its turn came';

/** `ended` settled, or one model round gone by — whichever comes first. A turn still open past the round's own ceiling
 *  was never going to end, and the timer holds nothing up: it is unreferenced. */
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
  let lane: Promise<unknown> = Promise.resolve();
  /** What the line answering now has set going; null between lines, and while the daemon's news has the lane. */
  let open: string[] | null = null;
  /** …and who is told of each, where its caller asked to be. */
  let heard: Caller['filed'];
  /** Jobs taken and not yet ended: a line taken while one is, waits. */
  let ahead = 0;
  let waiting: readonly { readonly id: number; readonly line: WaitingLine }[] = [];
  let ids = 0;
  const lines = (): WaitingLine[] => waiting.map((w) => w.line);
  const told = (next: typeof waiting): void => {
    waiting = next;
    bus.emit({ type: 'front.waiting', lines: lines() });
  };
  const run = <T>(job: () => Promise<T>): Promise<T> => {
    ahead += 1;
    const next = lane.then(job, job).finally(() => { ahead -= 1; });
    lane = next.catch(() => undefined);
    return next;
  };
  /** The line on the waiting list while a job is ahead of it, off it when its turn comes. */
  const waitFor = <T>(said: Said | undefined, job: () => Promise<T>): (() => Promise<T>) => {
    if (said === undefined || ahead === 0) return job;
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
  const line = <T>(caller: Caller | undefined, turn: () => Promise<Result<T, string>>, said?: Said): Promise<Result<T & Filing, string>> =>
    waiting.length >= FRONT.linesWaiting ? Promise.resolve(err(FULL)) : run(waitFor(said, async () => {
      if (caller?.aborted === true) return err(GONE);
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
    }));
  return { run, line, own, waiting: lines, drained: () => endedOr(lane) };
};

// Socket client for the daemon: requests by id, events fanned out to listeners. No logic beyond framing — and one
// clock: a call the daemon has not answered, on a socket nothing has arrived on, is asked about, and a socket that
// answers nothing is dead rather than slow. Under one runtime `close` can never fire for a socket the daemon has left,
// and with nothing else watching every call would be pending forever. And where the socket can look at its daemon's
// process, that clock tells the two apart rather than guessing: a daemon still running and answering nothing is "Briefy
// is busy", waited on for a while; one killed or replaced is gone within a second.
import { createConnection, type Socket } from 'node:net';
import { z } from 'zod';
import { CLIENT, HOST } from '../core/budgets.js';
import { stampedSchema, type Stamped } from '../core/events.js';
import { readStamped } from '../core/read-stamped.js';
import { encode, idOf, inbound, lineSplitter } from '../core/rpc.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { logClient, UNKNOWN_TYPE, unappliedLine } from '../core/stalls.js';
import { refusedPictures } from '../core/sent-refusals.js';
import { CUT_ALREADY, UNKNOWN_ALREADY } from '../core/relay.js';
import type { Program } from './handover.js';

export type Client = {
  /** `cid` (scale step 6c): the command's own id, kept the same when it is sent again (`core/rpc.ts request`). */
  readonly call: (method: string, params?: unknown, o?: { readonly cid?: string }) => Promise<Result<unknown, string>>;
  /** Everything this client asks for is about the repo it attached to; one daemon serves many (A8). */
  readonly attach: (repo: string) => void;
  readonly onEvent: (listener: (e: Stamped) => void) => () => void;
  /** The socket went away — the daemon exited, or stopped answering (T36): told once, with the reason every
   *  waiter was settled with. A fake has no socket and none of this. */
  readonly onClose?: (listener: (reason: string) => void) => () => void;
  /** The daemon still runs and has answered nothing past the probe's clock (`since` the probe went out), or has spoken
   *  since (`null`): "Briefy is busy", never gone. Only a socket that can look at its daemon's process is ever busy
   *  (`connect`). */
  readonly onBusy?: (listener: (since: number | null) => void) => () => void;
  readonly close: () => void;
};

/** The picture on this machine's clipboard, or why there is none (`clipboard.ts`). */
export type Clipped = { readonly kind: 'picture'; readonly png: Buffer } | { readonly kind: 'none'; readonly why: string };
export type ReadClipboard = () => Promise<Clipped>;

/** **The daemon on another machine** (`briefy --host`, `host.ts`): this socket is an ssh link to it. A path the daemon
 *  names is a path *there*, so a program that opens one runs there too, on this terminal, over the same link — and
 *  what is only this machine's (a dropped file, the folder picker, a window editor) says so instead of acting here. */
export type There = {
  /** The machine as you named it to ssh: what every line about it says. */
  readonly target: string;
  /** Its home: where `~` and a relative path in `/repo add` are read from, as ssh and scp read them. */
  readonly home: string;
  /** A program run on that machine with this terminal (`ssh -t`). */
  readonly run: (p: Program) => Program;
  /** That machine's own editor — its `$VISUAL`, `$EDITOR`, else vi — on `args`, with this terminal. */
  readonly edit: (args: readonly string[]) => Program;
};

/** What every waiter is settled with, and every later call answered with at once, when the socket is gone. */
export const DISCONNECTED = 'disconnected';

/** **A call whose failure the bus will carry**, so a client that is listening does not say it twice. A turn's
 *  refusal arrives as `turn.error` on the event stream, which every client already draws; saying it again off the
 *  call's own answer would be the same error on two lines.
 *
 *  The two `turn.run` refusals that never became a turn are the exceptions, and are the caller's to say: a turn
 *  already running, and a socket that died under the line — the line was echoed, the daemon may never
 *  have read it, and nothing else on screen says so.
 *
 *  One owner because two clients read it: the cockpit's corner and the side panel's line. A refused command is a
 *  `turn.error` too, so without this the panel would answer every `/merge` that does not land with the same sentence
 *  twice. */
// A line sent again that the daemon cut short or cannot place has no event of its own to say so.
export const saidOnTheBus = (method: string, error: string): boolean => method === 'turn.run' && !error.startsWith('a turn is already') && !error.startsWith(DISCONNECTED) && !refusedPictures(error) && error !== CUT_ALREADY && error !== UNKNOWN_ALREADY;

/** The clocks the socket keeps: the budget's, or a test's shorter ones. `busyMs` is read only where the socket can look
 *  at its daemon's process, which it does every `probeMs`. */
export type Clocks = { readonly deadAfterMs: number; readonly probeMs: number; readonly busyMs?: number };

/** What the socket ends with when the process it was opened on is killed or replaced, however its socket behaves. */
export const LOST = `${DISCONNECTED}: the daemon this socket was opened on is gone`;

/** The clock under a call (T36 row 1). Armed when a call goes out; it looks again after `deadAfterMs`. A call
 *  still waiting with nothing arrived on the socket since is a daemon that may be gone: `status` is asked — the
 *  cheapest thing it answers, from memory — and `probeMs` later, still nothing, the socket is dead unless `busy`
 *  says its daemon still runs, and then it is looked at again every `probeMs` for as long as `busy` allows.
 *  Anything arriving at all — an event, another call's answer — is a daemon that is alive and merely slow. */
const deadWatch = (o: { readonly clocks: Clocks; readonly heardAt: () => number; readonly waiting: () => boolean; readonly probe: () => void; readonly busy: (probedAt: number) => boolean; readonly die: () => void }): { readonly sent: () => void; readonly stop: () => void } => {
  let timer: NodeJS.Timeout | null = null;
  let probedAt: number | null = null;
  const arm = (ms: number): void => {
    timer ??= setTimeout(check, ms).unref();
  };
  const check = (): void => {
    timer = null;
    if (!o.waiting()) {
      probedAt = null;
      return;
    }
    if (probedAt !== null && o.heardAt() < probedAt) {
      if (o.busy(probedAt)) arm(o.clocks.probeMs);
      else o.die();
      return;
    }
    probedAt = null;
    const silent = Date.now() - o.heardAt();
    if (silent < o.clocks.deadAfterMs) {
      arm(o.clocks.deadAfterMs - silent);
      return;
    }
    // The probe's own clock is armed before the probe goes out: sending it arms the long clock otherwise.
    probedAt = Date.now();
    arm(o.clocks.probeMs);
    o.probe();
  };
  return {
    sent: () => {
      arm(o.clocks.deadAfterMs);
    },
    stop: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
};

/** Where a line read off the socket goes: an answer to the waiter its id names, an event to the listeners. */
export type Reader = { readonly answer: (id: number, r: Result<unknown, string>) => void; readonly event: (e: Stamped) => void };

/** The type an event that failed its schema still says it is, if it says one. */
const named = z.object({ type: z.string() });
const oneLine = (e: z.ZodError): string => z.prettifyError(e).replaceAll('\n', ' ');

/** **One line off the socket, applied or said**. A client opened before its daemon restarted onto newer code can get
 *  lines it cannot read: dropped without a word, they would leave a merged task drawn working, connected all the while,
 *  with nothing logged; and one that is not JSON would throw away the rest of its read. So a line not JSON, not a
 *  message, an event of a type or shape this client does not read, or one its handler threw on, is one `unapplied` line
 *  in `client.log` with its type and why — and never a throw, so the next line is read as ever. */
export const readLine = (line: string, to: Reader): void => {
  const unapplied = (type: string, why: string): void => {
    logClient(unappliedLine(Date.now(), type, why));
  };
  const json = attempt((): unknown => JSON.parse(line));
  if (!json.ok) {
    unapplied(UNKNOWN_TYPE, json.error.message);
    return;
  }
  const msg = inbound.safeParse(json.value);
  if (!msg.success) {
    unapplied(UNKNOWN_TYPE, oneLine(msg.error));
    return;
  }
  if ('id' in msg.data) {
    to.answer(msg.data.id, msg.data.error === undefined ? ok(msg.data.result) : err(msg.data.error));
    return;
  }
  const event = stampedSchema.safeParse(msg.data.params);
  if (!event.success) {
    unapplied(named.safeParse(msg.data.params).data?.type ?? UNKNOWN_TYPE, oneLine(event.error));
    // Counted too, so the person is told how much this window cannot show.
    readStamped(msg.data.params);
    return;
  }
  const ran = attempt(() => {
    to.event(event.data);
  });
  if (!ran.ok) unapplied(event.data.type, ran.error.message);
};

/** `behind` is whether the daemon this socket was opened on still runs (`pid.ts daemonBehind`): with it, the socket
 *  is let go within `probeMs` of that daemon killed or replaced, and a probe unanswered is a busy daemon waited on for
 *  up to `busyMs`, not a dead one. Without it (a stand, a daemon on another machine) the probe's clock is the word. */
export const connect = (socketPath: string, clocks: Clocks = CLIENT, behind: (() => boolean) | null = null): Promise<Result<Client, string>> =>
  new Promise((resolve) => {
    const pending = new Map<number, (r: Result<unknown, string>) => void>();
    const listeners = new Set<(e: Stamped) => void>();
    const closers = new Set<(reason: string) => void>();
    const busyers = new Set<(since: number | null) => void>();
    const lines = lineSplitter(HOST.answerChars);
    let n = 0;
    const socket: Socket = createConnection(socketPath);
    socket.setEncoding('utf8');
    let connected = false;
    /** The reason this socket is gone, once it is: every later call answers it at once, never waits. */
    let dead: string | null = null;
    /** When the last byte arrived: the one reading that tells a slow daemon from a gone one. */
    let heardAt = Date.now();
    /** Since when the daemon has run and answered nothing (the probe that went unanswered): null while it speaks. */
    let busySince: number | null = null;
    /** The daemon looked at every `probeMs` once the socket is open, where `behind` can look. */
    let life: NodeJS.Timeout | null = null;
    const quiet = (): void => {
      if (busySince === null) return;
      busySince = null;
      for (const l of busyers) l(null);
    };
    /** A probe unanswered: busy while the daemon still runs and `busyMs` has not run out, else the socket's death. */
    const stillRuns = (probedAt: number): boolean => {
      if (behind?.() !== true) return false;
      if (busySince === null) {
        busySince = probedAt;
        for (const l of busyers) l(probedAt);
      }
      return Date.now() - busySince < (clocks.busyMs ?? CLIENT.busyMs);
    };
    const settleAll = (reason: string): void => {
      for (const waiter of pending.values()) waiter(err(reason));
      pending.clear();
    };
    /** Gone, once: the clocks stopped, busy no longer, every waiter settled, the socket let go, the closers told. */
    const die = (reason: string): void => {
      if (dead !== null) return;
      dead = reason;
      watch.stop();
      if (life !== null) clearInterval(life);
      quiet();
      busyers.clear();
      settleAll(reason);
      socket.destroy();
      for (const l of closers) l(reason);
      closers.clear();
    };
    socket.on('error', (e) => {
      if (!connected) resolve(err(e.message));
      die(`${DISCONNECTED}: ${e.message}`);
    });
    // `end` is the other side closing — a daemon that exited — and `close` does not always follow it (T36).
    socket.on('end', () => {
      die(DISCONNECTED);
    });
    socket.on('close', () => {
      die(DISCONNECTED);
    });
    socket.on('data', (chunk: string) => {
      heardAt = Date.now();
      quiet();
      const read = lines(chunk);
      for (const line of read.lines) handle(line);
      if (read.overflowed) tooLong(read.cut);
    });
    /** An answer past what one may be is dropped, and its caller is told: it would wait for ever. */
    const tooLong = (cut: string): void => {
      const id = cut.startsWith('{"id"') ? idOf(cut) : -1;
      const waiter = pending.get(id);
      pending.delete(id);
      waiter?.(err(`the answer was longer than ${String(HOST.answerChars)} characters, the most one may be, and was not read`));
    };
    const handle = (line: string): void => {
      readLine(line, {
        answer: (id, r) => {
          const waiter = pending.get(id);
          pending.delete(id);
          waiter?.(r);
        },
        event: (e) => {
          for (const l of listeners) l(e);
        },
      });
    };
    // The repo this client is in travels with every call, so one daemon can answer for several (A8).
    let repo = '';
    const withRepo = (params: unknown): unknown => {
      if (repo === '') return params;
      if (params === undefined) return { repo };
      // A call that names its own repo keeps it: answering another repo's card goes to that repo's asker (17.1).
      return typeof params === 'object' && params !== null ? { repo, ...params } : params;
    };
    /** One request out, its answer to `done` — a call's, or the probe's, which nobody waits on. */
    const send = (method: string, params: unknown, done: (r: Result<unknown, string>) => void, cid?: string): void => {
      n += 1;
      pending.set(n, done);
      socket.write(encode({ id: n, method, params: withRepo(params), ...(cid === undefined ? {} : { cid }) }));
      watch.sent();
    };
    const watch = deadWatch({ clocks, heardAt: () => heardAt, waiting: () => pending.size > 0, probe: () => { send('status', undefined, () => undefined); }, busy: stillRuns, die: () => { die(DISCONNECTED); } });
    socket.once('connect', () => {
      connected = true;
      heardAt = Date.now();
      // Armed only once open: a death before it would settle a promise nobody has been handed yet.
      if (behind !== null) {
        life = setInterval(() => {
          if (!behind()) die(LOST);
        }, clocks.probeMs).unref();
      }
      resolve(
        ok({
          call: (method, params, o) =>
            new Promise((done) => {
              if (dead !== null) done(err(dead));
              else send(method, params, done, o?.cid);
            }),
          attach: (where) => {
            repo = where;
          },
          onEvent: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          onClose: (listener) => {
            if (dead !== null) listener(dead);
            else closers.add(listener);
            return () => {
              closers.delete(listener);
            };
          },
          onBusy: (listener) => {
            busyers.add(listener);
            return () => {
              busyers.delete(listener);
            };
          },
          close: () => {
            socket.end();
          },
        }),
      );
    });
  });

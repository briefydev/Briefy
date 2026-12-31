// A client whose daemon went away says so and comes back. When its daemon exits under it, a client is left with no
// socket, every call pending for ever, and a screen that keeps drawing the ghost's state while a typed line is echoed
// and never sent. Two things here.
//
// The **holder**: the `Client` the session is handed is not the socket but a box around one. The listeners are
// the box's own, the repo stamp is the box's own, and the socket underneath is swapped when the daemon is back —
// nothing that subscribed (the loop's batch, the stall watch, the effects) has to know.
//
// The **reconnect**: on the socket's death the bar says so (`ui/status.ts GONE`), the composer keeps its draft
// and queues what is typed (`lines.ts`), the socket is opened again every `CLIENT.reconnectMs`, and on success
// the session re-attaches its folder and re-runs the attach fetches (`attach.ts fetchAttachment`) — the same
// rebuild a repo switch lands (`switch.ts landed`) — so the screen is the daemon's state again, never the ghost's.
// Until they answer the room stays as it was last drawn, and an answer that missed a read never wipes it.
import { CLIENT } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { randomUUID } from 'node:crypto';
import type { Result } from '../core/result.js';
import { RESENT_METHODS, statusResult } from '../core/rpc.js';
import { isObject } from '../core/schema.js';
import { readBoard } from './board-read.js';
import { driftLine, logClient } from '../core/stalls.js';
import { buildStamp, newerDaemon } from '../harness/install.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { boardDrift } from '../ui/tree-board.js';
import { fetchAttachment, type Attachment } from './attach.js';
import type { Session } from './session.js';
import { landed } from './switch.js';
import { FAILED, type Tell } from '../ui/live.js';
import { quietUpdate, updateCard, OLDER } from './reload.js';
import { CAN, TERMINAL_CLIENT } from '../core/hello.js';
import { hello } from './greet.js';
import { marked, owed, readWhole, resumeRoom, type Marks } from './resume-room.js'; import { leftAfterAll } from '../ui/waiting.js'; import { lostAtBack } from './lost-line.js'; import { createStopped } from './stopped.js'; import type { Wake } from '../revive.js'; import { STOPPED_ON_PURPOSE } from '../core/stop-mark.js';

export type Holder = Client & {
  /** The socket underneath, replaced: the listeners stay, the repo stamp is carried, the old one is let go. `held`:
   *  what it says is kept, not fanned, until `release` — a room being read again hears nothing ahead of the read. */
  readonly swap: (next: Client, held?: boolean) => void;
  /** What was held, fanned in the order it came, less the events `drawn` names — the read drew those. */
  readonly release: (drawn?: (e: Stamped) => boolean) => void;
  /** The socket underneath died — never on `close()`, which is this client leaving. */
  readonly onDead: (listener: () => void) => () => void;
  readonly onBusy: NonNullable<Client['onBusy']>;
};

/** A `Client` that outlives its socket. Every subscription is made on the holder and fanned from whatever socket
 *  is underneath; `swap` moves them. A socket with no `onClose` (a fake) can never be found dead. */
export const holderOf = (first: Client): Holder => {
  const listeners = new Set<(e: Stamped) => void>();
  const deaths = new Set<() => void>();
  const busyers = new Set<(since: number | null) => void>();
  let kept: Stamped[] | null = null;
  const fan = (e: Stamped): void => {
    if (kept !== null) kept.push(e);
    else for (const l of listeners) l(e);
  };
  const fanBusy = (since: number | null): void => { for (const l of busyers) l(since); };
  let repo = '';
  let closed = false;
  let socket = first;
  let lost = false;
  let off: readonly (() => void)[] = [];
  const hold = (next: Client): void => {
    for (const f of off) f();
    socket = next;
    lost = false;
    if (repo !== '') next.attach(repo);
    const onDead = (): void => {
      if (closed) return;
      lost = true;
      for (const d of deaths) d();
    };
    off = [next.onEvent(fan), next.onClose?.(onDead) ?? ((): void => undefined), next.onBusy?.(fanBusy) ?? ((): void => undefined)];
  };
  hold(first);
  /** **A command the socket died under is sent again** (scale step 6c): under one id, so the daemon runs it once
   *  whether the first send reached it or not, once the next socket is in — within `CLIENT.resendMs`, else the death
   *  is the answer, as before. Never what keeps a quitting client up: `close` answers every wait at once. */
  const swapped = new Set<(next: 'in' | 'none') => void>();
  const nextSocket = (): Promise<boolean> => new Promise((resolve) => {
    const timer = setTimeout(() => { swapped.delete(back); resolve(false); }, CLIENT.resendMs).unref();
    const back = (next: 'in' | 'none'): void => { clearTimeout(timer); resolve(next === 'in'); };
    swapped.add(back);
  });
  const resent = async (method: string, params: unknown): Promise<Result<unknown, string>> => {
    const cid = randomUUID(), at = repo; // sent again to the folder it was sent in: a call naming its repo keeps it (`withRepo`)
    const first = await socket.call(method, params, { cid });
    if (first.ok || closed || !first.error.startsWith(DISCONNECTED) || !(await nextSocket())) return first;
    return socket.call(method, at === '' || !isObject(params) ? params : { repo: at, ...params }, { cid });
  };
  return {
    // A line sent under a name of its own asks for its answer by that name instead (`ui/turn-wire.ts rejoined`).
    call: (method, params, o) => (RESENT_METHODS.has(method) && o === undefined && !(isObject(params) && 'ref' in params) ? resent(method, params) : socket.call(method, params, o)),
    attach: (where) => {
      repo = where;
      socket.attach(where);
    },
    onEvent: (l) => {
      listeners.add(l);
      return () => { listeners.delete(l); };
    },
    close: () => {
      closed = true;
      for (const back of swapped) back('none'); swapped.clear(); socket.close();
    },
    swap: (next, held = false) => {
      if (held) kept ??= [];
      hold(next);
      for (const back of swapped) back('in');
      swapped.clear();
    },
    release: (drawn = () => false) => {
      const were = kept ?? [];
      kept = null;
      for (const e of were) if (!drawn(e)) fan(e);
    },
    onDead: (l) => {
      deaths.add(l);
      // A socket that died before anyone listened: a window opened as its daemon restarted never knocked again (2026-12-15).
      // Said once the caller is done: the loop arms this while it is still being built.
      if (lost) queueMicrotask(() => { if (lost && deaths.has(l)) l(); });
      return () => { deaths.delete(l); };
    },
    onBusy: (l) => {
      busyers.add(l);
      return () => { busyers.delete(l); };
    },
  };
};

/** What the corner says once the socket is back and the session is the daemon's again. */
export const BACK = 'the daemon is back';

type Deps = {
  readonly session: Session;
  /** The socket, opened again: the launcher's own `connect(paths.socket)`. */
  readonly again: (o?: Wake) => Promise<Result<Client, string>>;
  readonly say: Tell;
  /** A frame is due, and the queue and the effects with it: the loop's `settle`. */
  readonly settle: () => void;
  /** How long between tries; the budget's unless a test says otherwise. */
  readonly everyMs?: number;
  /** Why a try failed is said, once per reason: an ssh link's reasons are sentences worth reading ("Connection
   *  refused", "Permission denied") — a local socket's are errnos, and stay unsaid (`briefy --host`, `host.ts`). */
  readonly tells?: true;
  /** How often the crew is checked against the daemon's board while connected; the budget's unless a test says. */
  readonly checkMs?: number;
  /** The conversation the room was opened with: the newest kept event in it is where a resume reads on from. */
  readonly tail?: readonly Stamped[];
  /** The update taken by itself (`reload.ts takeUpdate`), for the daemon build it is for; without it, R alone takes it. */
  readonly reload?: (forBuild: string) => void;
  /** How long since the last input, in milliseconds (`stalls.ts quietFor`). */
  readonly quietFor?: () => number;
  /** The knocks a start asked with S is given to answer (`stopped.ts`); its own count unless a test says otherwise. */
  readonly startsWithin?: number;
};

/** What the terminal says in its hello on every connection (scale step 6b): it reads rows as they change and resumes;
 *  it names no topics, so it hears every event of its folder as before. */
const TERMINAL = { client: TERMINAL_CLIENT, capabilities: [CAN.rows, CAN.resume, CAN.senders] } as const;

/** Why a window's crew drifted, where its daemon was built after it (S208), and what the corner says of it once. */

/** The reconnect, armed on the holder: from the socket's death to the session re-attached, and the crew checked
 *  against the daemon's board while connected (`check`, S208). `stop` is quitting. */
export const createReconnect = (holder: Holder, d: Deps): { readonly stop: () => void; readonly check: () => Promise<void> } => {
  const s = d.session;
  // The folder on screen, carried to every socket after the first: the launcher stamped that one itself, so the chat
  // after a restart worked in the daemon's home folder under the project's own name (2026-12-15).
  if (s.state().attached.folder !== '') holder.attach(s.state().attached.folder);
  // The newest kept event heard, and what this connection's daemon can do (step 6b): said again on every socket.
  const marks: Marks = { seq: 0, at: 0 };
  marked(marks, d.tail ?? []);
  // A stop you asked for is no death: where a knock says so, no daemon starts here until you say (`stopped.ts`).
  const stop = createStopped(s, { knock: () => { schedule(); }, say: d.say, changed: () => { d.settle(); }, ...(d.startsWithin === undefined ? {} : { within: d.startsWithin }) }); const offMarks = holder.onEvent((e) => { marked(marks, [e]); });
  let offered: readonly string[] = [];
  /** The build this connection's daemon said in its hello, null where it said none (an older daemon). */
  let built: string | null = null;
  const greeted = async (): Promise<void> => {
    const said = await hello(holder, TERMINAL);
    offered = said?.capabilities ?? [];
    built = said?.build ?? null;
  };
  void greeted();
  let timer: NodeJS.Timeout | null = null;
  let trying = false;
  let stopped = false;
  /** A daemon that is up but refused the folder is said once per outage, not once per second. */
  let refused = '';
  const schedule = (): void => {
    if (stopped || trying || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      void attempt();
    }, d.everyMs ?? CLIENT.reconnectMs);
  };
  /** The session rebuilt from the daemon that answered — what `switch.ts` lands for a move, for the same folder.
   *  The ghost's cards go; the daemon's own come back with its status. The queue is the one thing kept: it is
   *  what was typed while the daemon was away, and `settle` sends it now, one line at a time (§C3) — and with it
   *  the card answers the socket took down (`card-close.ts keepsRefusedCards`), which `settle` sends at once. */
  const rebuilt = (a: Attachment): void => {
    const { queue, held } = s.state().extra;
    landed(s, a, []);
    const read = [...a.tail, ...(a.heard ?? [])]; readWhole(marks, read);
    s.setExtra((x) => ({ ...x, queue: leftAfterAll(queue, read), held }));
    if (toldOlder) updateCard(s);
  };
  /** A refresh that missed a read keeps the room drawn (S17) and reads it again on the socket it has, until one
   *  lands — never by opening another: the daemon is up. A move or a second death since ends it. */
  let rereading: NodeJS.Timeout | null = null;
  const reread = (): void => {
    rereading = setTimeout(() => {
      rereading = null;
      void refresh();
    }, d.everyMs ?? CLIENT.reconnectMs);
  };
  const unread = (): void => {
    if (rereading !== null) clearTimeout(rereading);
    rereading = null;
  };
  /** What came back for the folder on screen, landed where it is whole and still this session's to land. */
  const answered = (a: Attachment, seq: number): void => {
    if (s.state().attached_seq !== seq) return;
    if (a.missed === true) reread();
    else rebuilt(a);
  };
  /** The folder on screen read again, with the attach count it was asked under: a move since owns the screen. */
  const reading = async (): Promise<{ readonly seq: number; readonly a: Result<Attachment, string> }> => {
    const seq = s.state().attached_seq;
    return { seq, a: await fetchAttachment(holder, s.state().attached.folder) };
  };
  const refresh = async (): Promise<void> => {
    const { seq, a } = await reading();
    // Gone again: the reconnect owns the next answer.
    if (stopped || s.state().extra.gone) return;
    if (a.ok) answered(a.value, seq);
    else reread();
    d.settle();
  };
  /** The socket in use died, maybe while the room was still being read off it. */
  let dead = false;
  /** The daemon is the session's again, whatever its answer held — unless its socket died under the read: said "back"
   *  then, the window stood on a dead socket and never knocked again (2026-12-15). */
  const back = (): void => {
    if (dead) { unread(); return; }
    s.setExtra((x) => ({ ...x, gone: false }));
    refused = '';
    d.say(BACK); lostAtBack(s, d.say); // a line the socket took down, given back now the room is the daemon's
    d.settle();
  };
  /** The socket swapped in: what was missed, where this daemon can say it (step 6b), else the room read whole. */
  const resumed = async (): Promise<boolean> => {
    await greeted();
    return offered.includes(CAN.resume) ? resumeRoom(holder, s, marks) : owed(marks);
  };
  const landNext = async (): Promise<void> => {
    // A room read whole hears the socket as it always did; a resume has let go of it already (`resumeRoom`).
    if (await resumed().finally(() => { holder.release(); })) {
      back();
      return;
    }
    // The room stays drawn while the reads are out (S17): it is the selected project's last known state.
    const { seq, a } = await reading();
    if (a.ok) {
      answered(a.value, seq);
      back();
    } else if (!a.error.startsWith(DISCONNECTED) && a.error !== refused) {
      refused = a.error;
      d.say(a.error, '', FAILED);
    }
  };
  /** Read through a call, because the wait for the socket is where quitting happens under it. */
  const quitting = (): boolean => stopped;
  /** A knock nothing answered: the stop's card where that is why (`stopped.ts`), else the link's reason, said once. */
  const unanswered = (why: string): void => {
    stop.knocked(why);
    if (d.tells === true && why !== refused && why !== STOPPED_ON_PURPOSE) { refused = why; d.say(why, '', FAILED); }
  };
  const attempt = async (): Promise<void> => {
    if (quitting()) return;
    trying = true;
    try {
      const opened = await d.again(stop.wake());
      if (!opened.ok) { unanswered(opened.error); return; }
      // Quit while the socket was opening: the one just opened is closed, not held — nothing keeps the process up.
      if (quitting()) {
        opened.value.close();
        return;
      }
      // What the next socket says is held until the room has caught up: fanned at once, a kept event would move the
      // marks past what was kept while away, and the loop would draw it ahead of the read and again from the read.
      // A daemon answers: Briefy is not stopped, whatever its answer for this folder turns out to be (`stopped.ts`).
      dead = false; holder.swap(opened.value, true); stop.knocked(null);
      await landNext();
    } finally {
      trying = false;
      // Back on a socket: a daemon restarted onto newer code is found now, off the build its hello said — no call of
      // its own — not at the next minute's look.
      if (s.state().extra.gone) schedule();
      else if (!toldOlder && built !== null && newerDaemon(built, buildStamp())) newerFound(built);
    }
  };
  const gone = (): void => {
    dead = true;
    if (stopped || s.state().extra.gone) return;
    unread();
    s.setExtra((x) => ({ ...x, gone: true, daemonBusy: false }));
    d.settle();
    schedule();
  };
  /** The daemon running but answering nothing, and speaking again: the bar's "Briefy is busy" (`client.ts onBusy`). */
  const busy = (since: number | null): void => {
    const daemonBusy = since !== null;
    if (stopped || s.state().extra.daemonBusy === daemonBusy) return;
    s.setExtra((x) => ({ ...x, daemonBusy }));
    d.settle();
  };
  /** **The crew checked against the daemon's board**: a client connected all along can still draw a task working after
   *  the daemon has merged it. Every `checkMs` and on focus the board is read; where the tree differs, one line says
   *  what and the room is drawn again by the refresh above — never a second path. A window on older code than its
   *  daemon is the likeliest why, and is said once. */
  let checking = false;
  let toldOlder = false;
  const occupied = (): boolean => stopped || trying || checking || rereading !== null || s.state().extra.gone || toldOlder;
  /** What the tree says that the board does not, '' where they agree or the answer is no longer this screen's. */
  const drifted = async (): Promise<string> => {
    // A daemon that says each row as it changes has nothing for the minute's look to find.
    if (offered.includes(CAN.rows)) return '';
    const seq = s.state().attached_seq;
    const rows = await readBoard(holder);
    if (rows === null || stopped || s.state().extra.gone || s.state().attached_seq !== seq) return '';
    return boardDrift(s.state().tree.tasks, rows);
  };
  /** The daemon's build where it is newer than this client's, else null. */
  const older = async (): Promise<string | null> => {
    const st = await holder.call('status');
    const build = st.ok ? statusResult.safeParse(st.value).data?.build : undefined;
    return build !== undefined && newerDaemon(build, buildStamp()) ? build : null;
  };
  const quiet = quietUpdate(s, d);
  /** This window is on older code than its daemon: the card, said once, and the update taken at a quiet moment. */
  const newerFound = (build: string): void => {
    if (stopped || s.state().extra.gone) return;
    toldOlder = true;
    updateCard(s);
    logClient(`${new Date().toISOString()} ${OLDER}`);
    d.settle();
    quiet.arm(build);
  };
  const check = async (): Promise<void> => {
    if (occupied()) return;
    checking = true;
    try {
      const newer = await older();
      if (newer !== null) {
        newerFound(newer);
        return;
      }
      const what = await drifted();
      if (what === '') return;
      logClient(driftLine(Date.now(), what));
      await refresh();
    } finally {
      checking = false;
    }
  };
  const checks = setInterval(() => {
    void check();
  }, d.checkMs ?? CLIENT.checkMs);
  checks.unref();
  const off = holder.onDead(gone);
  const offBusy = holder.onBusy(busy);
  return {
    stop: () => {
      stopped = true;
      off();
      offMarks();
      offBusy();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      clearInterval(checks);
      quiet.stop();
      unread();
    },
    check,
  };
};

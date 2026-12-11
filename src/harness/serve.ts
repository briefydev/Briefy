// One connection, one repo, one event stream (A8; M17 17.1 "spaces"): a client attaches to a repo by cwd, every
// later call carries that repo, and the events it hears are that repo's — except the few that cross repos on
// purpose: a card from any repo (the developer answers it wherever they are) and the theme (it is theirs, not a
// repo's). Split out of `daemon.ts` so an eval can drive the router and the filter without a socket.
import { z } from 'zod';
import type { Duplex } from 'node:stream';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { attachedResult, attachParams, encode, lineSplitter, request, type Request } from '../core/rpc.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { HOST } from '../core/budgets.js';
import { begin, driftSampler, ranSince, SAMPLE_MS } from '../core/drift.js';
import { heldBy, heldWords, NO_SCRIPT, type HeldBy } from '../core/held-by.js';
import { log } from '../core/log.js';
import { frameOff } from './jobs.js';
import type { Booted } from './boot.js';
import { handlersFor, type Handler } from './handlers.js';
import { blindToSenders, hears, helloOn, toBlind, type Greeted } from './hello.js';
import { underId, type Once } from './once.js';
import { leaveForUpdate, safeUpdate, type SafeUpdate, type Starts, type UpdateRules } from './safe-update.js';
import type { Repos } from './repos.js';
import { openedInstead, removedNote } from '../core/repo.js';
import { BUG } from './fault.js';
import { homedir } from 'node:os';
import { megabytes } from '../core/words.js';
import { laterRunning } from './front-actions.js';
import { takeShellKeys } from '../providers/keys.js';

export type Route = (method: string, params: unknown) => Handler | null;

/** Which attachment a call is about: the folder the client attached to (`Booted.folder`), or the one the daemon
 *  itself started in. It is carried as `repo` on the wire, and for a git folder the two are the same string. */
const repoOf = (params: unknown): string => {
  const parsed = attachParams.safeParse(params);
  return parsed.success ? parsed.data.repo : '';
};

/** `daemon.update`'s one word, `{ ifNoCard: true }`: a script's update, held while a card is up (`safe-update.ts`). A client
 *  that sends none asks as it always did. */
const IF_NO_CARD = z.object({ ifNoCard: z.literal(true) });
const ifNoCard = (params: unknown): boolean => IF_NO_CARD.safeParse(params).success;

/** The sidebar's first row — where the chat opens when `briefy` starts in a folder you removed — or null. */
const listedFolder = (repos: Repos): string | null => {
  const rows = repos.rows();
  return rows.ok ? (rows.value[0]?.repo ?? null) : null;
};

/** Where an attach lands, for a folder you removed (the owner, 2026-10-13): `briefy` started in one opens on the folder the
 *  sidebar lists first — a fresh connection only, since a move or a reconnect already stands where it was put — and in
 *  the removed folder as before where none is listed. */
type Landing = { readonly at: string; readonly removed: boolean; readonly instead: string | null };
const landing = (repos: Repos, where: string, o: { readonly fresh: boolean; readonly adopt: boolean }): Landing => {
  const removed = repos.archived(where) && !o.adopt;
  const instead = removed && o.fresh ? listedFolder(repos) : null;
  return { at: instead ?? where, removed, instead };
};

/** What a folder you removed greets you with — why its row is not there and the ways back (Part G), a bare folder too —
 *  or which folder the chat opened on instead; null for any other folder. */
const removedSaid = (where: string, l: Landing, b: Pick<Booted, 'repo' | 'folder'>): string | null => {
  if (l.instead !== null) return openedInstead(where, l.instead, homedir());
  return l.removed ? removedNote(b.repo === '' ? b.folder : b.repo, homedir()) : null;
};

/** What an attach answers with beside its note (`core/rpc.ts attachedResult`). */
type Joined = Omit<z.infer<typeof attachedResult>, 'note'>;

/** One handler table per attachment, built once and kept: a client's calls land in its own repo (A8). */
/** What the daemon adds to an attach's note beside the folder's own words (T30): a newer Briefy, an upgrade —
 *  once each; a router with none greets with nothing. */
export type RouterOptions = {
  readonly greet?: () => Promise<string>;
  /** The daemon's queue of starts, held while an update waits (S107). */ readonly starts?: Starts;
  /** How an update waits (`safe-update.ts UpdateRules`). */ readonly update?: UpdateRules;
};
export const router = (repos: Repos, o: RouterOptions = {}): { readonly route: Route; readonly update: SafeUpdate } => {
  // Keyed by the attachment itself, not its path: an attachment dropped for a stale folder and booted again at
  // the same path is a new object with a new pool, and a table keyed by path served the old one's (2026-09-15).
  // …and built again when its folder grows into a repo under it (`boot.ts grow`): the same attachment, a new body, whose
  // store and loops the table's readers were handed when it was built. The line still answering on the old table is
  // counted with the attachment's (`handlers.ts`), so `status.busy` stays true through the growth.
  const tables = new WeakMap<Booted, { readonly store: Booted['store']; readonly handlers: ReadonlyMap<string, Handler> }>();
  // Whether each attachment's chat turn runs, while it may: one gone from `repos` (released idle, dropped as stale)
  // is forgotten once its turn is over, and its handlers, front and store scope with it (review of #932).
  const answering = new Map<Booted, () => boolean>();
  const chatting = (): boolean => {
    const here = new Set(repos.all());
    for (const [b, busy] of answering) if (!here.has(b) && !busy()) answering.delete(b);
    return [...answering.values()].some((busy) => busy());
  };
  const tableFor = (b: Booted): ReadonlyMap<string, Handler> => {
    const existing = tables.get(b);
    if (existing?.store === b.store) return existing.handlers;
    const { handlers, isBusy } = handlersFor(b);
    tables.set(b, { store: b.store, handlers });
    chatting();
    answering.set(b, isBusy);
    return handlers;
  };
  const attach: Handler = async (params) => {
    const parsed = attachParams.safeParse(params);
    if (!parsed.success) return err('repo.attach needs {cwd}');
    // **Any folder attaches, git or not** (§4b). It used to refuse to move an already-attached connection onto
    // a folder git had never seen — because every bare folder attached under the key `''`, one per daemon, so a
    // second one would have left the wire hearing both. Bare attachments are keyed by their own folder now, so
    // there is nothing left to refuse: the folder joins the room, chat works there, and the git question is
    // asked by the first task line and only then.
    const where = parsed.data.cwd === '' ? parsed.data.repo : parsed.data.cwd;
    // The **pick's** own two answers, before anything is attached (§4b): a place no project lives is refused
    // and the folder is not added, and an empty folder is a repo by the time the attach reads it.
    //
    // A pick is a connection **already somewhere** being moved (`parsed.data.repo` is its current key); a fresh
    // connection is a boot, and `briefy` started in a folder gets the offline room whatever the folder is. The
    // handler cannot otherwise tell the two apart, and refusing a boot means the client draws a folder it never
    // attached to while every call falls through to another repo's attachment (R20 review, blocker).
    const ready = where === '' || parsed.data.repo === '' ? ok('') : await repos.prepare(where);
    if (!ready.ok) return ready;
    const land = landing(repos, where, { fresh: parsed.data.repo === '' && !parsed.data.here, adopt: parsed.data.adopt });
    const joined = await joining(land.at, { adopt: parsed.data.adopt });
    if (!joined.ok) return joined;
    const j = joined.value;
    const own = removedSaid(where, land, j) ?? ready.value;
    return ok({ repo: j.repo, folder: j.folder, note: await noted(own), candidate: j.candidate, adapters: j.adapters, terminals: j.terminals });
  };
  /** The folder's attachment, booted here, as the client draws it. */
  const joining = async (at: string, a: { readonly adopt: boolean }): Promise<Result<Joined, string>> => {
    const booted = await repos.attach(at, a);
    if (!booted.ok) return booted;
    tableFor(booted.value);
    const b = booted.value;
    return ok({ repo: b.repo, folder: b.folder, candidate: b.front.candidate, adapters: [...b.adapters], terminals: [...b.terminals] });
  };
  /** The note with the boot row (T30) beside the folder's own words: a newer Briefy or an upgrade, said once. */
  const noted = async (own: string): Promise<string> => [own, (await o.greet?.()) ?? ''].filter((l) => l !== '').join(' · ');
  // Built at once, as before, but never kept here: the daemon's first attachment goes idle like any other.
  tableFor(repos.all()[0] ?? repos.of('') ?? (() => { throw new Error('no repo attached'); })());
  /** **A bare attachment re-reads its folder around every call** (T32). It answers for a folder git had never
   *  seen, and the folder can become a repo behind its back — `git init` in a terminal, `! git init` in the
   *  composer (its own shell turn), a clone into it — with nothing on the bus to say so: the owner's `!git init`
   *  ran and every turn after it still read "not a git repo" (2026-09-20). One stat for `.git` before the call
   *  and one after; git's own word only once it is there, through the attach, which boots the real attachment,
   *  drops the stale one and says so on the wire (`repos.ts`). The call lands on whichever attachment the
   *  folder deserves now; the one after the call is not waited for, so a shell turn answers at its own speed. */
  // A growth already under way is waited on (item 17), so the call lands on the repo the folder is becoming — but not by
  // the calls a person makes while it runs, nor after one failed: a stop, the status that says the turn is still busy, an
  // answer to a card are answered at once and read nothing. A line asks a failed growth again at once; any other call
  // only after its wait (`boot.ts growOn`).
  const reread = async (b: Booted, method: string): Promise<Booted> => {
    if (AT_ONCE.has(method) || !existsSync(join(b.folder, '.git'))) return b;
    const growing = b.growing();
    if (growing !== null) {
      await growing;
      return b;
    }
    const fresh = await repos.attach(b.folder, { reread: method !== 'turn.run' });
    return fresh.ok ? fresh.value : b;
  };
  // A folder grown in place is the same attachment with a new body: its table is the one built for that body (`tableFor`).
  const rereading = (b: Booted, method: string, handler: Handler): Handler => async (params, signal) => {
    const now = await reread(b, method);
    const result = await (tableFor(now).get(method) ?? handler)(params, signal);
    if (now.repo === '' && !AT_ONCE.has(method)) void reread(now, method).catch(() => undefined);
    return result;
  };
  // An update that cuts no agent (task row 128): every repo's at once, so the daemon's own — and it waits on a chat turn too.
  const update = safeUpdate({ all: repos.all, chatting, taken: laterRunning, stop: leaveForUpdate, ...(o.starts === undefined ? {} : { starts: o.starts }), ...o.update });
  return {
    update,
    route: (method, params) => {
      if (method === 'repo.attach') return attach;
      if (method === 'daemon.update') return async (asked) => ok(await update.request({ ifNoCard: ifNoCard(asked) }));
      if (method === 'client.frame') return (input) => frameOff(input);
      if (method === 'keys.shell') return takeShellKeys; // the daemon's, not a repo's: sent before any attach (`start.ts`)
      const wanted = repoOf(params);
      const attached = repos.of(wanted);
      // "unknown method: board.list" was the answer to every call naming a repo this daemon has not attached —
      // a lie about the method, for a fault in the attachment, and the one message a second client or the relay
      // gets to debug from (found by hand, R27). The method is fine; say what is actually missing.
      if (attached === null) {
        // …unless the folder is between attachments — dropped as stale, its successor booting (T32): the call
        // waits for the successor and lands there, as the client's own re-attach would.
        const successor = repos.rebooting(wanted);
        if (successor === null) return () => Promise.resolve(err(`no repo attached at ${wanted} — call repo.attach with its path first`));
        return async (params, signal) => {
          const fresh = await successor;
          return fresh.ok ? (tableFor(fresh.value).get(method)?.(params, signal) ?? Promise.resolve(err(`unknown method: ${method}`))) : fresh;
        };
      }
      const handler = tableFor(attached).get(method);
      if (handler === undefined) return null;
      return attached.repo === '' ? rereading(attached, method, handler) : handler;
    },
  };
};

/** One connection: which **attachment** it is on — the folder, which is the repo where there is one — so the
 *  event stream it gets is that attachment's (A8). A second `repo.attach` on the same connection moves it: that
 *  is how one session serves every repo (17.1), and since §4b every bare folder as well. */
export type Wire = Greeted & {
  repo: string;
  /** The daemon's memory of commands by id (scale step 6c): a call sent again under its `cid` runs once. */
  readonly once?: Once;
  /** The connection moved off `from` — the folder it stood in — which may now idle (`repos.ts touch`). */
  readonly moved?: (from: string) => void;
};

/** A handler's answer, or the bug it threw: the stack goes to the daemon's log, the words to the caller, which says
 *  them on the failure's card with where the stack is (task row 117, `fault.ts`). */
const settled = <T>(method: string, outcome: Result<Result<T, string>, Error>): Result<T, string> => {
  if (outcome.ok) return outcome.value;
  log(`${BUG.daemon} on ${method}: ${outcome.error.stack ?? outcome.error.message}`);
  return err(`${BUG.daemon}: ${outcome.error.message}`);
};

/** An attach's answer moves the connection to its folder, and says which it stood in before, if any. */
const movedBy = (wire: Wire, value: unknown): void => {
  const attached = attachedResult.safeParse(value);
  const from = wire.repo;
  if (attached.success) wire.repo = attached.data.folder;
  if (from !== '' && from !== wire.repo) wire.moved?.(from);
};

/** A connection's bounds: the daemon's (`HOST`), or a test's smaller ones. */
type Bounds = Readonly<Record<'lineChars' | 'unsentBytes' | 'behindMs' | 'inFlight' | 'waitingLines', number>>;

/** How often a client behind is looked at: `behindMs` is this many looks. */
const BEHIND_LOOKS = 60;
const MS_PER_S = 1000;

/** A client behind since a write said its buffer passed the mark, caught up at `drain`; the looks it has stayed behind. */
type Reader = { behind: boolean; looks: number };
const readers = new WeakMap<Duplex, Reader>();

const letGo = (socket: Duplex, why: string): void => {
  log(`a client stopped reading: ${why} — its connection is closed, and it connects again`);
  socket.destroy();
};

/** The reader a socket has, watched from its first time behind: a look every `behindMs / BEHIND_LOOKS` on this loop, so
 *  a hold of the daemon's own is never counted against it. */
const readerOf = (socket: Duplex, b: Bounds): Reader => {
  const known = readers.get(socket);
  if (known !== undefined) return known;
  const reader: Reader = { behind: false, looks: 0 };
  const look = setInterval(() => {
    if (!reader.behind) return;
    reader.looks += 1;
    if (reader.looks >= BEHIND_LOOKS) letGo(socket, `it has not caught up in ${String(b.behindMs / MS_PER_S)} s, ${megabytes(socket.writableLength)} unsent`);
  }, b.behindMs / BEHIND_LOOKS);
  look.unref();
  socket.on('drain', () => {
    reader.behind = false;
    reader.looks = 0;
  });
  socket.once('close', () => { clearInterval(look); });
  readers.set(socket, reader);
  return reader;
};

/** A line to one client. One that has stopped reading is let go — no `drain` for `behindMs` of this loop's running time,
 *  or more than `unsentBytes` unsent — connects again and reads afresh (`engine/reconnect.ts`; `say` and `mcp` through
 *  `clients/wait.ts`), and a dead reader's backlog never grows this process. `drain`, not the count, says a client
 *  keeps up: bun counts a socket's unsent bytes coarsely (40 MiB read over 2 s showed 39 MiB unsent to the end, then
 *  one `drain`, 2026-10-22), and a burst of answers is written before any client could read it. */
const send = (socket: Duplex, line: string, b: Bounds = HOST): void => {
  if (socket.destroyed || socket.write(line)) return;
  readerOf(socket, b).behind = true;
  if (socket.writableLength > b.unsentBytes) letGo(socket, `${megabytes(socket.writableLength)} written to it and not read`);
};

/** The id a line asked with, read without parsing it: the answer to a line refused whole still names it. */
const idOf = (line: string): number => {
  const id = /"id"\s*:\s*(\d+)/u.exec(line)?.[1];
  return id === undefined ? -1 : Number(id);
};

/** One connection as its calls run on it: where they are answered, the route they are made on, and its wire. */
type Conn = { readonly socket: Duplex; readonly route: Route; readonly wire: Wire; readonly bounds: Bounds };

const dispatchLine = async (c: Conn, line: string): Promise<void> => {
  const parsed = await tryCatch((): Promise<Request> => Promise.resolve(request.parse(JSON.parse(line))));
  if (!parsed.ok) {
    send(c.socket, encode({ id: idOf(line), error: `bad request: ${parsed.error.message}` }), c.bounds);
    return;
  }
  const handler = c.route(parsed.value.method, parsed.value.params);
  // Under its command id, a call sent again is answered as it stands and never run twice (step 6c, `once.ts`).
  const result = await underId(c.wire.once, parsed.value.cid, async () => settled(parsed.value.method, await timed(parsed.value.method, () => (handler ? tryCatch(() => handler(parsed.value.params)) : Promise.resolve(ok(err(`unknown method: ${parsed.value.method}`)))))));
  if (parsed.value.method === 'repo.attach' && result.ok) movedBy(c.wire, result.value);
  send(c.socket, encode(result.ok ? { id: parsed.value.id, result: result.value } : { id: parsed.value.id, error: result.error }), c.bounds);
};

/** What a call past the connection's queue is told, at once (design §4.3): it may be sent again. */
const busy = (b: Bounds): string => `busy: ${String(b.inFlight)} calls of this connection are running and ${String(b.waitingLines)} more wait — send it again`;

/** Any duplex stream will do — a daemon's socket, a test's stream. */
export const serve = (socket: Duplex, route: Route, wire: Wire, bounds: Bounds = HOST): void => {
  const split = lineSplitter(bounds.lineChars);
  // The connection's lifetime, handed to every call made on it (row 41): a line still waiting in the front's lane
  // when its caller hangs up is never run. Over at `close`, which follows a hang-up of any kind — an `end`, a
  // `destroy`, the client's process killed (each driven under bun, 2026-10-01).
  const gone = new AbortController();
  // At most `HOST.inFlight` of this connection's calls run at once, in the order sent, and `HOST.waitingLines` more wait
  // (design §4.3): a flood of slow calls — each one a git — is no longer started all at once, and past it is told `busy`.
  // What still waits when the caller hangs up never runs, as a line in the front's lane does not: `destroyed` holds at
  // once, where `close` comes a turn later.
  let running = 0;
  const waiting: string[] = [];
  socket.once('close', () => {
    gone.abort();
    waiting.length = 0;
  });
  const theirs: Route = (method, params) => {
    // The hello is the connection's own, not a repo's (step 6a): it is kept on the wire later parts read.
    if (method === 'hello') return helloOn(wire);
    const handler = route(method, params);
    return handler === null ? null : (p) => handler(p, gone.signal);
  };
  const conn: Conn = { socket, route: theirs, wire, bounds };
  const next = (): void => {
    while (running < bounds.inFlight && !socket.destroyed) {
      const line = waiting.shift();
      if (line === undefined) return;
      running += 1;
      void dispatchLine(conn, line).finally(() => {
        running -= 1;
        next();
      });
    }
  };
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    const { lines, overflowed } = split(chunk);
    for (const line of lines) {
      if (running < bounds.inFlight || waiting.length < bounds.waitingLines) {
        waiting.push(line);
        next();
      } else send(socket, encode({ id: idOf(line), error: busy(bounds) }), bounds);
    }
    // One daemon serves every repo and every client on this machine, so a connection that never ends its line
    // is not only its own problem: it grew this process without limit and slowed everyone else's keystrokes
    // (measured 2026-09-04, R27). It is not a request, so the connection goes with it.
    if (overflowed) {
      send(socket, encode({ id: -1, error: `a request must be one line under ${String(bounds.lineChars)} characters — the connection sent more without ever ending it` }), bounds);
      socket.destroy();
    }
  });
  socket.on('error', () => socket.destroy());
};

/** The events that reach a client whatever repo it is attached to: a card needs the developer wherever they are
 *  (17.1: a card from another repo is drawn with that repo's name and answered from there), and the theme is the
 *  developer's, not a repo's (17.0 carried it here). Everything else — a worker's words, a task's rows — is the
 *  attached repo's only, or the tree would fill with another repo's work.
 *
 *  **`shadow.changed` is a repo's, and does not cross** (R20 pass 6, B3). Shadow is earned per repo, and the one
 *  thing a client does with the event is offer the switch for the repo it is attached to — so another repo's
 *  rate reached the dial dialog with `mayConfirm` on it, and Enter confirmed this repo with that repo's number
 *  on the screen. The client applies what it is sent; which repo's it is gets decided here, once.
 *
 *  **Nor does `profile.changed`, for the same reason** (27.1 row 1.49). The dial is `attachRepo`'s, one per repo
 *  and not the developer's as §4 once had it, and the client puts the word on its bar as it arrives — so a dial
 *  moved in one repo read as this repo's position, with that repo's `shadow` beside it. A move of repo refetches
 *  `profile.get` (`engine/attach.ts`), so nothing stale is carried across either.
 *
 *  **`settings.changed` crosses, and carries nothing** (2026-10-01): most settings are the developer's — the review,
 *  the marks, a door — and the rest are a folder's, so the event is only "read yours again": each client asks
 *  `settings.get` for the folder it is attached to, and no repo's value is ever painted on another's dialog. */
/** What a bare folder's calls do not wait on while it grows into a repo (`reread`): the person's own, answered at once. */
const AT_ONCE: ReadonlySet<string> = new Set(['turn.cancel', 'status', 'question.answer']);

const CROSSES_REPOS: ReadonlySet<string> = new Set(['question.asked', 'question.answered', 'permission.request', 'permission.decision', 'theme.changed', 'settings.changed', 'wip.changed', 'login.lapsed', 'repo.initialised', 'repo.left', 'repo.joined', 'repo.renewed']);

/** A client sees its own repo's events, everything from before repos were told apart, and what crosses repos:
 *  the WIP semaphore and the logins are shared, so their events are everyone's too — of them, what its hello asked for. */
export const forThisClient = (wire: Wire, e: Stamped): boolean => (e.repo === undefined || wire.repo === '' || e.repo === wire.repo || CROSSES_REPOS.has(e.type)) && hears(wire.hello, e);

/** One event to every connection it belongs to — the daemon's fan-out, so an eval can drive it over a real socket. */
export const fanOut = (clients: ReadonlyMap<Duplex, Wire>, e: Stamped): void => {
  const began = performance.now();
  const line = encode({ method: 'event', params: e });
  // A line's start with its sender in its words, for a terminal that draws none (`hello.ts toBlind`): made only for one.
  const blind = toBlind(e);
  const blindLine = blind === null ? line : encode({ method: 'event', params: blind });
  for (const [socket, wire] of clients) if (forThisClient(wire, e)) send(socket, blindToSenders(wire.hello) ? blindLine : line);
  slow(`fan-out ${e.type} to ${String(clients.size)} clients`, performance.now() - began, HOST.fanOutMs);
};

/** The one handler whose length is the model's, not the daemon's: `turn.run` answers when the reply has finished
 *  streaming, and `turn.done` on the bus already says how long that took. A line here for every turn would be
 *  a log that cries stall on every question (the first drive of this, 2026-09-16: 1690 ms for one hello). */
const STREAMED: ReadonlySet<string> = new Set(['turn.run', 'turn.join']);

/** A handler run under the clock: its answer unchanged, its time said when it is over the ceiling. */
const timed = async <T>(method: string, run: () => Promise<T>): Promise<T> => {
  const began = performance.now();
  const end = begin(`rpc ${method}`);
  const answer = await run().finally(end);
  if (!STREAMED.has(method)) slow(`rpc ${method}`, performance.now() - began, HOST.handlerMs);
  return answer;
};

/** The processes that watch their loop: the daemon, and the repo hosts it once started (retired in scale step 4), whose
 *  lines older logs still hold — so each line says whose loop it was. */
type Watched ='the daemon' | 'a repo host';

/** One hold the loop watch saw: how long, the process's CPU time over its span, the marked work that ran in it, and
 *  the process it held. */
export type Hold = { readonly ms: number; readonly cpuMs: number; readonly running: readonly string[]; readonly process: Watched; readonly pid: number; /** The code that held it (`core/held-by.ts`): its commonest stacks with their shares; none where no script ran, or where an older line does not say. */ readonly by?: readonly string[] };

/** A hold read back off a log, with the two things its line says beside it: the span its CPU time was counted over
 *  (from the tick before, the hold in it), and when the line was written (`core/log.ts` stamps each one; null for a
 *  line without a stamp). */
export type LoggedHold = Hold & { readonly spanMs: number; readonly at: number | null };

/** `process.cpuUsage` counts in microseconds. */
const MICROS_PER_MS = 1000;
/** What a hold names when no marked work was running in it. */
export const UNMARKED = 'nothing marked';

const holdLine = (h: Hold, span: number): string =>
  `slow loop in ${h.process} (pid ${String(h.pid)}): held ${String(h.ms)}ms, over the ${String(HOST.fanOutMs)}ms ceiling — ${String(h.cpuMs)}ms of CPU in the ${String(Math.round(span))}ms since the tick before; running: ${h.running.length === 0 ? UNMARKED : h.running.join(', ')}; held by: ${heldWords(h.by ?? [])}`;

/** A line before 2026-10-23 ends at `running`; one since says what held the loop after it. */
const HOLD_LINE = /slow loop in (the daemon|a repo host) \(pid (\d+)\): held (\d+)ms, over the \d+ms ceiling — (\d+)ms of CPU in the (\d+)ms since the tick before; running: (.*?)(?:; held by: (.*))?$/u;
const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) /u;

/** When a log line was written, off the stamp `core/log.ts` opens it with; null for a line without one. */
export const stampOf = (line: string): number | null => {
  const at = STAMP.exec(line)?.[1];
  return at === undefined ? null : Date.parse(at);
};

/** A line's list, or none where it says the word for none. */
const listed = (words: string, none: string): readonly string[] => (words === none ? [] : words.split(', '));

/** Every hold a log says, the daemon's and its hosts' alike, read back off the lines `watchLoop` writes (E171 reads its
 *  daemon's stderr with it; `evals/e171/hold-histogram.ts` the daemon's log); every other line passed over. */
export const holdsIn = (log: string): readonly LoggedHold[] =>
  log.split('\n').flatMap((line) => {
    const m = HOLD_LINE.exec(line);
    if (m === null) return [];
    const [, who = '', pid = '', ms = '', cpuMs = '', spanMs = '', running = '', held = NO_SCRIPT] = m;
    return [{ ms: Number(ms), cpuMs: Number(cpuMs), spanMs: Number(spanMs), running: listed(running, UNMARKED), process: who === 'the daemon' ? 'the daemon' : 'a repo host', pid: Number(pid), by: listed(held, NO_SCRIPT), at: stampOf(line) }];
  });

/** The daemon's loop, watched the way the client's is (`core/drift.ts`): a tick every `SAMPLE_MS`, and a
 *  drift past `HOST.fanOutMs` is one line — the loop was held, by a synchronous spawn (`mkfifo`, the keychain
 *  read a worker's home needs, `ps` at a kill), a parse, or a write. While it is held no event reaches a client
 *  and no call is answered, which on the screen is "it stopped" with the client itself keeping perfect time; the
 *  line is what tells the two apart. `stop` is for a test; the daemon runs it until the process ends.
 *
 *  **Each hold names its cause** (S157): beside the wall time, the process's CPU time over the same span — near it,
 *  our own code was busy; far under it, the process was starved (a Mac short of memory, S196) — and the work that
 *  was running when it began (`core/drift.ts ranSince`). Both are read on the sampler's own tick. **And whose loop it
 *  was**: `who` and the pid open the line, since a repo host's lines share the daemon's log (`holdsIn` reads them
 *  back). **And the code that held it** (`core/held-by.ts`): the engine's stacks since the tick before; `held` is for
 *  a test. */
export const watchLoop = (who: Watched, held: HeldBy = heldBy()): { readonly stop: () => void } => {
  let cpuAt = process.cpuUsage();
  let ran: readonly string[] = [];
  const drift = driftSampler({
    every: SAMPLE_MS,
    ceiling: HOST.fanOutMs,
    say: (ms, span) => {
      const used = process.cpuUsage(cpuAt);
      log(holdLine({ ms: Math.round(ms), cpuMs: Math.round((used.user + used.system) / MICROS_PER_MS), running: ran, process: who, pid: process.pid, by: held.named() }, span));
    },
  });
  const timer = setInterval(() => {
    held.tick();
    ran = ranSince();
    drift.tick();
    cpuAt = process.cpuUsage();
  }, SAMPLE_MS);
  return { stop: () => { clearInterval(timer); } };
};

/** **A slow daemon says so in its own log** (the owner, 2026-09-16: "sometimes it's stopped"). A handler or a
 *  fan-out past its ceiling is one line in `daemon.log` naming it and its time — the daemon's half of the trace
 *  the client keeps in `client.log` (`engine/stalls.ts`), so a stall a person met can be read from both ends.
 *  Under the ceiling nothing is written: the log is for what went wrong, never for the daemon's own rhythm. */
const slow = (what: string, ms: number, ceiling: number): void => {
  if (ms > ceiling) log(`slow ${what}: ${String(Math.round(ms))}ms, over the ${String(ceiling)}ms ceiling`);
};

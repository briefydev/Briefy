// The pool's worker contract over the holder's socket: frames and keys reach the same process after a restart.
import { z } from 'zod';
import type { Size } from '../core/cell.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { isReport } from '../core/vt-talk.js';
import { frameResult, screenResult } from '../core/rpc.js';
import { PTY } from '../core/budgets.js';
import type { RoomDoor, RoomNews, RoomSpawn, SpawnOptions, Worker, WorkerAdapter } from './adapter.js';
import { storeAt } from './daemon-git.js';
import type { JailSpec } from './jail.js';
import { tellKnown } from './keeper-known.js';
import { keeperPacket } from './keeper-packet.js';
import { BOUNDARY_CHANGED, NEEDS_LOGIN, NOT_STARTED, keeperSize, keeperNews } from './keeper-wire.js';
import { registerKeeper } from './keeper-callbacks.js';
import { holderOf, leftOlder, moveAtIdle, ownHolder, type Holder } from './keeper-move.js';
import { KEYS_PROTOCOL, PROTOCOL } from './keeper-place.js';
import type { KeeperPeer } from './keeper-peer.js';
import { saying } from './room-terminal.js';

const metadata = z.object({ size: keeperSize, live: z.boolean(), news: z.array(keeperNews), /** Absent from a holder that starts every session in its sandbox. */ open: z.boolean().default(false), /** Its CLI asks the user about trust. */ asks: z.boolean().default(false) });

/** Keys as a holder of `protocol` takes them: bytes as base64 from 5 on, text before it, which is what it always took. */
const keysFor = (protocol: number, bytes: Uint8Array): readonly [string, string] => (protocol >= KEYS_PROTOCOL ? ['keys', Buffer.from(bytes).toString('base64')] : ['type', Buffer.from(bytes).toString('utf8')]);

/** How long a holder may take to open it, where its CLI's start takes longer than usual. */
const openMostMs = async ({ room }: WorkerAdapter, { cwd }: Pick<SpawnOptions, 'cwd'>, open: RoomSpawn['open']): Promise<number | undefined> => {
  const slow = open === undefined ? null : await room?.slowStart?.({ cwd, env: open.environment?.variables() ?? process.env }) ?? null;
  return slow === null ? undefined : PTY.openInstallMs;
};

export const residentWorker = (a: WorkerAdapter, o: SpawnOptions, at: { readonly room: RoomSpawn; readonly jail: JailSpec; readonly own: RoomDoor['own'] | undefined }): Worker => {
  let live = true;
  let attached = false;
  let peer: KeeperPeer | null = null;
  let watch: ReturnType<typeof moveAtIdle> | null = null;
  const heard: RoomSpawn['told'] = (news) => {
    if (news.kind === 'exit') live = false;
    watch?.heard(news);
    return at.room.told(news);
  };
  /** **An end said before the open is answered is the old program's** (the owner, 2026-12-02: an agent read "failed to
   *  resume: exit 143" on the phone each time Briefy came back to it): the holder closes a live program whose boundary or
   *  login changed (`keeper-host.ts previousRoom`), and that end — its SIGTERM, 143 — reached the room as its own
   *  death. The room's own end comes after its open is answered, or in the answer's news. */
  let answered = false;
  /** Ends said before the open is answered, kept until its answer says whose they were: the old program's where the open
   *  was refused for a changed boundary, this room's own otherwise — a program that never started says its end before
   *  the answer that opened it, and in one read with it (the review of this fix). */
  const kept: { ends: RoomNews[] } = { ends: [] };
  /** An end known to be this program's: text it was started with, and never took up, may not have been read. */
  const ofThis = (news: RoomNews): RoomNews => (news.kind === 'exit' ? { ...news, fate: 'unread' } : news);
  /** Its program is said to be starting, and can be looked at while its open waits for an answer. */
  const shown = Promise.withResolvers<undefined>();
  let shows = false;
  const fromHolder: RoomSpawn['told'] = (news) => {
    if (news.kind === 'setup' && !answered) { shows = true; shown.resolve(undefined); }
    if (news.kind !== 'exit') return heard(news);
    if (answered) return heard(ofThis(news));
    kept.ends.push(news);
    return undefined;
  };
  /** The task goes on in the sandbox: this program takes nothing more. */
  const left = (): boolean => at.room.leaves?.aborted === true;
  const callbacks = registerKeeper(o, { ...at.room, told: fromHolder }, () => opened.then(() => open));
  let size: Size = { cols: PTY.cols, rows: PTY.rows };
  /** A size asked for before the holder answered — a switch's carry (`rooms.ts relaunch`), a client's first — kept and
   *  sent once it has. Refused, the new program stayed at the default 78×40 under a smaller pane (task 187, 2026-10-14). */
  const early: { size: Size | null; typed: boolean } = { size: null, typed: false };
  let open = false;
  /** The holder an open was asked of, which shows the program before it answers. */
  let asking: KeeperPeer | null = null;
  const asked = Promise.withResolvers<undefined>();
  /** Keys typed before the answer may not answer a question of the CLI's that the user had not seen. */
  let asks = false, unsent = false;
  /** Whether a holder was asked to start it: what became of that is then not known without its answer. */
  let sent = false;
  /** The end of a start that no program answered. Where the holder says that it started none, the text went to none, but for one
   *  shown before the answer: that program may have had it. */
  const unstarted = (said: string, waits: { readonly waits?: true } = {}): void => { live = false; void heard({ kind: 'exit', code: null, said, fate: sent && (shows || !said.startsWith(NOT_STARTED)) ? 'unread' : 'lost', ...waits }); };
  /** Opened on `h` — and, where it closed the old program for a changed boundary and said to open it again, opened again
   *  at once on the current one, on its session: said "failed to resume", the room waited closed for words of yours. */
  const openOn = async (h: Holder): Promise<Result<unknown, string>> => {
    sent = false;
    const connected = await h.link;
    if (!connected.ok) return connected;
    const ask = async (): Promise<Result<unknown, string>> => {
      // Asked again, it has not been sent again yet.
      sent = false;
      const own = await tryCatch(async () => (at.room.open === undefined ? undefined : at.own?.(o.cwd, at.room.open.environment?.variables() ?? process.env)));
      if (!own.ok) return err(`your own CLI’s setup could not be read: ${own.error.message}`);
      const store = await storeAt(o.cwd), mostMs = await openMostMs(a, o, at.room.open);
      sent = true; asking = connected.value; asked.resolve(undefined);
      return connected.value.call('open', keeperPacket(o, { ...at.room, ...(own.value === undefined ? {} : { own: own.value }) }, { adapter: a.capability.id, jail: at.jail, protocol: h.protocol, store }), undefined, mostMs);
    };
    const first = await ask();
    if (first.ok || !first.error.startsWith(BOUNDARY_CHANGED)) return first;
    // The ends heard so far are the closed program's. An older holder is left for this daemon's own, as before (`where`).
    kept.ends.length = 0;
    return h.protocol === PROTOCOL ? ask() : first;
  };
  // Where the room runs (scale step 3): an older holder still holding it takes it up again, to move at its idle; one that
  // will not — its boundary changed, so it closed the old program — leaves it to this daemon's own holder.
  const where = (async (): Promise<{ readonly holder: Holder; readonly answer: Result<unknown, string> }> => {
    const found = await holderOf(o.workerId);
    const answer = await openOn(found);
    if (answer.ok || found.protocol === PROTOCOL) return { holder: found, answer };
    await leftOlder(found, o.workerId);
    const own = ownHolder();
    return { holder: own, answer: await openOn(own) };
  })();
  void where.then((w) => { if (!w.answer.ok && (!sent || w.answer.error.startsWith(NOT_STARTED))) at.room.open?.unsent?.(); });
  const link = where.then((w) => w.holder.link);
  const refused = (error: string): void => {
    if (error.startsWith(NEEDS_LOGIN)) unstarted(`${error}${early.typed ? ' · what you typed here was not sent either' : ''}`, { waits: true });
    else unstarted(error);
  };
  const opened = (async (): Promise<Result<string, string>> => {
    const { holder, answer } = await where;
    answered = true;
    // An end still kept is this program's own — it never started, or died as it was answered: said once it is attached.
    const own = kept.ends.splice(0);
    callbacks.on(holder.protocol);
    const connected = await holder.link;
    if (!connected.ok) { unstarted(connected.error); return connected; }
    peer = connected.value;
    if (!answer.ok) { refused(answer.error); return answer; }
    watch = moveAtIdle(holder, at.room.told);
    const read = metadata.parse(answer.value);
    live = read.live; size = read.size; open = read.open; asks = read.asks; attached = true;
    at.room.open?.runs?.(open);
    if (open) tellKnown(connected.value, () => live);
    // Said once: the holder's own account of the room carries its end too, where it had one by then.
    const ended = read.news.some((news) => news.kind === 'exit');
    // Where the program answered for is live, a kept end may be the one before it.
    for (const news of [...read.news, ...(ended ? [] : own.slice(0, 1))]) void heard(read.live ? news : ofThis(news));
    o.bus.emit({ type: 'worker.screen', workerId: o.workerId, seq: 0 });
    return ok('attached');
  })();
  at.room.open?.answered?.(opened);
  const call = async (method: string, value: unknown = null): Promise<Result<unknown, string>> => {
    const ready = await opened;
    if (!ready.ok) return ready;
    const connected = await link;
    return connected.ok ? connected.value.call(method, { workerId: o.workerId, value }) : connected;
  };
  const tell = (method: string, value: unknown): void => {
    void call(method, value).then((result) => {
      if (!result.ok) live = false;
    });
  };
  // Open, the size owed to it goes out — unless the program started at it.
  void opened.then(() => {
    const owed = early.size;
    early.size = null;
    if (owed !== null && attached && (owed.cols !== size.cols || owed.rows !== size.rows)) { size = owed; tell('resize', owed); }
  });
  /** A look at the program, before its open is answered too. */
  const look = async (method: string, value: unknown): Promise<Result<unknown, string>> => {
    await Promise.race([opened, shown.promise]);
    const early = answered ? undefined : await asking?.call(method, { workerId: o.workerId, value });
    return early?.ok === true ? early : call(method, value);
  };
  const keyed = async (bytes: Uint8Array, { early }: { readonly early: boolean }): Promise<void> => {
    const [{ holder }] = await Promise.all([where, opened]);
    if (left()) return;
    if (!early || !asks) { tell(...keysFor(holder.protocol, bytes)); return; }
    if (!unsent) tell('unsent', null);
    unsent = true;
  };
  const read = async <T>(method: string, shape: z.ZodType<T>, value: unknown = null): Promise<Result<T, string>> => {
    const answer = await look(method, value);
    const parsed = answer.ok ? shape.safeParse(answer.value) : null;
    return parsed?.success === true ? ok(parsed.data) : err(answer.ok ? 'the holder sent an unreadable screen' : answer.error);
  };
  return {
    id: o.workerId, capability: a.capability, open: () => open,
    send: () => saying('an agent is driven by the developer at its own terminal; nothing is sent into it'),
    interrupt: () => Promise.resolve(),
    close: async () => {
      // Ends the wait for a program that is still to be heard.
      await Promise.race([opened, asked.promise]);
      if (!answered) await asking?.call('close', { workerId: o.workerId });
      await opened;
      const connected = await link;
      if (!connected.ok) throw new Error(connected.error);
      const answer = await connected.value.call('close', { workerId: o.workerId });
      if (!answer.ok && answer.error !== 'this room is not held') throw new Error(answer.error);
      live = false; watch?.stop(); callbacks.unregister();
      await leftOlder((await where).holder, o.workerId);
    },
    // The daemon goes; the holder keeps the room. Nothing is told the holder: it hears its owner leave when the link ends.
    release: async () => { await opened; live = false; watch?.stop(); callbacks.unregister(); },
    draft: async (value) => {
      await opened;
      if (!live || left()) return false;
      watch?.typed();
      const answer = await call('draft', value);
      return answer.ok && answer.value === true;
    },
    screen: {
      get size() { return early.size ?? size; }, live: () => live && (peer?.live() ?? true),
      frame: (since) => read('frame', frameResult, since), view: () => read('view', screenResult),
      type: (bytes) => { if (live && !left()) { watch?.typed(); early.typed ||= !isReport(bytes); void keyed(bytes, { early: !attached }); } },
      resize: (next) => { if (!live) return false; if (!attached) { early.size = next; if (shows && !answered) void asking?.call('resize', { workerId: o.workerId, value: next }); return true; } early.size = null; size = next; tell('resize', next); return true; },
    },
  };
};

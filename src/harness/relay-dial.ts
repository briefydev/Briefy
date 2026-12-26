// The daemon dials out (M14.1): it never listens for a phone. It holds one WebSocket to its relay (hosted relay,
// 2026-10-01: a relay that hibernates between messages costs nothing for a Mac that sits idle); events go up in
// small batches, calls come down, answers go back — every one sealed (`core/seal.ts`), so the relay carries what it
// cannot read. A relay that is down costs nothing but a log line every so often — the daemon keeps working, and the
// phone sees "away" until the socket is back.
//
// Events go up only while a phone watches (relay cost, 2026-10-04): every batch woke a hosted relay's object, and a
// Mac whose agents worked all day kept it awake, and billed, all day for a phone in a pocket. The relay says `watch
// on` while a stream is open (`relay-core.ts`); the daemon keeps its last RELAY.keptEvents events meanwhile, each with
// the seq it was given when it happened, and sends them first when a watch begins — so a phone that opens late still
// reads the recent conversation, and a relay that holds some of them already drops those by seq.
import { z } from 'zod';
import type { Once } from './once.js';
import { LIVE_EVENTS } from '../core/events.js';
import type { EventBus, Stamped } from '../core/events.js';
import { CUT_ALREADY, RAN_ALREADY, RELAY, RELAY_METHODS, RUNNING_ALREADY, UNKNOWN_ALREADY, RELAY_NEVER, RELAY_WIRE, RELAY_LIVE_WIRE, WIRE_HEADER, daemonDown, relayCall, relayPath, tokenHash, type DaemonUp, type RelayAnswer, type RelayCall, type SealedAnswer, type SealedCall } from '../core/relay.js';
import { attempt, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { seal, sealContext, unseal } from '../core/seal.js';
import { took } from '../ui/paint/units.js';
import { neverBegan } from './front-lane.js';
import { phoneLine, phoneWords } from '../core/phone-words.js';
import { relayReached } from './relay-reach.js';

export type DialInput = {
  readonly url: string;
  readonly id: string;
  readonly token: string;
  /** The phone key this daemon vouches for: the relay keeps its hash, and lets in the phone that holds it. */
  readonly phoneToken: string;
  /** The key only this daemon and its phones hold (`core/seal.ts`). */
  readonly sealKey: string;
  readonly bus: EventBus;
  /** The daemon's own router: a phone's call runs exactly as a terminal's would, on the repo it names. */
  readonly route: (method: string, params: unknown) => ((params: unknown, cut?: AbortSignal) => Promise<Result<unknown, string>>) | null;
  readonly log: (line: string) => void;
  /** The clock a watch's lease is read on, and seqs begin from. */
  readonly now?: () => number;
  /** The daemon's memory of commands by id (scale step 6c, `once.ts`): a phone's call sent again runs once. */
  readonly once: Once;
  /** Each `watch` word: until when it holds, 0 for none (`relay-activity.ts`). */
  readonly onWatch?: (until: number) => void;
};

export type Dial = {
  readonly stop: () => void;
  /** Stopped for a phone that is cut off: its running turn stops, its waiting lines are not run. Resolves once its calls ended, or after `CUT_WAIT_MS`. */
  readonly cut: () => Promise<void>;
  readonly connects: () => number;
  /** A phone watches (its lease holds) or a call of its runs: a client through the relay, which an idle daemon waits for (`idle.ts`). */
  readonly phone: () => boolean;
};

const CUT_WAIT_MS = 3_000;
/** One log line of a kind per outage, not one per retry. */
const QUIET_AFTER = 1;
const OPEN = 1;
/** What the dial says goes wrong: the socket closing, events it could not send, answers it could not. Each kind has the
 *  outage's one line to itself, so a close never takes the line a lost answer is said on. */
type Trouble = 'close' | 'events' | 'answers';

/** Why a socket closed, as its line says it: the close code, the reason given with it and how long it was up, null for one
 *  that never opened (2026-11-24: the line said only that it closed, so no close in a day's log could be explained). The
 *  reason is the far end's own words: quoted on one line, and never with this daemon's id or a key of its pairing. */
const closeSaid = (i: Pick<DialInput, 'id' | 'token' | 'phoneToken' | 'sealKey'>, e: { readonly code: number; readonly reason: string }, upMs: number | null): string => {
  const reason = [i.token, i.phoneToken, i.sealKey, i.id].filter((key) => key !== '').reduce((words, key) => words.replaceAll(key, '…'), e.reason);
  return `code ${String(e.code)} · ${reason === '' ? 'no reason given' : JSON.stringify(reason)} · ${upMs === null ? 'never opened' : `up ${took(upMs)}`}`;
};

/** The conversation's own turn at work, as its status row says it (the owner, 2026-12-02: a phone showed a still
 *  "Thinking" for a whole turn): what it is doing, its thinking, the call it is writing. Each key its newest only. */
const turnKey = (e: Stamped): string | null => {
  if (e.type === 'turn.doing' || e.type === 'turn.thinking') return JSON.stringify([e.repo, e.turnId, e.type]);
  return e.type === 'turn.calling' ? JSON.stringify([e.repo, e.turnId, e.type, e.callId]) : null;
};

/** Only these temporary facts of a worker or a turn belong on a phone; screen images and other local-only events stay local. */
const liveKey = (e: Stamped, o: { readonly available: boolean }): string | null => {
  if (!o.available) return null;
  if (e.type.startsWith('turn.')) return turnKey(e);
  if (e.type === 'worker.delta' || e.type === 'worker.thinking') return JSON.stringify([e.repo, e.taskId, e.workerId, e.type]);
  if (e.type === 'worker.calling') return JSON.stringify([e.repo, e.taskId, e.workerId, e.type, e.callId]);
  if (e.type === 'worker.progress') return JSON.stringify([e.repo, e.taskId, e.workerId, e.type, e.id]);
  return null;
};

/** What the daemon answers one call — the second half of the refusal: a relay that lied about what a phone may
 *  do still does not get it done here (E7r).
 *  `began`: some of it may have run, so it is never run again — false only for a refusal known to have done nothing. */
export const runOf = async (i: Omit<DialInput, 'once'>, c: Omit<RelayCall, 'at'>, cut?: AbortSignal): Promise<{ readonly answer: RelayAnswer; readonly began: boolean }> => {
  const refused = (error: string): { readonly answer: RelayAnswer; readonly began: boolean } => ({ answer: { id: c.id, error }, began: false });
  if (RELAY_NEVER.has(c.method) || !RELAY_METHODS.has(c.method)) return refused(`${c.method} is not something a phone may do`);
  // A phone's turn, and its answer to a card, is marked here, whatever it says of itself: the front runs it no `!`
  // line and no command RELAY_COMMANDS leaves out (security pass 2026-09-25) — a method name was all this read, and `turn.run` is one.
  const params = (c.method === 'turn.run' || c.method === 'question.answer') && isObject(c.params) ? { ...c.params, door: 'remote' } : c.params;
  const handler = i.route(c.method, params);
  if (handler === null) return refused(`unknown method: ${c.method}`);
  const r = await handler(params, cut).catch((cause: unknown) => ({ ok: false as const, error: cause instanceof Error ? cause.message : 'failed' }));
  // In a phone's words: the desk's keys are the terminal's (`phone-words.ts`). A whole card is as it stands: its text is what is signed.
  return r.ok ? { answer: { id: c.id, result: c.method === 'card.whole' ? r.value : phoneWords(r.value) }, began: true } : { answer: { id: c.id, error: phoneLine(r.error) }, began: !neverBegan(r.error) };
};

/** The call inside a box, or null for one this daemon did not seal for: another key, another daemon, or a box
 *  whose outside id is not its own. */
const openCall = async (i: DialInput, c: SealedCall): Promise<RelayCall | null> => {
  const opened = await unseal(i.sealKey, sealContext.call(i.id), c.box);
  const call = opened.ok ? relayCall.safeParse(opened.value) : null;
  return call?.success === true && call.data.id === c.id ? call.data : null;
};

/** Whether a call is new (now taken), running, ran already, cut by a restart, unknown, or too old: its id in the daemon's memory of
 *  commands (`once.ts`), kept in the store across a restart. A call too old to run that the memory never took is left
 *  out of it; one it knows is answered as it stands, however old its box. */
const fresh = (ran: Once, call: RelayCall, now: number): ReturnType<Once['begin']> | { readonly state: 'old' } => {
  const seen = ran.begin(call.id);
  if (seen.state !== 'new' || Math.abs(now - call.at) <= RELAY.callMs) return seen;
  ran.forget(call.id);
  return { state: 'old' };
};

const AGAIN = { running: RUNNING_ALREADY, ran: RAN_ALREADY, cut: CUT_ALREADY, unknown: UNKNOWN_ALREADY, old: 'an old call, not run again' } as const;

const failedWords = z.object({ error: z.string() });
/** What a call sent again is told: the words it ended on where it ended in an error, kept with its id; else how it stands. */
const againSaid = (seen: Exclude<ReturnType<typeof fresh>, { readonly state: 'new' }>): string => {
  const kept = seen.state === 'ran' && seen.answer !== null ? attempt(() => failedWords.safeParse(JSON.parse(seen.answer ?? 'null'))) : null;
  return kept?.ok === true && kept.value.success ? kept.value.data.error : AGAIN[seen.state];
};

/** A sealed call opened, checked, answered and sealed back. One that does not open, is older than RELAY.callMs, or
 *  whose id ran already is not run: a relay that keeps a box and sends it again gets nothing done twice, and a phone
 *  that sends a kept line again under its first id hears that it landed (`RAN_ALREADY`). */
export const answerSealed = async (i: DialInput & { readonly cut?: AbortSignal }, ran: Once, c: SealedCall, now = Date.now()): Promise<SealedAnswer> => {
  const call = await openCall(i, c);
  if (call === null) return { id: c.id, error: 'a call that did not open here: pair the phone again' };
  const seen = fresh(ran, call, now);
  let answer: RelayAnswer;
  if (seen.state === 'new') {
    const run = await runOf(i, call, i.cut);
    answer = run.answer;
    // A turn that ran its tools and then ended in an error — Esc at the Mac, a vendor's limit — is not a refusal: forgotten,
    // the phone's own resend ran the whole line twice (2026-11-24). Its words are kept, and a resend hears them.
    if (run.began) ran.end(call.id, answer.error === undefined ? null : { error: answer.error });
    else ran.forget(call.id);
  } else {
    answer = { id: c.id, error: againSaid(seen) };
  }
  return { id: c.id, box: await seal(i.sealKey, sealContext.answer(i.id), answer) };
};

export const startRelayDial = (i: DialInput): Dial => {
  let live = true;
  /** This outage's troubles, counted by kind; a socket that opens ends it. */
  const troubles = new Map<Trouble, number>();
  let connects = 0;
  let up = false, phone = false;
  let socket: WebSocket | null = null;
  // An event's seq is fixed as it happens, counted on from the clock at the dial's start: seqs keep rising across a
  // restart, so a relay that kept an earlier run's events never reads a new one as one it has.
  const clock = i.now ?? Date.now;
  let seq = clock();
  const ran = i.once;
  /** The calls this dial is running now: a client through the relay an idle daemon waits for (`idle.ts`). */
  const running = new Map<string, Promise<unknown>>(), cutting = new AbortController();
  /** The wire the relay said in its hello (step 6a), logged as it changes. A relay that says none is from before the
   *  wire and closes the socket on any message kind it does not know: a later part that sends a new kind up keeps
   *  this per socket and sends it only past what the relay names. */
  let toldWire = 0;
  const greeted = (wire: number): void => {
    if (wire !== toldWire) i.log(`relay: it speaks wire ${String(wire)}; this daemon ${String(RELAY_WIRE)}`);
    toldWire = wire;
  };
  const reach = (state: 'up' | 'down'): void => {
    const now = { up: state === 'up', phone: state === 'up' && watched() };
    if (now.up === up && now.phone === phone) return;
    ({ up, phone } = now);
    relayReached(now);
    i.bus.emit({ type: 'relay.changed', ...now });
  };
  /** The last events, unsent until a phone watches; `sent` is the newest seq gone up in this watch. */
  const kept: { readonly seq: number; readonly e: Stamped }[] = [];
  const pendingLive = new Map<string, { readonly seq: number; readonly e: Stamped; readonly live: true }>();
  let generation = 0;
  let sent = 0;
  /** Until when the last `watch on` holds: 0 when there is none, or an `off` came after it. */
  let watchedUntil = 0;
  let flushing: ReturnType<typeof setTimeout> | null = null, lease: NodeJS.Timeout | undefined;
  /** One send after another: a replay sealed slowly must not land after the live batch behind it. */
  let sending: Promise<void> = Promise.resolve();
  const watched = (): boolean => clock() < watchedUntil;
  /** Read as a call: the compiler takes `live` for still true after an await, and `stop` may have run meanwhile. */
  const stopped = (): boolean => !live;

  /** Whether a phone watches, said now — and, for one that goes without a word, once its lease is over. */
  const sayPhone = ({ on }: { readonly on: boolean }): void => {
    clearTimeout(lease);
    if (up) reach('up');
    if (on) lease = setTimeout(() => { if (up) reach('up'); }, RELAY.watchLeaseMs + RELAY.batchMs).unref();
  };

  const note = (kind: Trouble, line: string): void => {
    const times = (troubles.get(kind) ?? 0) + 1;
    troubles.set(kind, times);
    if (times <= QUIET_AFTER) i.log(`relay: ${line}`);
  };

  const send = (message: DaemonUp): boolean => {
    if (socket?.readyState !== OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  };

  /** What this watch has not sent yet, up — a replay sends its message even empty: the relay's snapshot waits on it. */
  const flush = (o: { readonly replay?: boolean } = {}): void => {
    flushing = null;
    if (!watched()) return;
    const batch = [...kept.filter((k) => k.seq > sent).map((k) => ({ ...k, live: false })), ...pendingLive.values()].sort((a, b) => a.seq - b.seq);
    pendingLive.clear();
    if (batch.length === 0 && o.replay !== true) return;
    sent = kept.at(-1)?.seq ?? sent;
    const sendingGeneration = generation;
    sending = sending.then(async () => {
      // In a phone's words, as its answers are: the desk's keys are the terminal's (`phone-words.ts`).
      const events = await Promise.all(batch.map(async (k) => ({ seq: k.seq, box: await seal(i.sealKey, sealContext.event(i.id), phoneWords(k.e)), ...(k.live ? { live: true as const } : {}) })));
      if (stopped() || !watched() || generation !== sendingGeneration) return;
      if (!send({ t: 'events', events })) note('events', 'events not delivered: the relay is not connected');
    }).catch(() => {
      note('events', 'events not sealed');
    });
  };

  /** A `watch on` or `off` from the relay. A watch that begins — none held, or its lease ran out — sends what is kept. */
  const watch = ({ on }: { readonly on: boolean }): void => {
    const was = watched();
    if (!on || !was) {
      generation += 1;
      pendingLive.clear();
    }
    watchedUntil = on ? clock() + RELAY.watchLeaseMs : 0;
    sayPhone({ on });
    i.onWatch?.(watchedUntil);
    if (!on && flushing !== null) {
      clearTimeout(flushing);
      flushing = null;
    }
    if (!on || was) return;
    sent = 0;
    flush({ replay: true });
  };

  let saidUp = false;
  /** Whether a phone reads it. That a phone came or went is none of its news: kept, it would push a line of the conversation out. */
  const reads = (e: Stamped, key: string | null): boolean => {
    if (e.type !== 'relay.changed') return key !== null || !LIVE_EVENTS.has(e.type);
    const news = e.up !== saidUp;
    saidUp = e.up;
    return news;
  };

  const off = i.bus.subscribe((e) => {
    const key = liveKey(e, { available: watched() && toldWire >= RELAY_LIVE_WIRE });
    if (!reads(e, key)) return;
    // Kept whether or not a phone watches: what happened before it opened is what it reads first.
    seq += 1;
    if (key !== null) {
      pendingLive.delete(key);
      pendingLive.set(key, { seq, e, live: true });
      // Each key holds only its newest value; bound the number of concurrent workers/tools as well.
      if (pendingLive.size > RELAY.keptEvents) pendingLive.delete(pendingLive.keys().next().value ?? key);
    } else {
      kept.push({ seq, e });
      if (kept.length > RELAY.keptEvents) kept.shift();
    }
    if (watched())
      flushing ??= setTimeout(() => {
        flush();
      }, RELAY.batchMs);
  });

  /** One call, answered on its own. A call still in hand — a turn speaking, a merge waiting on its card — must not
   *  hold the next one, which may be the very answer that card is waiting for. */
  const answer = async (c: SealedCall): Promise<void> => {
    const answering = answerSealed({ ...i, cut: cutting.signal }, ran, c);
    running.set(c.id, answering);
    const sealed = await answering.finally(() => { running.delete(c.id); });
    if (!send({ t: 'answers', answers: [sealed] })) note('answers', 'answers not delivered');
  };

  const connect = async (): Promise<void> => {
    if (!live) return;
    toldWire = 0;
    connects += 1;
    const url = `${i.url.replace(/^http/u, 'ws')}${relayPath.socket(i.id)}`;
    const headers = { authorization: `Bearer ${i.token}`, 'x-briefy-phone': await tokenHash(i.phoneToken), [WIRE_HEADER]: String(RELAY_WIRE) };
    // Stopped while the key was hashed: a socket opened now would outlive its dial and say `up` after the stop.
    if (stopped()) return;
    const made = attempt(() => new WebSocket(url, { headers }));
    if (!made.ok) {
      // An address kept by hand, or by an older Briefy: thrown here it was nobody's, and the daemon ended (`relay-keys.ts`).
      i.log(`relay: no socket can be opened on ${i.url}; it stays down until \`briefy pair\` writes another`);
      return;
    }
    const ws = made.value;
    socket = ws;
    let openedAt: number | null = null;
    const ping = setInterval(() => {
      if (ws.readyState === OPEN) ws.send('ping');
    }, RELAY.pingMs);
    ws.addEventListener('open', () => {
      openedAt = clock();
      troubles.clear();
      if (live) reach('up');
    });
    ws.addEventListener('message', (m) => {
      if (!live) return;
      const data: unknown = m.data;
      const read = typeof data === 'string' ? attempt((): unknown => JSON.parse(data)) : null;
      const down = read?.ok === true ? daemonDown.safeParse(read.value) : null;
      if (down?.success !== true) return;
      if (down.data.t === 'watch') watch(down.data);
      else if (down.data.t === 'hello') greeted(down.data.wire);
      else for (const c of down.data.calls) void answer(c);
    });
    ws.addEventListener('close', (e) => {
      clearInterval(ping);
      // A watch is the socket's: the next one begins with the relay's word, and its replay.
      if (socket === ws) {
        socket = null;
        watch({ on: false });
      }
      // A stopped dial said `down` in `stop`. Its socket closes after that, once the daemon's stop may have closed the
      // store, and a word on the bus then threw (`database is not open`): all five crash exits on 10-20 and 10-21.
      if (!live) return;
      reach('down');
      note('close', `the socket closed; dialing again (${closeSaid(i, e, openedAt === null ? null : clock() - openedAt)})`);
      setTimeout(() => void connect(), RELAY.retryMs);
    });
  };
  void connect();

  const stop = (): void => {
    live = false;
    off();
    if (flushing !== null) clearTimeout(flushing);
    clearTimeout(lease);
    socket?.close();
    // Said now, while the daemon's stop still holds the store open (`daemon.ts` stops the dial first).
    reach('down');
  };
  return {
    stop,
    cut: async () => {
      stop();
      cutting.abort();
      await Promise.race([Promise.allSettled(running.values()), new Promise((done) => { setTimeout(done, CUT_WAIT_MS).unref(); })]);
    },
    connects: () => connects,
    phone: () => watched() || running.size > 0,
  };
};

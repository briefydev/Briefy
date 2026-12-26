// The room holder and the daemon speak over an owner-only socket. Losing a peer rejects its asks,
// never its terminals: the next daemon connects to the same holder and takes those terminals back.
import type { Socket } from 'node:net';
import { z } from 'zod';
import { attempt, err, tryCatch, type Result } from '../core/result.js';
import { onAbort } from '../core/abort.js';
import { PTY } from '../core/budgets.js';
import { LATE, ON_CARD } from './session-calls.js';

const ANSWER_MS = 30_000;
/** Asks that wait on you, not on the other end's work: a room's permission card (`room-permit.ts`), its push or a call that waits for a card (`session-calls.ts`) is up until you
 *  answer it, its hook gives up, or the link goes — a 30 s clock took it off the phone before anyone could (review of
 *  the owner's 2026-12-02 change). */
const YOURS: ReadonlySet<string> = new Set(['permission', 'push', ON_CARD]);
// Existing news envelopes are accepted by frozen holders; an older peer ignores this unknown method.
const CANCEL = '$cancel';
/** An open is answered once its program has started, and for some CLIs once its hook was heard. */
const OPEN = 'open';
const CANCELLED = 'the room holder call was cancelled';
const cancellation = z.object({ id: z.number().int().nonnegative() });
// A full coloured screen plus 400 scrollback rows can exceed 4 MiB at ordinary pane sizes.
const MAX_WIRE = 67_108_864;
const message = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ask'), id: z.number(), method: z.string(), value: z.unknown() }),
  z.object({ kind: z.literal('answer'), id: z.number(), answer: z.union([z.object({ ok: z.literal(true), value: z.unknown() }), z.object({ ok: z.literal(false), error: z.string() })]) }),
  z.object({ kind: z.literal('news'), method: z.string(), value: z.unknown() }),
]);
type Message = z.infer<typeof message>;
type Answer = Result<unknown, string>;
type Handler = (method: string, value: unknown, signal?: AbortSignal) => Promise<Answer>;
/** What one end asks the other and what it only says. */
type Link = {
  /** `mostMs`: how long the answer may take, where that is not the usual time. */
  readonly call: (method: string, value?: unknown, signal?: AbortSignal, mostMs?: number) => Promise<Answer>;
  readonly tell: (method: string, value: unknown) => void;
};
export type KeeperPeer = Link & {
  readonly close: () => void;
  readonly finish: () => void;
  readonly live: () => boolean;
};

/** Whatever carries the messages: a socket's lines, a child's channel. `close` drops it, `finish` lets it drain. */
type Channel = { readonly send: (m: object) => void; readonly close: () => void; readonly finish: () => void };
/** What a peer is told and how long its asks wait: `answerMs` null waits until the peer is lost. */
type PeerOptions = { readonly answerMs: number | null; readonly lost: string; readonly closed: string; readonly late: string };

/** A peer over any channel: `receive` is each message the channel delivers, `lost` is the channel gone — every ask still
 *  waiting is answered with `why`, and `gone` runs once. A message that is not one of ours drops the channel. */
const peerOver = (channel: Channel, handle: Handler, gone: () => void, o: PeerOptions): { readonly peer: KeeperPeer; readonly receive: (value: unknown) => void; readonly lost: (why?: string) => void } => {
  let next = 0;
  let closed = false;
  const pending = new Map<number, (answer: Answer) => void>();
  const incoming = new Map<number, AbortController>();
  const send = (value: Message): void => {
    if (!closed) channel.send(value);
  };
  const cancelIncoming = (value: unknown): void => {
    const parsed = cancellation.safeParse(value);
    if (!parsed.success) return;
    incoming.get(parsed.data.id)?.abort();
    incoming.delete(parsed.data.id);
  };
  const respond = async (m: Extract<Message, { kind: 'ask' }>): Promise<void> => {
    const stop = new AbortController();
    incoming.set(m.id, stop);
    const result = await tryCatch(() => handle(m.method, m.value, stop.signal));
    if (incoming.get(m.id) === stop) incoming.delete(m.id);
    if (!stop.signal.aborted) send({ kind: 'answer', id: m.id, answer: result.ok ? result.value : err(result.error.message) });
  };
  const receive = async (value: unknown): Promise<void> => {
    if (closed) return;
    const read = message.safeParse(value);
    if (!read.success) { channel.close(); return; }
    const m = read.data;
    if (m.kind === 'answer') {
      pending.get(m.id)?.(m.answer);
      return;
    }
    if (m.kind === 'ask') { await respond(m); return; }
    if (m.method === CANCEL) { cancelIncoming(m.value); return; }
    await tryCatch(() => handle(m.method, m.value));
  };
  const lost = (why = o.lost): void => {
    if (closed) return;
    closed = true;
    for (const answer of pending.values()) answer(err(why));
    pending.clear();
    for (const stop of incoming.values()) stop.abort();
    incoming.clear();
    gone();
  };
  const wait = (id: number, resolve: (answer: Answer) => void, o: { readonly answerMs: number | null; readonly late: string; readonly signal: AbortSignal | undefined }): void => {
    let detach = (): void => undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const finish = (answer: Answer): void => {
      if (!pending.delete(id)) return;
      if (deadline !== undefined) clearTimeout(deadline);
      detach();
      resolve(answer);
    };
    const cancel = (why: string): void => {
      if (!pending.has(id)) return;
      send({ kind: 'news', method: CANCEL, value: { id } });
      finish(err(why));
    };
    pending.set(id, finish);
    if (o.answerMs !== null) deadline = setTimeout(() => { cancel(o.late); }, o.answerMs);
    detach = onAbort(o.signal, () => { cancel(CANCELLED); });
    if (!pending.has(id)) detach();
  };
  const peer: KeeperPeer = {
    call: (method, value = null, signal, mostMs) => {
      if (closed) return Promise.resolve(err(o.closed));
      if (signal?.aborted === true) return Promise.resolve(err(CANCELLED));
      return new Promise((resolve) => {
        const id = next++;
        wait(id, resolve, { answerMs: YOURS.has(method) || o.answerMs === null ? null : mostMs ?? (method === OPEN ? PTY.openMs : o.answerMs), late: o.late, signal });
        if (pending.has(id)) send({ kind: 'ask', id, method, value });
      });
    },
    tell: (method, value) => { send({ kind: 'news', method, value }); },
    live: () => !closed,
    close: () => { lost(); channel.close(); },
    finish: () => { channel.finish(); },
  };
  return { peer, receive: (value) => { void receive(value); }, lost };
};

const HOLDER: PeerOptions = { answerMs: ANSWER_MS, lost: 'the daemon or room holder disconnected', closed: 'the room holder is disconnected', late: LATE };

export const keeperPeer = (socket: Socket, handle: Handler, gone: () => void): KeeperPeer => {
  let buffer = '';
  const over = peerOver({
    send: (value) => { socket.write(`${JSON.stringify(value)}\n`); },
    close: () => { socket.destroy(); },
    finish: () => { socket.end(); },
  }, handle, gone, HOLDER);
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_WIRE) { socket.destroy(); return; }
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      const read = attempt((): unknown => JSON.parse(line));
      if (read.ok) over.receive(read.value);
      else socket.destroy();
      end = buffer.indexOf('\n');
    }
  });
  socket.on('error', () => socket.destroy());
  socket.on('close', () => { over.lost(); });
  return over.peer;
};

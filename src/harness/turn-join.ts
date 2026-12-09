// **A line outlives the socket it came on** (`briefy say`, 2026-10-17). A socket let go while its line answered — a
// daemon busy past `CLIENT.busyMs`, a socket error — lost the answer with it: the turn ran on and wrote to a socket
// nobody held, and the say said "disconnected", exit 69, of a daemon that was alive and had done what it was asked.
// So a line names itself (`ref`), the daemon keeps its answer under that name a while, and a socket that comes back
// asks for it with `turn.join` — never by sending the line again, so the line is run once.
// …and past the daemon too (front-door E1): each named line is kept in the store when it is taken and its answer when it
// has one (`memory/store-requests.ts`), so a retry after a restart hears the first answer rather than filing again.
import { z } from 'zod';
import { CLIENT } from '../core/budgets.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import { LINE_UNKNOWN } from '../core/rpc.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { RequestStore } from '../memory/store-requests.js';
import type { Caller } from './front-lane.js';

type Answer<T = unknown> = Promise<Result<T, string>>;
type Kept<T> = { readonly answer: Answer<T>; readonly input: string; joined: boolean };

export type KeptLines<T = unknown> = {
  /** A line run under its ref, its answer kept. Its caller is gone, for the lane, only while no socket has come
   *  back for it: a line still waiting when its socket went is run for the one that joins (`front-lane.ts line`). */
  readonly run: (line: { readonly ref: string; readonly input: string }, signal: Caller | undefined, turn: (caller: Caller) => Answer<T>) => Answer<T>;
  /** The line's own answer — waited on while it still runs — or why there is none. */
  readonly join: (ref: string) => Answer<T>;
  /** Whether this daemon took the line and holds it still: its answer not yet given, or given within `KEEP_MS`. */
  readonly holds: (ref: string) => boolean;
};

/** How long an answer is kept once given: a client whose socket went opens it again within a few `reconnectMs` and
 *  joins at once, mostly while the line still runs — a busy daemon's whole clock after it is plenty. */
const KEEP_MS = CLIENT.busyMs;

/** What a line under a name the daemon already ran other words under is refused with. */
export const REF_TAKEN = 'that request id was sent with another line';
/** What a line under a name a Briefy before this one took, and stopped before it answered, is refused with: what it
 *  did is on the board, and the line is never run a second time under the same name. */
export const REF_CUT = 'that request id was taken by a Briefy that stopped before it answered — the board shows what it did; send it again under a new id only if nothing was done';

/** **What a line a stopped Briefy took had set going** (front-door E1 "recover the same operation without repeating the
 *  filing"): its turn's answer never came, but the tasks it filed are on the board — said, by id, to a retry under its
 *  name and to `action.get`, so a script waits on the task it already has rather than filing it again. */
export const cutFiled = (ids: readonly string[]): string => `that line was taken by a Briefy that stopped before it answered; it had filed ${ids.map((id) => `#${id}`).join(', ')} — the board shows what became of ${ids.length === 1 ? 'it' : 'them'}`;

/** Where named lines outlive the daemon: this repo's rows of the store's (`memory/store-requests.ts`). */
type Durable = { readonly store: RequestStore; readonly repo: string };

/** An answer as the store keeps it: the `Result` the line's turn gave, as JSON — or, `cut`, the word a line still
 *  answering keeps of each task it set going (`cutFiled`), which its answer writes over. */
const keptAnswer = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), value: z.unknown(), cut: z.literal(true).optional() }), z.object({ ok: z.literal(false), error: z.string() })]);

const parsedAnswer = (json: string | null) => {
  const parsed = attempt((): unknown => JSON.parse(json ?? ''));
  return keptAnswer.safeParse(parsed.ok ? parsed.value : null);
};

/** Whether a kept answer is the line's own, not only that word: the line had answered when it was written. */
export const answeredYet = (json: string): boolean => {
  const answer = parsedAnswer(json);
  return !(answer.success && answer.data.ok && answer.data.cut === true);
};

/** A kept answer read back — the `Result` its line's turn gave — or a cut line's refusal, where none can be read. */
export const storedAnswer = (json: string | null): Result<unknown, string> => {
  const answer = parsedAnswer(json);
  if (!answer.success) return err(REF_CUT);
  return answer.data.ok ? ok(answer.data.value) : answer.data;
};

/** A named line as a Briefy before this one left it — its answer, or why there is none — or null, where none took it
 *  (an unreadable store refuses admission). */
type Decoder<T> = (value: unknown, options: { readonly cut: boolean }) => Result<T, string>;
const restore = <T>(json: string | null, decode: Decoder<T>): Result<T, string> => {
  const parsed = parsedAnswer(json);
  if (!parsed.success) return err(REF_CUT);
  return parsed.data.ok ? decode(parsed.data.value, { cut: parsed.data.cut === true }) : parsed.data;
};

const recalled = <T>(d: Durable, ref: string, input: string | null, decode: Decoder<T>): Result<T, string> | null => {
  const found = d.store.findRequest(d.repo, ref);
  if (!found.ok) return err(`request intake failed: ${found.error.message}`);
  if (found.value === null) return null;
  if (input !== null && found.value.input !== input) return err(`${REF_TAKEN}: ${ref}`);
  return restore(found.value.answer, decode);
};

/** The line's answer kept under its name once it comes: a store that cannot write keeps the line in memory
 *  alone, as before. */
const keep = <T>(d: Durable, ref: string, answer: Answer<T>, encode: (value: T) => unknown): void => {
  void answer.then((r) => { d.store.answerRequest(d.repo, ref, JSON.stringify(r.ok ? ok(encode(r.value)) : r)); });
};

/** Each task the line sets going, kept under its name as it goes: the answer, when it comes, is written over it. */
const keepFiled = (d: Durable, ref: string) => (ids: readonly string[]): void => {
  d.store.answerRequest(d.repo, ref, JSON.stringify({ ok: true, value: { text: cutFiled(ids), filed: [...ids] }, cut: true }));
};

/** A successful INSERT and readback commit before dispatch. A competing inserter owns the line instead. */
const admit = <T>(d: Durable, ref: string, input: string, decode: Decoder<T>): Result<T, string> | null => {
  const before = recalled(d, ref, input, decode);
  if (before !== null) return before;
  const taken = d.store.takeRequest(d.repo, ref, input);
  if (!taken.ok) return err(`request intake failed: ${taken.error.message}`);
  if (taken.value.inserted) return null;
  const row = taken.value.request;
  return row.input === input ? restore(row.answer, decode) : err(`${REF_TAKEN}: ${ref}`);
};

const requestRoot = (d: Durable | undefined, ref: string, input: string): Result<RequestIdentity | undefined, string> => {
  if (d === undefined) return ok(undefined);
  const root = d.store.findRequest(d.repo, ref);
  if (!root.ok || root.value?.input !== input) return err('request intake identity could not be read back');
  return ok({ repo: d.repo, ref, at: root.value.at });
};

/** Where a line is kept, read once as it comes in: the folder can grow into a repo while the line answers (`boot.ts`),
 *  and the line's row stays under the key it was taken by. */
const cameIn = (durable: Durable | undefined): Durable | undefined => (durable === undefined ? undefined : { store: durable.store, repo: durable.repo });

const linesOf = <T>(durable: Durable | undefined, decode: Decoder<T>, encode: (value: T) => unknown): KeptLines<T> => {
  const lines = new Map<string, Kept<T>>();
  const join = (ref: string): Answer<T> => {
    const kept = lines.get(ref);
    if (kept === undefined) return Promise.resolve((durable === undefined ? null : recalled(durable, ref, null, decode)) ?? err(LINE_UNKNOWN));
    kept.joined = true;
    return kept.answer;
  };
  return {
    // The same ref twice is the same line: answered once, however often it is asked for. A script's retry names its
    // line (`briefy say --request-id`), so a lost answer is asked for again and never files twice — and the same name
    // on other words is refused, never answered with the first line's (front-door E1).
    run: ({ ref, input }, signal, turn) => {
      const was = lines.get(ref);
      if (was?.input !== undefined && was.input !== input) return Promise.resolve(err(`${REF_TAKEN}: ${ref}`));
      if (was !== undefined) return join(ref);
      const d = cameIn(durable);
      const admitted = d === undefined ? null : admit(d, ref, input, decode);
      if (admitted !== null) return Promise.resolve(admitted);
      const root = requestRoot(d, ref, input);
      if (!root.ok) return Promise.resolve(root);
      const request = root.value;
      const caller: Caller = {
        ...(request === undefined ? {} : { request }),
        get aborted() {
          return signal?.aborted === true && lines.get(ref)?.joined !== true;
        },
        filed: (ids) => {
          if (d !== undefined) keepFiled(d, ref)(ids);
          signal?.filed?.(ids);
        },
      };
      const answer = turn(caller);
      lines.set(ref, { answer, input, joined: false });
      if (d !== undefined) keep(d, ref, answer, encode);
      void answer.finally(() => {
        setTimeout(() => lines.delete(ref), KEEP_MS).unref();
      });
      return answer;
    },
    join,
    holds: (ref) => lines.has(ref),
  };
};

export function keptLines(durable?: Durable): KeptLines;
export function keptLines<T>(durable: Durable, decode: Decoder<T>, encode?: (value: T) => unknown): KeptLines<T>;
export function keptLines<T>(durable?: Durable, decode?: Decoder<T>, encode: (value: T) => unknown = (value) => value): KeptLines<T> | KeptLines {
  return decode === undefined ? linesOf(durable, ok, (value) => value) : linesOf(durable, decode, encode);
}

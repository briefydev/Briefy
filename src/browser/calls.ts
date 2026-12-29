// What comes back from the extension besides the beat (T4): every call the daemon makes is sent under an id and
// settled by the `answer` that carries it back — or by the clock, or by the session ending — and every `fact` a
// watched tab pushes is fanned to whoever is listening for it. The link (`clients/browser.ts`) owns the socket
// and hands what it hears to these; the readers (`browser/read.ts`, the driver in T5) only ever see a promise
// and a subscription.
import type { Answer, Asked, Call, Fact, FromExtension } from './protocol.js';
import { err, ok, type Result } from '../core/result.js';

const MS_PER_S = 1000;

export type Calls = {
  /** One call on the wire through `send`, answered within `timeoutMs` or an error in words. */
  readonly ask: (send: (m: Call) => void, call: Asked, timeoutMs: number) => Promise<Result<Answer, string>>;
  /** An `answer` heard: the call it settles, if it is still waited on. */
  readonly answered: (id: number, answer: Answer) => void;
  /** A `fact` heard: everyone listening. `frame` (T38): the frame it is about, none for the top document. */
  readonly pushed: (tabId: number, fact: Fact, frame?: number) => void;
  readonly onFact: (l: FactListener) => () => void;
  /** A recorded tab's events heard (T7): everyone listening. */
  readonly recorded: (m: Recorded) => void;
  readonly onRecorded: (l: (m: Recorded) => void) => () => void;
  /** The session is over: every open call is an error saying so. */
  readonly dropAll: (why: string) => void;
};

const UNANSWERED = 'the browser did not answer ';
/** Whether a call failed by the clock alone: the browser was there and said nothing. */
export const isUnanswered = (error: string): boolean => error.startsWith(UNANSWERED);

type FactListener = (tabId: number, fact: Fact, frame?: number) => void;
export type Recorded = Extract<FromExtension, { type: 'recorded' }>;

type Pending = { readonly resolve: (r: Result<Answer, string>) => void; readonly timer: ReturnType<typeof setTimeout> };

export const createCalls = (): Calls => {
  const pending = new Map<number, Pending>();
  const listeners = new Set<FactListener>();
  const recorders = new Set<(m: Recorded) => void>();
  let next = 0;
  const settle = (id: number, r: Result<Answer, string>): void => {
    const p = pending.get(id);
    if (p === undefined) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(r);
  };
  return {
    ask: (send, call, timeoutMs) =>
      new Promise((resolve) => {
        next += 1;
        const id = next;
        const timer = setTimeout(() => {
          settle(id, err(`${UNANSWERED}${call.type} within ${String(Math.round(timeoutMs / MS_PER_S))} s`));
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        send({ ...call, id });
      }),
    answered: (id, answer) => {
      settle(id, ok(answer));
    },
    pushed: (tabId, fact, frame) => {
      for (const l of listeners) l(tabId, fact, frame);
    },
    onFact: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    recorded: (m) => {
      for (const l of recorders) l(m);
    },
    onRecorded: (l) => {
      recorders.add(l);
      return () => {
        recorders.delete(l);
      };
    },
    dropAll: (why) => {
      for (const id of [...pending.keys()]) settle(id, err(`the browser went away — ${why}`));
    },
  };
};

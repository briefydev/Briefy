// One thread beside the daemon's loop, shared by everyone using it (task row 15): started with the first user and
// let go with the last, so a daemon nobody is asking carries none. Every message names the user it is about, by the
// key the user was given when it joined. A thread that fails, or exits, tells every user it had — each fails what
// it was owed — and the next user starts another. The terminals' interpreter (`room-vt.ts`), the diff reader
// (`diff-hub.ts`), the jobs thread (`harness/jobs.ts`) and the checkpoint thread (`harness/checkpoints.ts`) — scale
// step 1's — and the egress thread (`egress-link.ts`, step 2's) each run on one.
import { Worker } from 'node:worker_threads';
import { log } from '../core/log.js';
import { err, ok, toError, type Result } from '../core/result.js';
import { threadOf } from '../core/runtime.js';

/** What a user hears from the thread, and how it is told the thread has gone. */
export type Ear<From> = { readonly heard: (m: From) => void; readonly lost: (why: string) => void };

/** A user's place at the thread: the key its messages carry, and how it lets go — the last one lets the thread go. */
type Seat<To> = { readonly k: number; readonly send: (m: To) => void; readonly leave: () => Promise<void> };

export type Hub<To, E> = {
  readonly join: (ear: E) => Seat<To>;
  /** Every user of the running thread, by key: none while no thread runs. */
  readonly ears: () => ReadonlyMap<number, E>;
  /** A message to the running thread, if there is one. */
  readonly post: (m: To) => void;
  /** The running thread ended, its users told it closed — as a thread that dies tells them. */
  readonly stop: () => Promise<void>;
};

/** The thread whose entry is `path` (`threadOf`), said by `named` when it stops: `closed` is what its users are told
 *  when it exits. */
export const threadHub = <To, From extends { readonly k: number }, E extends Ear<From>>(o: { readonly path: string; readonly named: string; readonly closed: string }): Hub<To, E> => {
  type Running = { readonly thread: Worker; readonly ears: Map<number, E>; next: number };
  let running: Running | null = null;
  const start = (): Running => {
    if (running !== null) return running;
    const thread = new Worker(threadOf(o.path));
    // Its users keep the daemon alive while they need it; the thread never does on its own.
    thread.unref();
    const made: Running = { thread, ears: new Map(), next: 0 };
    const lose = (why: string): void => {
      if (running === made) running = null;
      for (const ear of made.ears.values()) ear.lost(why);
      made.ears.clear();
    };
    thread.on('message', (m: From) => {
      made.ears.get(m.k)?.heard(m);
    });
    thread.on('error', (e) => {
      const why = `${o.named} stopped: ${toError(e).message}`;
      log(why);
      lose(why);
    });
    thread.on('exit', () => {
      lose(o.closed);
    });
    running = made;
    return made;
  };
  return {
    join: (ear) => {
      const h = start();
      h.next += 1;
      const k = h.next;
      h.ears.set(k, ear);
      return {
        k,
        send: (m) => {
          h.thread.postMessage(m);
        },
        leave: async () => {
          h.ears.delete(k);
          if (h.ears.size > 0) return;
          if (running === h) running = null;
          await h.thread.terminate();
        },
      };
    },
    ears: () => running?.ears ?? new Map<number, E>(),
    post: (m) => {
      running?.thread.postMessage(m);
    },
    stop: async () => {
      await running?.thread.terminate();
    },
  };
};

/** How long a question may take before it is answered with `said`, which is logged: the thread goes on with it, and
 *  its late answer reaches nobody. */
export type Limit = { readonly ms: number; readonly said: string };

/** One question for the thread, under a seat of its own that is let go once it is answered — so the thread runs only
 *  while it is asked something. Should the thread stop first, the answer is why. With a `limit`, a question still
 *  unanswered when it runs out is answered with its words and its seat let go, so a job held on the thread no longer
 *  keeps it once nobody else is asking (scale step 1, design §4.3: "time out long ones and log them"). */
export const askThread = <To, From extends { readonly k: number }>(hub: Hub<To, Ear<From>>, question: (k: number, send: (m: To) => void) => To, limit?: Limit): Promise<Result<From, string>> =>
  new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seat = hub.join({
      heard: (m) => {
        clearTimeout(timer);
        resolve(ok(m));
        void seat.leave();
      },
      lost: (why) => {
        clearTimeout(timer);
        resolve(err(why));
      },
    });
    if (limit !== undefined) {
      timer = setTimeout(() => {
        log(limit.said);
        resolve(err(limit.said));
        void seat.leave();
      }, limit.ms);
    }
    seat.send(question(seat.k, seat.send));
  });

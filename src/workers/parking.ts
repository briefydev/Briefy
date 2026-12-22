// The adapter's half of a park (P15): a worker waiting on a person gives its process back, and nothing the person
// answers may reach the process that is going. Two pieces every adapter that can park needs, and nothing else:
// the channels it waits through made cuttable, and an exit that is waited for rather than hoped for.
//
// **Why the cut is the adapter's and the answer is the pool's.** The pool keeps every card's own promise
// (`waits.ts`), so an answer that lands mid-exit is still the answer the resume reads. What must not happen is
// that same answer also reaching the live process in the seconds before it goes — it would run the call, and the
// resume would run it again. So at the park the adapter answers its own waiting callbacks first, synchronously,
// and a later answer finds them already settled.
import type { ChildProcess } from 'node:child_process';
import { PARKED_CALL, type SpawnOptions } from './adapter.js';

type Channels = Pick<SpawnOptions, 'onPermission' | 'onAsk'>;

/** **The vendor's cancel, passed on until the cut and never after it** (2026-10-01). A call the vendor stopped waiting
 *  on takes its card down; but a park closes the session under every call it holds, and the vendor's client then
 *  aborts each one — and those cards are the park's, answered into the resume (P15). */
const untilCut = (vendor: AbortSignal | undefined, isCut: () => boolean): AbortSignal | undefined => {
  if (vendor === undefined) return undefined;
  const own = new AbortController();
  const pass = (): void => {
    if (!isCut()) own.abort();
  };
  if (vendor.aborted) pass();
  else vendor.addEventListener('abort', pass, { once: true });
  return own.signal;
};

/** `onPermission` and `onAsk`, each call answerable by a park. After the cut nothing new is let through: a call
 *  the vendor asks about in the moment between the cut and the interrupt is told the same thing. */
export const cuttable = (o: Channels): Channels & { readonly cut: () => void } => {
  const waiting = new Set<() => void>();
  let cut = false;
  const hold = <T>(ask: () => Promise<T>, parked: T): Promise<T> =>
    cut
      ? Promise.resolve(parked)
      : new Promise<T>((resolve, reject) => {
          const drop = (): void => {
            resolve(parked);
          };
          waiting.add(drop);
          ask().then(
            (answer) => {
              waiting.delete(drop);
              resolve(answer);
            },
            (error: unknown) => {
              waiting.delete(drop);
              reject(error instanceof Error ? error : new Error(String(error)));
            },
          );
        });
  return {
    onPermission: (req, signal) => hold(() => o.onPermission(req, untilCut(signal, () => cut)), { refused: PARKED_CALL }),
    onAsk: (question, options, signal, whose) => hold(() => o.onAsk(question, options, untilCut(signal, () => cut), whose), PARKED_CALL),
    cut: () => {
      cut = true;
      for (const drop of waiting) drop();
      waiting.clear();
    },
  };
};

/** Resolves once `child` has exited, killing it outright if it has not within `ms`. Two clients writing one
 *  session file is the one way a resume could corrupt what it resumes, so the next one never starts before this. */
export const exited = async (child: ChildProcess | null, ms: number): Promise<void> => {
  if (child?.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<boolean>((resolve) => {
    child.once('exit', () => {
      resolve(true);
    });
  });
  const late = new Promise<boolean>((resolve) => {
    setTimeout(resolve, ms, false).unref();
  });
  if (await Promise.race([gone, late])) return;
  child.kill('SIGKILL');
  await Promise.race([gone, new Promise((resolve) => setTimeout(resolve, ms).unref())]);
};

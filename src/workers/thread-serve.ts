// A thread's own half of the talk `thread-hub.ts` holds from the daemon: each question answered as soon as its answer
// is ready, under the key it came with. One whose answer fails asynchronously fails only itself, with why, and the
// thread goes on answering the rest; one that throws as it is read stops the thread, which then fails every answer it
// owes (`thread-hub.ts lose`). The diff reader, the jobs thread and the checkpoint thread all answer this way.
import { parentPort } from 'node:worker_threads';
import { toError } from '../core/result.js';

/** What a thread says of a question whose answer failed. */
export type Failed = { readonly k: number; readonly t: 'failed'; readonly why: string };

/** Where a thread hears its questions and says its answers: the port the daemon started it with. */
type Port<To> = { readonly on: (event: 'message', listener: (m: To) => void) => unknown; readonly postMessage: (m: unknown) => void };

/** Answers every question the daemon asks this thread with `answer`. */
export const serveThread = <To extends { readonly k: number }, From>(answer: (m: To) => From | undefined | Promise<From | undefined>, port: Port<To> | null = parentPort): void => {
  port?.on('message', (m: To) => {
    void Promise.resolve(answer(m)).then(
      (a) => {
        if (a !== undefined) port.postMessage(a);
      },
      (e: unknown) => {
        port.postMessage({ k: m.k, t: 'failed', why: toError(e).message } satisfies Failed);
      },
    );
  });
};

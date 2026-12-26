// The lines you typed while an answer runs: which of them the answer has taken, and what goes out when it ends. Each has
// an id of its own, for the same words can wait twice, and `turn.steered` may be heard only after a reconnect.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Stamped } from '../core/events.js';
import { route } from '../core/router.js';
import { keysIn } from '../providers/key-in-line.js';

const kept = z.object({ ref: z.string(), text: z.string(), now: z.literal(true).optional() });
export type Waiting = z.infer<typeof kept> & {
  /** Offered to the running answer (`turn.steer`), which has not said yet whether it took the line. */
  readonly asked?: true;
};

export const waitingLine = (text: string): Waiting => ({ ref: randomUUID(), text });

/** A line as a reload hands it over; a client from before the ids handed over its words alone. */
export const keptLine = z.union([kept, z.string().transform(waitingLine)]);

/** Words an answer can take: a command, a shell line and a line with an API key in it each need a turn of their own. */
export const isWords = (text: string): boolean => !text.startsWith('/') && !text.startsWith('!') && keysIn(text).length === 0;
/** …and so does a line that files a task, which is read only where it opens the message. */
const joins = (q: Waiting): boolean => q.now === true && isWords(q.text) && route(q.text).kind === 'chat';

/** The lines still waiting after one was taken into an answer. A daemon from before the ids names it by its words. */
export const leftAfter = (queue: readonly Waiting[], e: { readonly input: string; readonly ref?: string | undefined }): readonly Waiting[] => {
  const at = queue.findIndex((q) => (e.ref === undefined ? q.text === e.input : q.ref === e.ref));
  return at < 0 ? queue : queue.filter((_q, n) => n !== at);
};

/** The lines still waiting after events read back from the daemon. Those reach behind the queue, so only an id counts. */
export const leftAfterAll = (queue: readonly Waiting[], events: readonly Stamped[]): readonly Waiting[] => {
  const taken = new Set(events.flatMap((e) => (e.type === 'turn.steered' && e.ref !== undefined ? [e.ref] : [])));
  return queue.filter((q) => !taken.has(q.ref));
};

/** Every line that waits, asked for now. */
export const askedNow = (queue: readonly Waiting[]): readonly Waiting[] => queue.map((q) => ({ ...q, now: true }));

export const answered = (queue: readonly Waiting[], ref: string): readonly Waiting[] => queue.map(({ asked, ...q }) => (asked === undefined || q.ref === ref ? q : { ...q, asked }));

/** What goes out next, and what waits on: one line, or every line of words from the first asked for now, as one message.
 *  Nothing goes while the daemon has a line it has not answered for: it could still put it into an answer. */
export const nextOut = (queue: readonly Waiting[]): { readonly text: string; readonly rest: readonly Waiting[] } | null => {
  const [first] = queue;
  if (first === undefined || queue.some((q) => q.asked === true)) return null;
  const end = queue.findIndex((q) => !joins(q));
  const count = Math.max(1, end < 0 ? queue.length : end);
  return { text: queue.slice(0, count).map((q) => q.text).join('\n\n'), rest: queue.slice(count) };
};

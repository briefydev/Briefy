// Test-only: vendor streams as they were recorded (`transcripts/streams/`, apart from the room captures `captures.ts`
// reads), and the liveness bar a pane is held to while one streams.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Notice } from '../providers/codex-app.js';

/** While a vendor streams, the pane may stand still at most this much longer than the vendor's own longest gap —
 *  measured on a recording's own clock, never a running one. */
export const ALIVE_MS = 1000;

/** The longest stretch from `from` to `to`, on a recording's own clock, with nothing new among `times`. */
export const stillest = (times: readonly number[], from: number, to: number): number => {
  const marks = [from, ...times.filter((t) => t > from && t < to), to];
  return Math.max(0, ...marks.slice(1).map((t, i) => t - (marks[i] ?? t)));
};

const recording = z.object({ messages: z.array(z.object({ t: z.number(), m: z.unknown() })) });
const notice = z.object({ method: z.string(), params: z.record(z.string(), z.unknown()) });

/** A recorded stream: each message and when it came, in ms from the first. */
export const recordedStream = (file: string): readonly { readonly t: number; readonly m: unknown }[] =>
  recording.parse(JSON.parse(readFileSync(join(import.meta.dirname, 'transcripts', 'streams', file), 'utf8'))).messages;

/** A recorded app-server stream, each message read as the notice it is. */
export const recordedNotices = (file: string): readonly { readonly t: number; readonly m: Notice }[] => recordedStream(file).map(({ t, m }) => ({ t, m: notice.parse(m) }));

/** Every event a stream gives, in order, once it ends. */
export const drained = async <T>(events: AsyncIterable<T>): Promise<readonly T[]> => {
  const seen: T[] = [];
  for await (const e of events) seen.push(e);
  return seen;
};

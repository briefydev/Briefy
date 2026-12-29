// The chat begun anew, from the side panel or while it was closed. A panel keeps its lines over a close, so it says the
// newest turn it holds, and hears whether the conversation still has it.
import type { ToPanel } from '../browser/protocol.js';
import { statusResult, transcriptSince } from '../core/rpc.js';
import type { Result } from '../core/result.js';
import type { Client } from '../ui/client.js';

/** As much of the conversation as one read gives. */
const WHOLE = 2000;
const seqOf = (v: unknown): number | null => (typeof v === 'object' && v !== null && 'seq' in v && typeof v.seq === 'number' ? v.seq : null);

/** Whether the conversation started after the event `seq`. One too long to be read whole is taken to go on. */
const startedAfter = async (client: Pick<Client, 'call'>, seq: number): Promise<boolean> => {
  const since = await client.call('transcript.since', { seq: seq - 1, limit: 1 });
  const read = since.ok ? transcriptSince.safeParse(since.value) : null;
  // `more` with nothing beside it is a chat begun since, or words still being packed: the conversation itself says which.
  if (read?.success !== true || read.data.events.length > 0 || !read.data.more) return false;
  const tail = await client.call('transcript.tail', { limit: WHOLE });
  if (!tail.ok || !Array.isArray(tail.value) || tail.value.length >= WHOLE) return false;
  return !tail.value.some((e) => (seqOf(e) ?? Infinity) <= seq);
};

export type Clearing = {
  /** What a panel holds, answered whether it still stands. */
  readonly held: (seq: number) => Promise<void>;
  /** `stops`: the user said that the answer that runs may end. */
  readonly clear: (stops: boolean) => Promise<void>;
};
export const clearing = (client: Pick<Client, 'call'>, o: { readonly tell: (m: ToPanel) => void; readonly said: (method: string, r: Result<unknown, string>) => void }): Clearing => ({
  held: async (seq) => { o.tell({ type: seq > 0 && await startedAfter(client, seq) ? 'cleared' : 'kept' }); },
  clear: async (stops) => {
    const status = stops ? null : await client.call('status');
    const read = status?.ok === true ? statusResult.safeParse(status.value) : null;
    if (!stops && read?.data?.busy !== false) o.tell({ type: 'uncleared' });
    else o.said('chat.clear', await client.call('chat.clear'));
  },
});

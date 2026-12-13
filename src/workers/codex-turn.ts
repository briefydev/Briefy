import { channel } from '../core/channel.js';
import type { WorkerEvent } from './adapter.js';
import { tryCatch } from '../core/result.js';
import { WorkerCleanupError } from './cleanup.js';

/** Drain the SDK independently of the UI consumer, so interrupt can await process exit even inside an event callback. */
export const codexTurn = (run: (signal: AbortSignal) => AsyncIterable<WorkerEvent>, signal?: AbortSignal, settled: () => Promise<void> = () => Promise.resolve()): { readonly events: AsyncIterable<WorkerEvent>; readonly tell: (event: WorkerEvent) => void; readonly interrupt: () => Promise<void> } => {
  const own = new AbortController(), events = channel<WorkerEvent>();
  const stopped = signal === undefined ? own.signal : AbortSignal.any([signal, own.signal]);
  const finished = tryCatch(async () => {
    try { for await (const event of run(stopped)) events.push(event); }
    catch (cause) { events.push({ type: 'error', message: cause instanceof Error ? cause.message : String(cause) }); }
    finally {
      const ended = await tryCatch(settled);
      if (!ended.ok) events.push({ type: 'error', message: ended.error.message });
      events.close();
      if (!ended.ok) throw new WorkerCleanupError(ended.error.message);
    }
  });
  // `tell`: what Briefy itself did inside the turn, which the SDK's stream never carries (`codex.ts`); dropped once it ends.
  return { events, tell: (event) => { events.push(event); }, interrupt: async () => { own.abort(); const ended = await finished; if (!ended.ok) throw ended.error; } };
};

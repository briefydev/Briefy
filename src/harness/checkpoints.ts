// The daemon's half of the checkpoint thread (`checkpoint-thread.ts`, scale step 1): once the thread holds a connection
// of its own, the daemon's stops checkpointing as its commits pass SQLite's mark — past a backstop only
// (`store.ts checkpointHere`) — and the thread checkpoints on a clock. Should the thread fail to open the store, or
// stop, the daemon's connection checkpoints itself again: the WAL is never left with nobody to copy it back.
import { log } from '../core/log.js';
import type { Store } from '../memory/store.js';
import { askThread, threadHub, type Ear } from '../workers/thread-hub.js';
import type { Failed } from '../workers/thread-serve.js';

/** Start checkpointing the store at `path` every `everyMs`, or stop and close it: types alone, so the daemon reaches
 *  none of the thread's own work (`daemon-loop.test.ts`). */
export type ToCheckpoint = { readonly k: number } & ({ readonly t: 'start'; readonly path: string; readonly everyMs: number } | { readonly t: 'stop' });
export type FromCheckpoint = ({ readonly k: number } & ({ readonly t: 'started' } | { readonly t: 'stopped' })) | Failed;

/** How often the thread checkpoints: a passive one with nothing new to copy reads the WAL's header and is done. Often
 *  enough to catch up in the loop's pauses between writes, so the WAL starts over: once a second ran behind a writer of
 *  1,650 commits a second (a 40 MB WAL); every 100 ms kept it near 6 MB. */
const CHECKPOINT_MS = 100;

const hub = threadHub<ToCheckpoint, FromCheckpoint, Ear<FromCheckpoint>>({ path: 'harness/checkpoint-thread', named: 'the checkpoint thread', closed: 'the checkpoint thread closed' });

/** The checkpoints of the store at `path` handed to a thread of their own; `stop` hands them back. */
export const checkpointsOff = (store: Pick<Store, 'checkpointHere'>, path: string): { readonly stop: () => Promise<void> } => {
  let held = true;
  const back = (why: string): void => {
    if (!held) return;
    held = false;
    store.checkpointHere(true);
    log(`the daemon checkpoints its own store again: ${why}`);
    void seat.leave();
  };
  // A seat held for the daemon's life: the thread runs while it is held.
  const seat = hub.join({
    heard: (m) => {
      if (m.t === 'failed') back(m.why);
      else if (m.t === 'started' && held) store.checkpointHere(false);
    },
    lost: back,
  });
  seat.send({ k: seat.k, t: 'start', path, everyMs: CHECKPOINT_MS });
  return {
    stop: async () => {
      if (!held) return;
      held = false;
      store.checkpointHere(true);
      await askThread(hub, (k): ToCheckpoint => ({ k, t: 'stop' }));
      await seat.leave();
    },
  };
};

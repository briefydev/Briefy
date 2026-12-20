// How the daemon stops: once, by a deadline, at once when asked again, and by itself when its socket file is gone.
import { access } from 'node:fs/promises';

const STOP_DEADLINE_MS = 15_000;
const SOCKET_WATCH_MS = 10_000;
const MS_PER_S = 1000;

type Stopping = {
  readonly socket: string;
  readonly listening: () => boolean;
  /** Stops taking work: the socket, its clients, the idle clock. */
  readonly close: () => void;
  /** The work still running, closed. */
  readonly work: () => Promise<unknown>;
  readonly leave: () => Promise<never>;
  readonly log: (line: string) => void;
};

/** The stop the signals call. The deadline sits inside the handover wait, so a daemon starting meanwhile always takes over. */
export const stopper = (o: Stopping): (() => void) => {
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) {
      o.log('asked to stop again while stopping: exiting now');
      void o.leave();
      return;
    }
    stopping = true;
    o.close();
    setTimeout(() => {
      o.log(`work still closing after ${String(STOP_DEADLINE_MS / MS_PER_S)} s: exiting anyway`);
      void o.leave();
    }, STOP_DEADLINE_MS);
    void o.work().then(o.leave);
  };
  // Nobody can reach a daemon whose socket file is gone, and the next start waits on it: hand over instead.
  setInterval(() => {
    if (stopping || !o.listening()) return;
    void access(o.socket).catch(() => {
      if (stopping) return;
      o.log(`${o.socket} is gone: stopping so the next start takes over`);
      shutdown();
    });
  }, SOCKET_WATCH_MS).unref();
  return shutdown;
};

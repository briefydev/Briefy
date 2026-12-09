// One state update per frame instead of one per event (2.1d i). A busy worker emits dozens of events a second,
// and each one used to be its own React state update: the whole tree reconciled that many times a second, the
// composer with it, and keystrokes queued behind renders nobody asked for. The owner's words were that the
// workers "become sticky where I am typing".
//
// Buffering is the whole fix. Order is preserved exactly, nothing is dropped, and the most any event waits is
// one frame — React batches a drained buffer into a single render, which is the point.
//
// **The first event after a quiet frame waits for nothing** (rooms P1a, task row 1): the buffer drains on the next
// turn of the loop, with every event that arrived in the same read. Only a buffer drained less than a frame ago
// waits out the rest of that frame — the cap under load is the same, and the trailing 33 ms that sat on every
// lone event (a worker's echoed key among them) is gone.

const MS_PER_SECOND = 1000;

/** One frame's worth of time. 60 fps in a terminal is extravagant — a reconcile every 16 ms competing with the
 *  keystroke being echoed — and 30 is past the eye's ability to tell the difference in a text UI while halving
 *  the work (2.1d iii). The client's frame rate and this buffer's cadence are one number so they cannot drift. */
const MAX_FPS = 30;
export const FRAME_MS = Math.round(MS_PER_SECOND / MAX_FPS);

export type Coalescer<T> = {
  /** Take one item; the drain is scheduled if it is not already. */
  readonly push: (item: T) => void;
  /** The subscriber is going away: deliver what is buffered, then stop. Draining rather than discarding is what
   *  makes "nothing is dropped" true — today the effect's deps are stable so it never fires mid-stream, but a
   *  single prop-identity change away that would silently lose a frame of events (R20 review). */
  readonly stop: () => void;
};

/** `urgent` names the items that may not wait out a frame: one drains the buffer on the next turn of the loop, with
 *  everything queued before it, so order holds. A worker's screen tick is one (rooms P1a): the daemon already
 *  paces it at a frame, and the attached pane's fetch goes out on it at once — a key's echo never waits behind
 *  another event's frame. */
export const coalesce = <T>(everyMs: number, drain: (items: readonly T[]) => void, urgent: (item: T) => boolean = () => false): Coalescer<T> => {
  const queue: T[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** The armed drain is for the next turn, not for the end of a frame. */
  let soon = false;
  let drainedAt = -everyMs;
  const fire = (): void => {
    timer = null;
    soon = false;
    drainedAt = performance.now();
    drain(queue.splice(0));
  };
  return {
    push: (item) => {
      queue.push(item);
      const now = urgent(item);
      if (timer !== null && (soon || !now)) return;
      if (timer !== null) clearTimeout(timer);
      const wait = drainedAt + everyMs - performance.now();
      soon = now || wait <= 0;
      timer = setTimeout(fire, soon ? 0 : wait);
    },
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (queue.length > 0) drain(queue.splice(0));
    },
  };
};
